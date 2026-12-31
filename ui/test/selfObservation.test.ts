import { once } from "node:events"
import { createServer as createHttpServer } from "node:http"
import { type AddressInfo, connect, createServer, type Server } from "node:net"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as sleep } from "node:timers/promises"
import { Worker } from "node:worker_threads"
import { Effect } from "effect"
import { expect, onTestFinished, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"

const run = Effect.runPromise
const ON = { BOTEL_OTEL_ENABLED: "true" }

const listen = async (server: Server) => {
	await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening))
	onTestFinished(() => void server.close())
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const spanCount = (database: string) => {
	const probe = new DatabaseSync(database, { readOnly: true })
	const { count } = probe.prepare("SELECT count(*) AS count FROM spans").get() as { count: number }
	probe.close()
	return count
}

/** Asks as the web app does to keep a page up to date, which is not recorded. */
const quietly = async (url: string) => (await (await fetch(url, { headers: { "x-botel-refresh": "1" } })).json()) as { data: any }

/** The spans of the only trace that has `route` as its name, once it is stored. */
const traceOf = async (url: string, route: string) => {
	const matching = async () => (await quietly(`${url}/api/traces`)).data.filter(({ rootOperationName }: any) => rootOperationName === route)
	await expect.poll(matching, { timeout: 5000 }).toHaveLength(1)
	const [{ traceId }] = await matching()
	return (await quietly(`${url}/api/traces/${traceId}`)).data.spans as ReadonlyArray<any>
}

test("a request to the API becomes a trace with its statements, without their values", async () => {
	const { url, api } = await startBotel(temporaryDatabase(), ON)
	expect((await run(api.health())).telemetryUrl).toBe(url)
	const response = await fetch(`${url}/api/traces/search?service=secret-name&attr.tenant=secret-tenant`, { headers: { "user-agent": "test" } })
	expect(response.status).toBe(200)

	const [request, ...statements] = await traceOf(url, "GET /api/traces/search")
	expect(request).toMatchObject({
		serviceName: "botel", kind: "server", status: "ok", depth: 0,
		tags: {
			"http.request.method": "GET", "http.route": "/api/traces/search", "http.response.status_code": "200", "url.scheme": "http",
			"url.path": "/api/traces/search", "url.query": "service=secret-name&attr.tenant=secret-tenant", "user_agent.original": "test",
		},
	})
	// The prefix and existence checks each return one scalar. Neither trace query finds a row.
	expect(statements).toHaveLength(4)
	expect(statements.map(({ operationName, tags }) => [operationName, tags["db.response.returned_rows"]])).toEqual(expect.arrayContaining([
		["SELECT", "1"],
		["SELECT span_attributes", "0"],
		["SELECT span_attributes", "1"],
		["SELECT trace_summaries", "0"],
	]))
	for (const { kind, depth, tags } of statements) {
		expect([kind, depth]).toEqual(["client", 1])
		expect(tags).toMatchObject({ "db.system.name": "sqlite", "db.query.text": expect.stringContaining("?") })
		expect(tags["db.query.text"]).not.toContain("secret")
	}
})

test("a request goes into the trace of the page that says so, and into no other one", async () => {
	const { url } = await startBotel(temporaryDatabase(), ON)
	const [page, other] = ["a", "b"].map((digit) => `00-${digit.repeat(32)}-${digit.repeat(16)}-01`)
	await fetch(`${url}/api/services`, { headers: { "x-botel-page-span": page!, traceparent: other! } })
	await fetch(`${url}/api/traces`, { headers: { traceparent: other! } })
	await fetch(`${url}/api/logs`, { headers: { "x-botel-page-span": "00-a-b-01" } })
	// Nobody has sent the span of the page, so the trace says that it is missing.
	expect((await traceOf(url, "GET /api/services")).slice(0, 2)).toMatchObject([{ spanId: "a".repeat(16), operationName: "[missing parent aaaaaaaa]" }, { parentSpanId: "a".repeat(16), operationName: "GET /api/services" }])
	expect((await quietly(`${url}/api/traces/${"a".repeat(32)}`)).data.spanCount).toBeGreaterThan(1)
	for (const route of ["GET /api/traces", "GET /api/logs"]) expect((await traceOf(url, route))[0]).toMatchObject({ operationName: route, parentSpanId: null })
})

test("a request that the server fails is an error with a log, and one that the client gets wrong is not", async () => {
	const database = temporaryDatabase()
	const { url } = await startBotel(database, ON)
	expect((await fetch(`${url}/api/traces?limit=abc`)).status).toBe(400)
	const [wrong] = await traceOf(url, "GET /api/traces")
	expect(wrong).toMatchObject({ status: "ok", tags: { "http.response.status_code": "400" } })

	const other = new DatabaseSync(database, { timeout: 5000 })
	other.exec("ALTER TABLE trace_summaries RENAME TO gone")
	const failed = await fetch(`${url}/api/traces/stats?groupBy=service&agg=count`)
	other.exec("ALTER TABLE gone RENAME TO trace_summaries")
	other.close()
	const { error } = (await failed.json()) as { error: string }
	expect([failed.status, error]).toEqual([500, expect.stringContaining("database error")])
	const [request, statement] = await traceOf(url, "GET /api/traces/stats")
	expect([request.status, request.tags["error.type"]]).toEqual(["error", "500"])
	expect([statement.status, statement.tags["error.type"]]).toEqual(["error", expect.stringContaining("Syntax")])
	const { traceId } = (await quietly(`${url}/api/spans/${request.spanId}`)).data
	expect((await quietly(`${url}/api/traces/${traceId}/logs`)).data).toMatchObject([{ severityText: "ERROR", spanId: request.spanId, body: `GET /api/traces/stats answered 500: ${error}` }])
})

test("a refresh that the server fails leaves a log, but no trace", async () => {
	const database = temporaryDatabase()
	const { url } = await startBotel(database, ON)
	await quietly(`${url}/api/services`)
	const other = new DatabaseSync(database, { timeout: 5000 })
	other.exec("ALTER TABLE trace_summaries RENAME TO gone")
	await quietly(`${url}/api/traces`)
	other.exec("ALTER TABLE gone RENAME TO trace_summaries")
	other.close()
	const errors = async () => (await quietly(`${url}/api/logs?severity=ERROR`)).data
	await expect.poll(errors, { timeout: 5000 }).toHaveLength(1)
	expect(await errors()).toMatchObject([{ body: expect.stringMatching(/^GET \/api\/traces answered 500: /), traceId: null }])
	expect(spanCount(database)).toBe(0)
})

test("Botel records nothing about telemetry, health and refreshes, so its own does not grow by itself", async () => {
	const database = temporaryDatabase()
	const { url, post } = await startBotel(database, { ...ON, BOTEL_OTEL_RETENTION_INTERVAL_SECONDS: "1" })
	await Promise.all(Array.from({ length: 5 }, () => fetch(`${url}/api/services`)))
	await expect.poll(() => spanCount(database), { timeout: 5000 }).toBe(10)
	for (let i = 0; i < 20; i++) {
		expect((await post("{}")).status).toBe(200)
		await fetch(`${url}/api/health`)
		await quietly(`${url}/api/traces`)
	}
	await sleep(3500)
	expect(spanCount(database)).toBe(10)
}, 15_000)

test("nothing is recorded by default", async () => {
	const database = temporaryDatabase()
	const { url, api } = await startBotel(database)
	expect(await run(api.health())).not.toHaveProperty("telemetryUrl")
	await fetch(`${url}/api/services`)
	await sleep(1500)
	// Services that send only metrics are in this list too.
	expect((await fetch(`${url}/api/services`).then((response) => response.json()) as { data: unknown }).data).toEqual([])
})

test("another server gets the telemetry, also that of the last second", async () => {
	const got: Array<string> = []
	const bodies: Record<string, Buffer> = {}
	const target = await listen(createHttpServer(async (request, response) => {
		got.push(`${request.method} ${request.url} ${request.headers["x-botel-self"]} ${request.headers["content-type"]}`)
		bodies[request.url!.split("/").at(-1)!] = Buffer.concat(await request.toArray())
		response.end()
	}))
	// The slash at the end changes nothing, and neither does a path that looks like that of a signal.
	const botel = await startBotel(temporaryDatabase(), { ...ON, BOTEL_OTEL_EXPORTER_ENDPOINT: `${target}/v1/logstore/` })
	await fetch(`${botel.url}/api/services`)
	expect(await botel.stop()).toBe(0)
	expect(got.sort()).toEqual(["logs", "metrics", "traces"].map((signal) => `POST /v1/logstore/v1/${signal} 1 application/x-protobuf`))
	// The database makes texts of all attributes, but other servers tell the integer 200 (field 3) from the text "200" (field 1).
	const status = Buffer.concat([Buffer.from("\n\x19http.response.status_code"), Buffer.of(0x12, 3, 0x18, 200, 1)])
	expect([bodies.traces!.includes(status), bodies.metrics!.includes(status)]).toEqual([true, true])
})

test("a server that never answers slows neither requests nor the stop", async () => {
	const target = await listen(createServer((socket) => void socket.on("error", () => {}).resume()))
	const botel = await startBotel(temporaryDatabase(), { ...ON, BOTEL_OTEL_EXPORTER_ENDPOINT: target })
	const { url } = botel
	// More than the queue holds.
	const startedAt = performance.now()
	for (let i = 0; i < 1500; i++) expect((await fetch(`${url}/api/services`)).status).toBe(200)
	expect((performance.now() - startedAt) / 1500).toBeLessThan(20)
	// It says so 11 s after its start: it waits 1 s, then 5 s each for an answer to its logs and its spans.
	await expect.poll(() => botel.output.stderr, { timeout: 15_000 }).toContain("cannot send its own telemetry")
	const stoppedAt = performance.now()
	expect(await botel.stop()).toBe(0)
	expect(performance.now() - stoppedAt).toBeLessThan(2500)
	expect(botel.output.stderr.match(/cannot send its own telemetry/g)).toHaveLength(1)
}, 30_000)

/** Listens, but lets nobody in: its thread sleeps and the few places for connections that wait are taken. */
const startFullServer = async () => {
	const worker = new Worker(`
		const server = require("node:net").createServer().listen({ port: 0, host: "127.0.0.1", backlog: 1 }, () => {
			require("node:worker_threads").parentPort.postMessage(server.address().port)
			setImmediate(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0))
		})`, { eval: true })
	onTestFinished(() => void worker.terminate())
	const port = await new Promise<number>((listening) => worker.once("message", listening))
	const isLetIn = () => {
		const socket = connect(port, "127.0.0.1").on("error", () => {})
		onTestFinished(() => void socket.destroy())
		return Promise.race([once(socket, "connect").then(() => true), sleep(500, false)])
	}
	await expect.poll(isLetIn, { timeout: 10_000 }).toBe(false)
	return `http://127.0.0.1:${port}`
}

test("a server that lets nobody connect does not delay the stop", async () => {
	const target = await startFullServer()
	const times = await Promise.all([1100, 1400, 1700].map(async (wait) => {
		const botel = await startBotel(temporaryDatabase(), { ...ON, BOTEL_OTEL_EXPORTER_ENDPOINT: target })
		await fetch(`${botel.url}/api/services`)
		await sleep(wait)
		const stoppedAt = performance.now()
		expect(await botel.stop()).toBe(0)
		return performance.now() - stoppedAt
	}))
	expect(Math.max(...times)).toBeLessThan(2500)
}, 30_000)

test("spans, logs and points that another server rejects are reported", async () => {
	// Field 1 is the partial success, whose field 1 is the number of rejected items and field 2 says why.
	const reject = (path: string) => listen(createHttpServer((request, response) => {
		request.resume().on("end", () => response.setHeader("content-type", "application/x-protobuf").end(request.url === path ? Uint8Array.of(0x0a, 7, 0x08, 1, 0x12, 3, 0x1b, 0x0a, 0x61) : undefined))
	}))
	for (const [path, message] of [["/v1/traces", "it rejected 1 spans"], ["/v1/logs", "OTLP partial rejection (1 rejected)"], ["/v1/metrics", "it rejected 1 points: \\x1b\\na\n"]] as const) {
		const botel = await startBotel(temporaryDatabase(), { ...ON, BOTEL_OTEL_EXPORTER_ENDPOINT: await reject(path) })
		await fetch(`${botel.url}/api/services`)
		expect(await botel.stop()).toBe(0)
		expect(botel.output.stderr).toContain(message)
	}
})

test("a stop under load is not reported as a server that takes no telemetry", async () => {
	await Promise.all(Array.from({ length: 6 }, async () => {
		const botel = await startBotel(temporaryDatabase(), ON)
		let isStopped = false
		const clients = Promise.all(Array.from({ length: 4 }, async () => {
			while (!isStopped) await fetch(`${botel.url}/api/services`).then((response) => response.text()).catch(() => sleep(5))
		}))
		await sleep(1500 + Math.random() * 1000)
		expect(await botel.stop()).toBe(0)
		isStopped = true
		await clients
		expect(botel.output.stderr).not.toContain("cannot send")
	}))
}, 30_000)

import { once } from "node:events"
import { connect } from "node:net"
import { DatabaseSync } from "node:sqlite"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace"
import { expect, onTestFinished, test } from "vitest"
import { runBotel, startBotel, temporaryDatabase } from "./botel.ts"

const now = () => `${Date.now()}000000`
const log = JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: now(), body: { stringValue: "small" } }] }] }] })
const send = (url: string, path: string, body: string) => fetch(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body })

/** Sends only the head of a request and a byte of its body. */
const begin = async (url: string, path: string, length: string) => {
	const socket = connect(Number(new URL(url).port), "127.0.0.1")
	onTestFinished(() => void socket.destroy())
	await once(socket, "connect")
	socket.write(`POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${length}\r\n\r\n{`)
	return socket
}

test("a trace that is too large to open says how large it is, and its spans can be read one by one", async () => {
	const database = temporaryDatabase()
	const botel = await startBotel(database)
	const traceId = "ab".repeat(16)
	const attributes = [{ key: "text", value: { stringValue: "x".repeat(30_000_000) } }]
	for (let i = 1; i <= 4; i++) {
		const span = { traceId, spanId: `${i}`.padStart(16, "0"), name: "op", startTimeUnixNano: now(), endTimeUnixNano: now(), events: [{ name: "e", attributes }] }
		expect((await botel.post(JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] }))).status).toBe(200)
	}
	const message = "The 4 spans of the trace have 120 MB, and at most 100 MB are read at once. Read a few of them with /api/spans/search"
	for (const path of [`/api/traces/${traceId}`, `/api/traces/${traceId}/spans`]) {
		const response = await fetch(`${botel.url}${path}`)
		expect([response.status, await response.json()]).toEqual([422, { error: expect.stringContaining(message) }])
	}
	const some = await fetch(`${botel.url}/api/spans/search?traceId=${traceId}&limit=2`)
	expect([some.status, ((await some.json()) as { data: ReadonlyArray<unknown> }).data.length]).toEqual([200, 2])
	expect(await runBotel(["trace", traceId], database)).toEqual({ code: 1, stdout: "", stderr: expect.stringContaining(message) })
}, 30_000)

/** Asks for an answer, and reads at most `bytes` of it. */
const readOnly = async (url: string, path: string, bytes: number) => {
	const socket = connect(Number(new URL(url).port), "127.0.0.1").pause()
	onTestFinished(() => void socket.destroy())
	await once(socket, "connect")
	socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`)
	for (let read = 0; read < bytes; await once(socket, "readable")) read += (socket.read() as Buffer | null)?.length ?? 0
	return socket
}

/** Whether bodies have all their room: three of the largest that only began, and one more. */
const hasAllRoom = async (url: string) => {
	const sockets = await Promise.all([1, 2, 3].map(() => begin(url, "/v1/traces", `${32 * 1024 * 1024}`)))
	const { status } = await send(url, "/v1/logs", `${" ".repeat(31 * 1024 * 1024)}{}`)
	for (const socket of sockets) socket.destroy()
	return status === 200
}

test("bodies that never end leave room for others until they break off, and one of an absurd length is refused", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const sockets = await Promise.all([1, 2, 3, 4].map(() => begin(url, "/v1/traces", `${32 * 1024 * 1024}`)))
	const large = `${" ".repeat(2_000_000)}{}`
	const refused = await send(url, "/v1/traces", large)
	expect([refused.status, refused.headers.get("retry-after"), await refused.json()]).toEqual([503, "1", { error: "the server is receiving too much at once" }])
	expect((await send(url, "/v1/logs", log)).status).toBe(200)
	for (const socket of sockets) socket.destroy()
	await expect.poll(() => hasAllRoom(url), { timeout: 2000 }).toBe(true)

	const [answer] = await once((await begin(url, "/nope", "18446744073709551615")).setEncoding("utf8"), "data")
	expect(answer).toMatch(/^HTTP\/1\.1 4\d\d /)
	expect((await fetch(`${url}/api/services`)).status).toBe(200)
})

test("applications with the official exporter lose nothing beside uploads in chunks that stall", async () => {
	const database = temporaryDatabase()
	const { url } = await startBotel(database)
	const chunk = `${(1024 * 1024).toString(16)}\r\n${" ".repeat(1024 * 1024)}\r\n`
	await Promise.all([1, 2, 3, 4].map(async () => {
		const socket = connect(Number(new URL(url).port), "127.0.0.1")
		onTestFinished(() => void socket.destroy())
		await once(socket, "connect")
		socket.write("POST /v1/traces HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n")
		await new Promise((sent) => socket.write(chunk.repeat(8), sent))
	}))
	await Promise.all(Array.from({ length: 10 }, async (_, i) => {
		const exporter = new OTLPTraceExporter({ url: `${url}/v1/traces`, timeoutMillis: 3000 })
		const provider = new TracerProvider({ resource: resourceFromAttributes({ "service.name": `app-${i}` }), spanProcessors: [new BatchSpanProcessor({ exporter })] })
		provider.getTracer("test").startSpan("work").end()
		await provider.shutdown()
	}))
	const probe = new DatabaseSync(database, { readOnly: true, timeout: 5_000 })
	expect(probe.prepare("SELECT count(*) AS count FROM spans").get()).toEqual({ count: 10 })
	probe.close()
}, 20_000)

test("requests that find the queue full give their room back", async () => {
	const database = temporaryDatabase()
	const { url } = await startBotel(database)
	expect((await send(url, "/v1/logs", log)).status).toBe(200)
	const lock = new DatabaseSync(database, { timeout: 5_000 })
	lock.exec("BEGIN IMMEDIATE")
	const body = `${" ".repeat(1_000_000)}${log}`
	const requests = Array.from({ length: 130 }, () => send(url, "/v1/logs", body).then(({ status }) => status))
	// More than the queue holds are refused at once.
	expect(await Promise.race(requests)).toBe(503)
	lock.exec("ROLLBACK")
	lock.close()
	expect((await Promise.all(requests)).filter((status) => status === 200).length).toBeGreaterThan(50)
	expect(await hasAllRoom(url)).toBe(true)
}, 30_000)

test("a body in chunks counts with what marks them while it waits", async () => {
	const database = temporaryDatabase()
	const { url } = await startBotel(database)
	expect((await send(url, "/v1/logs", log)).status).toBe(200)
	const lock = new DatabaseSync(database, { timeout: 5_000 })
	lock.exec("BEGIN IMMEDIATE")
	// 25 MB for a body of 1 MB.
	const body = `POST /v1/logs HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n${`${"1".padStart(16, "0")}\r\n \r\n`.repeat(1_200_000)}2\r\n{}\r\n0\r\n\r\n`
	// These leave 32 of 128 MB, which is room for one such body and not for two.
	await Promise.all([1, 2, 3].map(() => begin(url, "/v1/traces", `${32 * 1024 * 1024}`)))
	const closed = [1, 2].map(() => new Promise<void>((resolve) => {
		const socket = connect(Number(new URL(url).port), "127.0.0.1", () => socket.write(body)).on("error", () => {}).on("close", () => resolve())
		onTestFinished(() => void socket.destroy())
	}))
	// The server breaks off the one that finds no more room.
	await Promise.race(closed)
	lock.exec("ROLLBACK")
	lock.close()
}, 15_000)

/** Opens connections that send only `text`. With `stays`, they stay open after the server has ended its side. */
const connectAll = (url: string, count: number, text: string, stays = false) =>
	Promise.all(Array.from({ length: count }, async () => {
		const socket = connect({ port: Number(new URL(url).port), host: "127.0.0.1", allowHalfOpen: stays }).on("error", () => {})
		onTestFinished(() => void socket.destroy())
		await once(socket, "connect")
		if (text !== "") socket.write(text)
		return socket.resume()
	}))

test("connections that send nothing take no room from others", async () => {
	const { url } = await startBotel(temporaryDatabase())
	// More than Chromium opens.
	const silent = await connectAll(url, 512, "")
	const statuses = await Promise.all(Array.from({ length: 50 }, () => fetch(`${url}/api/health`).then(({ status }) => status, String)))
	expect(new Set(statuses)).toEqual(new Set([200]))
	expect(silent.filter(({ closed }) => closed).length).toBe(0)
})

test("connections that send nothing do not delay the stop", async () => {
	const botel = await startBotel(temporaryDatabase())
	await connectAll(botel.url, 5, "")
	const stoppedAt = performance.now()
	expect(await botel.stop()).toBe(0)
	expect(performance.now() - stoppedAt).toBeLessThan(2000)
})

test("connections that were refused take no room from others, although their clients stay and go on sending", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const head = "POST /v1/traces HTTP/1.1\r\nHost: localhost\r\nOrigin: http://evil.example\r\nContent-Length: 30000000\r\n\r\n"
	// In two parts, because the first 200 have to be refused before the others come.
	const sockets = [...await connectAll(url, 190, head, true), ...await connectAll(url, 190, head, true)]
	await expect.poll(() => sockets.filter(({ readableEnded }) => readableEnded).length, { timeout: 10_000, interval: 20 }).toBe(380)
	for (const socket of sockets) socket.write("more")
	expect((await fetch(`${url}/api/health`)).status).toBe(200)
})

test("more connections than the limit are closed at once, and work again when others leave", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const sockets = await connectAll(url, 220, "GET")
	await expect.poll(() => sockets.filter(({ closed }) => closed).length).toBeGreaterThanOrEqual(20)
	await expect(fetch(`${url}/api/health`)).rejects.toThrow()
	for (const socket of sockets) socket.destroy()
	await expect.poll(() => fetch(`${url}/api/health`).then(({ status }) => status, () => 0)).toBe(200)
})

test("queries wait until clients have read their large answers or have left", async () => {
	const botel = await startBotel(temporaryDatabase())
	const traceId = "ab".repeat(16)
	const attributes = [{ key: "text", value: { stringValue: "x".repeat(30_000_000) } }]
	for (let i = 1; i <= 3; i++) {
		const span = { traceId, spanId: `${i}`.padStart(16, "0"), name: "op", startTimeUnixNano: now(), endTimeUnixNano: now(), events: [{ name: "e", attributes }] }
		expect((await botel.post(JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] }))).status).toBe(200)
	}
	const services = () => fetch(`${botel.url}/api/services`).then(({ status }) => status)
	const path = `/api/traces/${traceId}`
	// What was read of an answer stays in memory until all of it is. The system can take over 10 MB, so much more is left unread.
	const sockets = [await readOnly(botel.url, path, 50_000_000), await readOnly(botel.url, path, 0)]
	await expect.poll(services, { timeout: 10_000 }).toBe(503)
	sockets[0]!.destroy()
	await expect.poll(services, { timeout: 2000 }).toBe(200)
	// The other one reads now, and then counts no more.
	const other = readOnly(botel.url, path, 0)
	await expect.poll(services, { timeout: 10_000 }).toBe(503)
	sockets[1]!.resume()
	await expect.poll(services, { timeout: 5000 }).toBe(200)
	await other
}, 40_000)

test("a call and a trace are shown without their logs if those are too large", async () => {
	const botel = await startBotel(temporaryDatabase())
	const [traceId, spanId] = ["ab".repeat(16), "cd".repeat(8)]
	const attributes = [{ key: "ai.prompt", value: { stringValue: "hello" } }]
	await botel.post(JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [{ traceId, spanId, name: "ai.streamText", startTimeUnixNano: now(), endTimeUnixNano: now(), attributes }] }] }] }))
	const record = () => ({ timeUnixNano: now(), traceId, spanId, body: { stringValue: "x".repeat(26_000_000) } })
	for (let i = 0; i < 4; i++) expect((await send(botel.url, "/v1/logs", JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [record()] }] }] }))).status).toBe(200)
	const call = await fetch(`${botel.url}/api/ai/calls/${spanId}`)
	const { data } = (await call.json()) as { data: unknown }
	expect([call.status, data]).toEqual([200, expect.objectContaining({ promptMessages: "hello", logs: [], logsProblem: expect.stringContaining("The 4 logs have 104 MB") })])
	expect((await fetch(`${botel.url}/api/traces/${traceId}`)).status).toBe(200)
	const logs = await fetch(`${botel.url}/api/traces/${traceId}/logs`)
	// The address in the message works.
	const { error } = (await logs.json()) as { error: string }
	expect([logs.status, (await fetch(`${botel.url}${error.match(/\/api\S+/)![0]}`)).status]).toEqual([422, 200])
}, 30_000)

test("queries are answered while telemetry waits for its turn", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const logs = JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: Array.from({ length: 40_000 }, () => ({ timeUnixNano: now(), body: { stringValue: "one of many" } })) }] }] })
	let stored = 0
	const requests = Array.from({ length: 8 }, () => send(url, "/v1/logs", logs).then(({ status }) => void (status === 200 && stored++)))
	// The first is stored and the others wait.
	await expect.poll(() => stored, { interval: 5, timeout: 10_000 }).toBeGreaterThan(0)
	const before = stored
	for (let i = 0; i < 5; i++) expect((await fetch(`${url}/api/services`)).status).toBe(200)
	expect(stored).toBeLessThanOrEqual(before + 1)
	await Promise.all(requests)
}, 60_000)

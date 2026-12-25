// mise run bench-motel. Compare the public HTTP endpoints, including receipt of the full response.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempDisposableSync } from "node:fs"
import { createServer } from "node:net"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as sleep } from "node:timers/promises"
import type { LogItem, SpanItem } from "../web/src/domain.ts"

const batchSize = 512
const warmup = 4
const batches = 16
const total = (warmup + batches) * batchSize
const traceSize = 32
const limit = 100
const median = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]

const attribute = (key: string, stringValue: string) => ({ key, value: { stringValue } })
const resource = { attributes: [attribute("service.name", "bench-api"), attribute("host.name", "bench-host")] }
const scope = { name: "bench" }
const start = Date.now() - total
const spanId = (i: number) => (i + 1).toString(16).padStart(16, "0")
const targetLogs: string[] = []
const targetSpans: string[] = []

// One log per span. Give every record a distinct timestamp so pages have a known order.
const payloads = Array.from({ length: warmup + batches }, (_, batch) => {
	const logRecords = []
	const spans = []
	for (let i = batch * batchSize; i < (batch + 1) * batchSize; i++) {
		const trace = Math.floor(i / traceSize)
		const offset = i % traceSize
		const fields = {
			traceId: (trace + 1).toString(16).padStart(32, "0"),
			spanId: spanId(i),
			attributes: [attribute("tenant", `tenant-${trace % 10}`), attribute("workflow", `workflow-${trace % 4}`)],
		}
		const body = i % 9 === 0 ? `log ${i} search target` : `log ${i} regular payload`
		if (i % 9 === 0) targetLogs.push(body)
		logRecords.push({
			...fields,
			timeUnixNano: `${start + i}000000`,
			body: { stringValue: body },
			severityText: i % 11 === 0 ? "ERROR" : "INFO",
		})
		if (offset === 7) targetSpans.push(fields.spanId)
		spans.push({
			...fields,
			name: offset === 0 ? "request.root" : offset === 7 ? "search.target" : `worker.step.${offset % 5}`,
			kind: offset === 0 ? 2 : 1,
			parentSpanId: offset === 0 ? undefined : spanId(i - offset),
			startTimeUnixNano: `${start + i}000000`,
			endTimeUnixNano: `${start + i + (offset === 0 ? traceSize : 1)}000000`,
		})
	}
	return {
		logs: JSON.stringify({ resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords }] }] }),
		traces: JSON.stringify({ resourceSpans: [{ resource, scopeSpans: [{ scope, spans }] }] }),
	}
})

async function request<T>(url: string, options?: RequestInit) {
	const signal = AbortSignal.timeout(15_000)
	const before = performance.now()
	const response = await fetch(url, { ...options, signal })
	const body = await response.text()
	const ms = performance.now() - before
	assert.equal(response.status, 200, `${url} returned ${response.status}: ${body}`)
	return { ms, result: JSON.parse(body) as T }
}

async function ingest(url: string, signal: "logs" | "traces") {
	let elapsed = 0
	for (const [index, batch] of payloads.entries()) {
		const { ms, result } = await request<{ insertedLogs?: number; insertedSpans?: number }>(`${url}/v1/${signal}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: batch[signal],
		})
		assert.equal(signal === "logs" ? result.insertedLogs : result.insertedSpans, batchSize)
		if (index >= warmup) elapsed += ms
	}
	return batches * batchSize * 1000 / elapsed
}

async function search<T>(url: string, matches: string[], key: (item: T) => string, warmups = 3, samples = 11) {
	const expected = matches.slice(-limit).reverse()
	const times = []
	for (let i = -warmups; i < samples; i++) {
		const { ms, result } = await request<{ data: T[] }>(`${url}&limit=${limit}`)
		assert.deepEqual(result.data.map(key), expected)
		if (i >= 0) times.push(ms)
	}
	return median(times)
}

async function freePort() {
	const server = createServer().listen(0, "127.0.0.1")
	await once(server, "listening")
	const address = server.address()
	assert(address && typeof address !== "string")
	server.close()
	await once(server, "close")
	return address.port
}

type Server = "botel" | "motel"

async function run(name: Server) {
	const url = `http://127.0.0.1:${await freePort()}`
	using dir = mkdtempDisposableSync(resolve("build/bench-"))
	const database = join(dir.path, "telemetry.sqlite")
	const prefix = name.toUpperCase()
	const child = spawn(name === "botel" ? resolve("build/botel") : "motel", ["server"], {
		cwd: dir.path,
		env: {
			PATH: process.env.PATH,
			HOME: dir.path,
			[`${prefix}_RUNTIME_DIR`]: dir.path,
			[`${prefix}_OTEL_BASE_URL`]: url,
			[`${prefix}_OTEL_DB_PATH`]: database,
		},
		stdio: ["ignore", "ignore", "inherit"],
	})
	await once(child, "spawn")
	const closed = once(child, "close")
	try {
		const deadline = performance.now() + 15_000
		while (true) {
			assert(child.exitCode === null && child.signalCode === null, `${name} exited during startup`)
			assert(performance.now() < deadline, `${name} failed to start`)
			const health = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) }).catch(() => null)
			if (health) {
				const info = await health.json()
				assert.equal(info.pid, child.pid)
				assert.equal(info.databasePath, database)
				assert.equal(info.service, `${name}-local-server`)
				console.log(`${name} ${info.version}`)
				break
			}
			await sleep(50)
		}
		const logs = await ingest(url, "logs")
		const spans = await ingest(url, "traces")
		const logSearch = await search<LogItem>(`${url}/api/logs/search?body=target&service=bench-api`, targetLogs, log => log.body)
		const query = `${url}/api/spans/search?operation=search.target&parentOperation=request.root`
		const id = (item: SpanItem) => item.span.spanId
		const spanSearch = await search(query, targetSpans, id)
		const serviceSearch = await search(`${query}&service=bench-api`, targetSpans, id, 1, 3)
		using db = new DatabaseSync(database, { readOnly: true })
		for (const table of ["logs", "spans"]) {
			assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n, total)
		}
		return { logs, spans, logSearch, spanSearch, serviceSearch }
	} finally {
		child.kill()
		const timeout = setTimeout(() => child.kill("SIGKILL"), 5000)
		await closed
		clearTimeout(timeout)
	}
}

type Result = Awaited<ReturnType<typeof run>>
const results: Record<Server, Result[]> = { botel: [], motel: [] }
const order: Server[] = ["botel", "motel"]
for (let pair = 1; pair <= 5; pair++) {
	for (const name of order) {
		const result = await run(name)
		results[name].push(result)
		console.log(
			`Run ${pair}: ${result.logs.toFixed(0)} logs/s, ${result.spans.toFixed(0)} spans/s,`,
			`log search ${result.logSearch.toFixed(2)} ms, span search ${result.spanSearch.toFixed(2)} ms,`,
			`with service ${result.serviceSearch.toFixed(2)} ms`,
		)
	}
	order.reverse()
}

console.log("Medians of five runs")
console.table(Object.entries(results).map(([server, runs]) => ({
	server,
	"logs/s": Math.round(median(runs.map(r => r.logs))),
	"spans/s": Math.round(median(runs.map(r => r.spans))),
	"log search (ms)": median(runs.map(r => r.logSearch)).toFixed(2),
	"span search (ms)": median(runs.map(r => r.spanSearch)).toFixed(2),
	"with service (ms)": median(runs.map(r => r.serviceSearch)).toFixed(2),
})))

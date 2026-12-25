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
import { ingest, median, payloads, request, targetLogs, targetSpans, total } from "./workload.mts"

const limit = 100
const data = payloads()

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
		const { rate: logs } = await ingest(url, "logs", data)
		const { rate: spans } = await ingest(url, "traces", data)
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

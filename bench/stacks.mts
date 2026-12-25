// mise run bench-stacks. Only the HTTP requests are timed, never Docker commands.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import type { LogItem, TraceItem } from "../web/src/domain.ts"
import { ingest, median, request, spanId, targetLogs, total, traceId, traceSize } from "./workload.mts"

const servers = ["botel", "motel", "lgtm", "jaeger", "openobserve"] as const
type Server = typeof servers[number]
const project = `botel-bench-${randomUUID()}`
const password = `${randomUUID()}Aa1!`
const auth = { authorization: `Basic ${Buffer.from("bench@example.com:" + password).toString("base64")}` }

function compose(...args: string[]) {
	return execFileSync("docker", ["compose", "-p", project, "-f", "bench/compose.yaml", ...args], {
		env: { ...process.env, ZO_ROOT_USER_PASSWORD: password },
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim()
}

async function ready(url: string) {
	const deadline = performance.now() + 90_000
	while (performance.now() < deadline) {
		const response = await fetch(url, { signal: AbortSignal.timeout(2000) }).catch(() => null)
		await response?.body?.cancel()
		if (response?.ok) return
		await sleep(250)
	}
	throw new Error(`Timed out waiting for ${url}`)
}

type Read = () => Promise<{ ms: number; values: string[] }>
type Backend = {
	url: string
	logs?: Read
	logCount?: () => Promise<number>
	trace: (id: string) => ReturnType<Read>
}

async function backend(name: Server): Promise<Backend> {
	const port = (n: number) => "http://" + compose("port", name, String(n))
	if (name === "jaeger") {
		const api = port(16686)
		await ready(api + "/api/v3/services")
		return {
			url: port(4318),
			async trace(id) {
				type Trace = { spans: { spanID: string }[] }
				const { ms, result } = await request<{ data: Trace[] }>(`${api}/api/traces/${id}`)
				return { ms, values: result.data[0].spans.map(s => s.spanID) }
			},
		}
	}
	if (name === "lgtm") {
		const loki = port(3100) + "/loki/api/v1"
		const tempo = port(3200)
		await Promise.all([3100, 3200, 13133].map(n => ready(port(n) + "/ready")))
		const filter = '{service_name="bench-api"}'
		const query = encodeURIComponent(`${filter} |= "target"`)
		return {
			url: port(4318),
			async logs() {
				type Stream = { values: [string, string][] }
				const { ms, result } = await request<{ data: { result: Stream[] } }>(`${loki}/query_range?query=${query}&since=1h&limit=100`)
				return { ms, values: result.data.result.flatMap(s => s.values.map(([, body]) => body)) }
			},
			async logCount() {
				const expr = encodeURIComponent(`sum(count_over_time(${filter}[1h]))`)
				type Count = { value: [number, string] }
				const { result } = await request<{ data: { result: Count[] } }>(`${loki}/query?query=${expr}`)
				return Number(result.data.result[0].value[1])
			},
			async trace(id) {
				type Batch = { scopeSpans: { spans: { spanId: string }[] }[] }
				const { ms, result } = await request<{ batches: Batch[] }>(`${tempo}/api/traces/${id}`)
				const spans = result.batches.flatMap(b => b.scopeSpans.flatMap(scope => scope.spans))
				return { ms, values: spans.map(s => Buffer.from(s.spanId, "base64").toString("hex")) }
			},
		}
	}
	if (name === "openobserve") {
		const url = port(5080) + "/api/default"
		await ready(port(5080) + "/healthz")
		const sql = <T,>(type: "logs" | "traces", sql: string) =>
			request<{ hits: T[] }>(`${url}/_search?type=${type}`, {
				method: "POST",
				headers: { ...auth, "content-type": "application/json" },
				body: JSON.stringify({ query: { sql, start_time: (Date.now() - 3_600_000) * 1000, end_time: Date.now() * 1000, size: 100 } }),
			})
		return {
			url,
			async logs() {
				const { ms, result } = await sql<{ body: string }>("logs",
					`SELECT * FROM "default" WHERE service_name = 'bench-api' AND body LIKE '%target%' ORDER BY _timestamp DESC LIMIT 100`,
				)
				return { ms, values: result.hits.map(log => log.body) }
			},
			async logCount() {
				const { result } = await sql<{ n: number }>("logs", 'SELECT count(*) AS n FROM "default"')
				return result.hits[0].n
			},
			async trace(id) {
				const { ms, result } = await sql<{ span_id: string }>("traces", `SELECT * FROM "default" WHERE trace_id = '${id}'`)
				return { ms, values: result.hits.map(span => span.span_id) }
			},
		}
	}
	const url = port(27686)
	await ready(url + "/api/health")
	return {
		url,
		async logs() {
			const { ms, result } = await request<{ data: LogItem[] }>(url + "/api/logs/search?body=target&service=bench-api&limit=100")
			return { ms, values: result.data.map(log => log.body) }
		},
		async logCount() {
			const { result } = await request<{ data: { count: number }[] }>(url + "/api/logs/stats?groupBy=service&agg=count")
			return result.data[0].count
		},
		async trace(id) {
			const { ms, result } = await request<{ data: TraceItem }>(`${url}/api/traces/${id}`)
			return { ms, values: result.data.spans.map(s => s.spanId) }
		},
	}
}

// Include the successful read and any polling in the delay after the last acknowledgement.
async function measure(read: Read, expected: string[]) {
	const before = performance.now()
	expected.sort()
	while (true) {
		try {
			const { values } = await read()
			assert.deepEqual(values.sort(), expected)
			break
		} catch (error) {
			if (performance.now() - before > 30_000) throw error
			await sleep(25)
		}
	}
	const delay = performance.now() - before
	const times = []
	for (let i = -3; i < 11; i++) {
		const { values, ms } = await read()
		assert.deepEqual(values.sort(), expected)
		if (i >= 0) times.push(ms)
	}
	return { delay, latency: median(times) }
}

const traces = total / traceSize
const ids = (trace: number) => Array.from({ length: traceSize }, (_, i) => spanId(trace * traceSize + i))

function cleanup() {
	compose("down", "--volumes", "--timeout", "1")
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.once(signal, () => {
		cleanup()
		process.exit(signal === "SIGINT" ? 130 : 143)
	})
}

async function run(name: Server) {
	try {
		compose("up", "-d", name)
		const api = await backend(name)
		const standard = name !== "botel" && name !== "motel"
		const headers = name === "openobserve" ? auth : {}
		const logs = api.logs && await ingest(api.url, "logs", standard, headers)
		const search = api.logs && await measure(api.logs, targetLogs.slice(-100))
		const spans = await ingest(api.url, "traces", standard, headers)
		const trace = await measure(() => api.trace(traceId(traces - 1)), ids(traces - 1))

		// Check the full workload outside the timed requests.
		if (api.logCount) assert.equal(await api.logCount(), total)
		for (let i = 0; i < traces; i++) {
			const { values } = await api.trace(traceId(i))
			assert.deepEqual(values.sort(), ids(i))
		}
		return {
			logs, spans,
			logDelay: search?.delay, traceDelay: trace.delay,
			logSearch: search?.latency, traceLookup: trace.latency,
		}
	} finally {
		cleanup()
	}
}

type Result = Awaited<ReturnType<typeof run>>
const results = new Map<Server, Result[]>()
for (let round = 0; round < servers.length; round++) {
	for (const name of [...servers.slice(round), ...servers.slice(0, round)]) {
		console.log(`Run ${round + 1} of ${servers.length} · ${name}`)
		const result = await run(name)
		console.log(JSON.stringify(result))
		const runs = results.get(name) ?? []
		runs.push(result)
		results.set(name, runs)
	}
}

console.log("Medians · acknowledged records/s and milliseconds")
console.table(Array.from(results, ([server, runs]) => {
	const value = (key: keyof Result, digits = 2) => {
		const samples = runs.map(run => run[key]).filter(n => n !== undefined)
		return samples.length ? median(samples).toFixed(digits) : "—"
	}
	return {
		server, "logs/s": value("logs", 0), "spans/s": value("spans", 0),
		logDelay: value("logDelay"), traceDelay: value("traceDelay"),
		logSearch: value("logSearch"), traceLookup: value("traceLookup"),
	}
}))

// mise run bench-stacks. Only the HTTP requests are timed, never Docker commands.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import type { LogItem, MetricSeriesItem, SpanItem, TraceItem } from "../web/src/domain.ts"
import { gauge, metricPayloads, series } from "../web/bench/metrics.mts"
import { encode, writeOtlp } from "../web/bench/otlp.mts"
import { createReport } from "./report.mts"
import { resources } from "./resources.mts"
import { batches, median, records, request, requestText, spanId, targetLogs, targetSpans, total, traceId, traceSize, warmup, writeBatches } from "./workload.mts"

const victoria = { traces: "victoriatraces", logs: "victorialogs", metrics: "victoriametrics" } as const
const signals = ["traces", "logs", "metrics"] as const
const servers = {
	traces: ["botel", "motel", "lgtm", "jaeger", "openobserve", victoria.traces],
	logs: ["botel", "motel", "lgtm", "openobserve", victoria.logs],
	metrics: ["botel", victoria.metrics, "lgtm", "openobserve"],
	mixed: ["botel", "lgtm", "victoria"],
} as const
type Signal = typeof signals[number]
type Workload = keyof typeof servers
type Server = typeof servers[Workload][number]
const rounds = Number(process.env.BENCH_ROUNDS ?? 8)
assert(Number.isSafeInteger(rounds) && rounds > 0, "BENCH_ROUNDS must be a positive integer")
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
	trace?: (id: string) => ReturnType<Read>
	spans?: Read
	metric?: (slot: number, lastSample: number) => ReturnType<Read>
}

function promQuery(url: string, headers: Record<string, string> = {}) {
	return async (slot: number) => {
		const expr = encodeURIComponent(`${gauge}{slot="${slot}"}[1h]`)
		type Series = { values: [number, string][] }
		const { ms, result } = await request<{ data: { result: Series[] } }>(`${url}/api/v1/query?query=${expr}`, { headers })
		return { ms, values: result.data.result.flatMap(s => s.values.map(([time, value]) => `${time}=${value}`)) }
	}
}

async function backend(name: Exclude<Server, "victoria">): Promise<Backend> {
	const port = (n: number) => "http://" + compose("port", name, String(n))
	if (name === "victorialogs" || name === "victoriatraces") {
		const url = port(name === "victorialogs" ? 9428 : 10428)
		await ready(url + "/health")
		const query = url + "/select/logsql/query?query="
		// LogsQL streams one JSON object per line. A limit selects the newest matches.
		async function search(filter: string, field: "_msg" | "span_id") {
			const { ms, body } = await requestText(query + encodeURIComponent(filter) + "&limit=100")
			const values = body.trim().split("\n").filter(Boolean).map(line => {
				const row: Record<string, string> = JSON.parse(line)
				return row[field]
			})
			return { ms, values }
		}
		return {
			url: url + "/insert/opentelemetry",
			logs: () => search('service.name:="bench-api" _msg:target', "_msg"),
			async logCount() {
				const { result } = await request<{ n: string }>(query + encodeURIComponent("* | stats count() as n"))
				return Number(result.n)
			},
			spans: () => search('name:="search.target" "span_attr:tenant":="tenant-9"', "span_id"),
			trace: id => search(`trace_id:="${id}"`, "span_id"),
		}
	}
	if (name === "victoriametrics") {
		const url = port(8428)
		await ready(url + "/health")
		return { url: url + "/opentelemetry", metric: promQuery(url) }
	}
	if (name === "jaeger") {
		const api = port(16686)
		await ready(api + "/api/v3/services")
		const query = new URLSearchParams({
			"query.service_name": "bench-api",
			"query.operation_name": "search.target",
			"query.attributes": JSON.stringify({ tenant: "tenant-9" }),
			"query.start_time_min": new Date(Date.now() - 3_600_000).toISOString(),
			"query.start_time_max": new Date().toISOString(),
			"query.search_depth": "100",
		})
		return {
			url: port(4318),
			async spans() {
				// Jaeger finds traces by span and returns every span in those traces.
				type Resource = { scopeSpans: { spans: { name: string; spanId: string }[] }[] }
				const { ms, result } = await request<{ result: { resourceSpans: Resource[] } }>(`${api}/api/v3/traces?${query}`)
				const spans = result.result.resourceSpans.flatMap(r => r.scopeSpans.flatMap(s => s.spans))
				return { ms, values: spans.filter(s => s.name === "search.target").map(s => s.spanId) }
			},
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
		await ready(port(9090) + "/-/ready")
		await Promise.all([3100, 3200, 13133].map(n => ready(port(n) + "/ready")))
		const filter = '{service_name="bench-api"}'
		const query = encodeURIComponent(`${filter} |= "target"`)
		return {
			url: port(4318),
			metric: promQuery(port(9090)),
			async spans() {
				const expr = encodeURIComponent('{name="search.target" && span.tenant="tenant-9"}')
				type Trace = { spanSet: { spans: { spanID: string }[] } }
				const { ms, result } = await request<{ traces: Trace[] }>(`${tempo}/api/search?q=${expr}&limit=100`)
				return { ms, values: result.traces.flatMap(t => t.spanSet.spans.map(s => s.spanID)) }
			},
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
			metric: promQuery(url + "/prometheus", auth),
			async spans() {
				const { ms, result } = await sql<{ span_id: string }>("traces",
					`SELECT * FROM "default" WHERE operation_name = 'search.target' AND tenant = 'tenant-9'`,
				)
				return { ms, values: result.hits.map(span => span.span_id) }
			},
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
		async metric(slot, lastSample) {
			const path = `/api/metrics/series?name=${gauge}&attr.slot=${slot}&step=10s`
			const { ms, result } = await request<{ data: MetricSeriesItem[] }>(url + path)
			// Botel can carry the last gauge value forward beyond the last sample.
			const points = result.data[0].groups[0].points.filter(p => Date.parse(p.time) / 1000 <= lastSample)
			return { ms, values: points.map(p => `${Date.parse(p.time) / 1000}=${p.average}`) }
		},
		async spans() {
			const path = "/api/spans/search?operation=search.target&attr.tenant=tenant-9&limit=100"
			const { ms, result } = await request<{ data: SpanItem[] }>(url + path)
			return { ms, values: result.data.map(item => item.span.spanId) }
		},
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
			const elapsed = performance.now() - before
			if (elapsed > 60_000) throw error
			// Limit the load from polling slower indexes.
			await sleep(elapsed < 500 ? 25 : 250)
		}
	}
	const delay = performance.now() - before
	const times = []
	for (let i = -3; i < 11; i++) {
		const { values, ms } = await read()
		assert.deepEqual(values.sort(), expected)
		if (i >= 0) times.push(ms)
	}
	return { delay, latency: median(times), spanSearch: undefined }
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

function prepare(api: Backend, signal: Signal, headers: Record<string, string>, data: ReturnType<typeof records>) {
	if (signal === "metrics") {
		const metrics = metricPayloads()
		const { metric } = api
		assert(metric)
		const read = (slot: number) => metric(slot, metrics.lastSample)
		return {
			send: (index: number) => writeOtlp(api.url, signal, metrics.payloads[index], headers),
			measure: () => measure(() => read(series - 1), metrics.samples(series - 1)),
			async verify() {
				for (let i = 0; i < series; i++) {
					assert.deepEqual((await read(i)).values.sort(), metrics.samples(i))
				}
			},
		}
	}
	const payloads = encode(signal, data)
	const send = (index: number) => writeOtlp(api.url, signal, payloads[index], headers)
	if (signal === "logs") {
		const { logs, logCount } = api
		assert(logs && logCount)
		return {
			send,
			measure: () => measure(logs, targetLogs.slice(-100)),
			async verify() { assert.equal(await logCount(), total) },
		}
	}
	const { trace, spans } = api
	assert(trace && spans)
	return {
		send,
		async measure() {
			const read = await measure(() => trace(traceId(traces - 1)), ids(traces - 1))
			const search = await measure(spans, targetSpans.filter((_, i) => i % 10 === 9))
			return { ...read, spanSearch: search.latency }
		},
		async verify() {
			for (let i = 0; i < traces; i++) {
				assert.deepEqual((await trace(traceId(i))).values.sort(), ids(i))
			}
		},
	}
}

async function run(name: Server, workload: Workload) {
	const services = name === "victoria" ? Object.values(victoria) : [name]
	try {
		compose("up", "-d", "--wait", "--wait-timeout", "90", ...services)
		const apis = new Map(await Promise.all(services.map(async service => [service, await backend(service)] as const)))
		const data = workload === "metrics" ? [] : records()
		const jobs = (workload === "mixed" ? signals : [workload]).map(signal => {
			const api = apis.get(name === "victoria" ? victoria[signal] : name)
			assert(api)
			return prepare(api, signal, name === "openobserve" ? auth : {}, data)
		})
		const containers = services.map(service => compose("ps", "-q", service))
		using usage = resources(containers, workload === "mixed")
		let timing
		if (workload === "mixed") {
			for (let i = 0; i < warmup + batches; i++) {
				for (const job of jobs) await job.send(i)
			}
			for (const job of jobs) await job.measure()
		} else {
			const [job] = jobs
			const writes = await writeBatches(job.send)
			const read = await job.measure()
			timing = { ...writes, ...read }
		}
		const result = { ...usage.finish(), timing }
		for (const job of jobs) await job.verify()
		return result
	} finally {
		cleanup()
	}
}

export type Result = Awaited<ReturnType<typeof run>>

const selected = process.argv[2]
assert(process.argv.length <= 3 && (selected === undefined || Object.hasOwn(servers, selected)), "Choose traces, logs, metrics or mixed")
const report = createReport(rounds, compose("config", "--images"))
for (const signal of [...signals, "mixed"] as const) {
	if (selected && signal !== selected) continue
	const results = new Map<Server, Result[]>()
	const order: Server[] = [...servers[signal]]
	for (let round = 1; round <= rounds; round++) {
		for (const server of order) {
			console.log(`${signal} · ${round}/${rounds} · ${server}`)
			const result = await run(server, signal)
			report.record(signal, server, round, result)
			const runs = results.get(server) ?? []
			runs.push(result)
			results.set(server, runs)
		}
		order.push(order.shift()!)
	}
	report.summarize(signal, results)
}
report.finish()

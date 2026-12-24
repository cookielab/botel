import { spawn } from "node:child_process"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { Effect } from "effect"
import { expect, onTestFinished, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"
import { openPage } from "./browser.ts"
import { type Botel, bundle, dsn, envelope, errorsOf, newId, sendEnvelope, startSite } from "./sentry.ts"

/** Runs a program with a server that says its address in a line, and returns that. */
const startService = async (program: string) => {
	const child = spawn(process.execPath, ["--input-type=module", "-e", program], { cwd: import.meta.dirname, stdio: ["ignore", "pipe", "inherit"] })
	onTestFinished(() => void child.kill("SIGKILL"))
	const [line] = await once(child.stdout.setEncoding("utf8"), "data")
	return (line as string).trim()
}

const CORS = `{ "access-control-allow-origin": "*", "access-control-allow-headers": "traceparent, sentry-trace, baggage" }`

/** A service with OpenTelemetry that answers after a query, and sends its spans at once. */
const otlpService = (url: string) => `
import { createServer } from "node:http"
import { ROOT_CONTEXT, SpanKind, trace } from "@opentelemetry/api"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace"
const provider = new TracerProvider({ resource: resourceFromAttributes({ "service.name": "stock" }), spanProcessors: [new SimpleSpanProcessor({ exporter: new OTLPTraceExporter({ url: "${url}/v1/traces" }) })] })
const tracer = provider.getTracer("stock")
const server = createServer((request, response) => {
	// What an instrumentation for HTTP does with the header.
	const [, traceId, spanId, flags] = (request.headers.traceparent ?? "").split("-")
	const parent = traceId ? trace.setSpanContext(ROOT_CONTEXT, { traceId, spanId, traceFlags: Number(flags), isRemote: true }) : ROOT_CONTEXT
	const span = tracer.startSpan("GET /stock", { kind: SpanKind.SERVER }, parent)
	tracer.startSpan("SELECT stock", { kind: SpanKind.CLIENT }, trace.setSpan(parent, span)).end()
	span.end()
	response.writeHead(200, ${CORS}).end("3")
}).listen(0, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port))`

/** A service with the SDK for Node that asks the one above. */
const sentryService = (url: string, stock: string, options: string) => `
import * as Sentry from "@sentry/node"
Sentry.init({ dsn: ${JSON.stringify(dsn(url, "api"))}, tracesSampleRate: 1, propagateTraceparent: true, enableLogs: true, ${options} })
const { createServer } = await import("node:http")
const server = createServer(async (request, response) => {
	if (request.method === "OPTIONS") return response.writeHead(204, ${CORS}).end()
	const left = await Sentry.startSpan({ name: "SELECT * FROM carts", op: "db" }, () => fetch("${stock}/stock").then((answer) => answer.text()))
	Sentry.logger.warn("low stock", { left })
	Sentry.captureException(new Error("sold out"))
	response.writeHead(200, ${CORS}).end(left)
}).listen(0, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port))`

const page = (url: string, api: string, options: string) => `
import * as Sentry from "sentry"
const name = { "service.name": "web-shop" }
Sentry.init({ dsn: ${JSON.stringify(dsn(url, "web"))}, tracesSampleRate: 1, enableLogs: true, tracePropagationTargets: ["${api}"], propagateTraceparent: true,
	initialScope: { tags: name, attributes: name }, integrations: [Sentry.browserTracingIntegration({ idleTimeout: 300 })], ${options} })
document.body.innerHTML = "<h1>Shop</h1><button>Buy</button>"
document.querySelector("button").onclick = () => Sentry.startSpan({ name: "checkout", op: "ui.action" }, async () => {
	await fetch("${api}/cart?user=1", { method: "POST" })
	Sentry.logger.info("bought")
	Sentry.metrics.count("orders", 2)
	Sentry.captureException(new Error("no receipt"))
})`

type SpanItem = Awaited<ReturnType<typeof spansOf>>[number][number]
const spansOf = async ({ api }: Botel) => {
	const { data: traces } = await Effect.runPromise(api.traces({ query: {} }))
	return Promise.all(traces.map(({ traceId }) => Effect.runPromise(api.traceSpans({ params: { traceId } })).then(({ data }) => data)))
}

test.each([
	["11, stream", "@sentry/browser", ""],
	["11, static", "@sentry/browser", `traceLifecycle: "static"`],
	["10", "@sentry/browser-10", ""],
] as const)("a page with version %s, a service with the SDK for Node and one with OpenTelemetry are one trace, with the errors on their spans", async (_name, sdk, options) => {
	const botel = await startBotel(temporaryDatabase())
	const stock = await startService(otlpService(botel.url))
	const api = await startService(sentryService(botel.url, stock, options))
	const site = await startSite(await bundle(page(botel.url, api, options), sdk, true))
	const { page: tab, errors: problems } = await openPage()
	const names = async () => (await spansOf(botel)).flat().map(({ span }) => span.operationName)
	await tab.goto(site)
	// Until it ends, what somebody does belongs to it.
	await expect.poll(names, { timeout: 10_000 }).toContain("pageload /")
	await tab.click("button")
	// The SDKs wait up to 5 s before they send.
	await expect.poll(names, { timeout: 20_000 }).toEqual(expect.arrayContaining(["pageload /", "checkout", "SELECT * FROM carts", "SELECT stock"]))
	await expect.poll(async () => (await errorsOf(botel)).length).toBe(2)
	await expect.poll(async () => (await Effect.runPromise(botel.api.logs({ query: {} }))).data.length, { timeout: 10_000 }).toBe(2)
	expect(problems).toEqual([])

	const [spans, ...others] = await spansOf(botel)
	expect(others).toEqual([])
	const named = (pattern: RegExp) => spans!.find(({ span }) => pattern.test(span.operationName))!
	/** The names from a span up to its root. */
	const path = (item: SpanItem | undefined): Array<string> => item === undefined ? [] : [item.span.operationName, ...path(spans!.find(({ span }) => span.spanId === item.span.parentSpanId))]
	expect(path(named(/^SELECT stock/))).toEqual([
		"SELECT stock", "GET /stock", expect.stringMatching(/^GET .*\/stock$/), "SELECT * FROM carts", expect.stringMatching(/^POST/), expect.stringMatching(/^POST .*127\.0\.0\.1.*\/cart$/), "checkout",
	])
	expect(path(named(/^resource\.script/))).toEqual(["resource.script /app.js", "pageload /"])
	expect(Object.fromEntries(["checkout", "SELECT * FROM carts", "SELECT stock"].map((name) => [name, spans!.find(({ span }) => span.operationName === name)!.span.serviceName]))).toEqual({ checkout: "web-shop", "SELECT * FROM carts": "api", "SELECT stock": "stock" })
	expect(spans!.every(({ span }) => !span.isRunning && span.warnings.length === 0)).toBe(true)
	// Botel says where a page is from, and only for pages.
	expect(spans!.every(({ span }) => span.tags["botel.page.origin"] === (["api", "stock"].includes(span.serviceName) ? undefined : site))).toBe(true)

	const traceId = spans![0]!.traceId
	const places = Object.fromEntries((await errorsOf(botel)).map((error) => [error.value, [error.serviceName, error.traceId, error.spanId]]))
	expect(places).toEqual({ "no receipt": ["web-shop", traceId, named(/^checkout/).span.spanId], "sold out": ["api", traceId, named(/^POST(?! .*127)/).span.spanId] })
	const { data: logs } = await Effect.runPromise(botel.api.logs({ query: {} }))
	expect(Object.fromEntries(logs.map((log) => [log.body, [log.severityText, log.serviceName, log.traceId, log.spanId]]))).toEqual({
		bought: ["INFO", "web-shop", traceId, named(/^checkout/).span.spanId],
		"low stock": ["WARN", "api", traceId, named(/^POST(?! .*127)/).span.spanId],
	})
	const { data: [orders] } = await Effect.runPromise(botel.api.metricSeries({ query: { name: "orders" } }))
	expect(orders).toMatchObject({ serviceName: "web-shop", type: "sum", groups: [{ total: { increase: 2 } }] })
}, 60_000)

const now = Date.now() / 1000 - 60
const traceId = newId()
const child = (id: string, parent: string | undefined, name: string, at: number) => ({ trace_id: traceId, span_id: id.padStart(16, "0"), ...(parent && { parent_span_id: parent.padStart(16, "0") }), start_timestamp: now + at, name })
const container = (...items: ReadonlyArray<unknown>) => [{ type: "span", item_count: items.length }, { version: 2, items }] as const

test("a trace that arrives in pieces, in any order and twice is complete and has nothing twice", async () => {
	const pieces = [
		envelope({}, container({ ...child("a", undefined, "root", 0), end_timestamp: now + 9 })),
		envelope({}, container({ ...child("b", "a", "first", 1), end_timestamp: now + 2 }, { ...child("c", "b", "second", 1), end_timestamp: now + 2, status: "error" })),
		envelope({ event_id: newId() }, [{ type: "transaction" }, {
			transaction: "third", start_timestamp: now + 3, timestamp: now + 4, contexts: { trace: { trace_id: traceId, span_id: "d".padStart(16, "0"), parent_span_id: "a".padStart(16, "0") } },
			spans: [{ ...child("e", "d", "", 3), description: "fourth", timestamp: now + 4 }],
		}]),
	]
	for (const order of [[0, 1, 2], [2, 1, 0, 1, 2], [1, 1, 2, 0, 0, 2]]) {
		const botel = await startBotel(temporaryDatabase())
		for (const piece of order) expect((await sendEnvelope(botel.url, pieces[piece]!))[0]).toBe(200)
		const { data: [summary] } = await Effect.runPromise(botel.api.traces({ query: {} }))
		expect(summary).toMatchObject({ rootOperationName: "root", spanCount: 5, errorCount: 1, durationMs: 9000, isRunning: false, warnings: [] })
		const { data } = await Effect.runPromise(botel.api.traceSpans({ params: { traceId } }))
		expect(data.map(({ span }) => [span.depth, span.operationName])).toEqual([[0, "root"], [1, "first"], [2, "second"], [1, "third"], [2, "fourth"]])
	}
})

test("metrics have the values that were counted, also equal ones of one millisecond and envelopes that are sent again", async () => {
	const botel = await startBotel(temporaryDatabase())
	const at = Math.floor(now) + 0.5
	const metric = (type: string, value: number, sequence: number, attributes: Record<string, string> = {}) => ({
		timestamp: at, trace_id: traceId, name: type, type, value, ...(type === "distribution" && { unit: "millisecond" }),
		attributes: Object.fromEntries(Object.entries({ ...attributes, "sentry.timestamp.sequence": sequence }).map(([key, value]) => [key, { value, type: "string" }])),
	})
	const send = (...items: ReadonlyArray<unknown>) => sendEnvelope(botel.url, envelope({}, [{ type: "trace_metric" }, { version: 2, items }]))
	const first = [metric("counter", 1, 0, { route: "/a" }), metric("counter", 1, 1, { route: "/a" }), metric("counter", 5, 2, { route: "/b" })]
	await send(...first)
	// The same envelope again, and the next one of the same millisecond with an equal sum.
	await send(...first)
	await send(metric("counter", 1, 3, { route: "/a" }), metric("counter", 1, 4, { route: "/a" }))
	await send(...Array.from({ length: 100 }, (_, i) => metric("distribution", i + 1, i)))
	await send(metric("gauge", 4, 0), metric("gauge", 4, 1), metric("gauge", 10, 2))

	// The last value is that of the last call, also within one millisecond. An SDK numbers from 0 again if its own rounding begins another one.
	const levels = [[0.0001, 7, 3], [0.0002, 0, 5], [0.0002, 1, 2], [0.0002, 2, 8], [0.0002, 3, 1]] as const
	await send(...levels.toReversed().map(([more, sequence, value]) => ({ ...metric("gauge", value, sequence), name: "level", timestamp: at + more })))

	const series = async (name: string) => (await Effect.runPromise(botel.api.metricSeries({ query: { name, ...(name === "counter" && { groupBy: "attr.route" }) } }))).data[0]!
	expect((await series("counter")).groups.map(({ group, total }) => [group, total.increase])).toEqual([["/b", 5], ["/a", 4]])
	expect((await series("gauge")).groups[0]!.total).toMatchObject({ average: 6, min: 4, max: 10 })
	expect((await series("level")).groups[0]!.total).toMatchObject({ last: 1, max: 8 })
	const { unit, groups: [distribution] } = await series("distribution")
	expect(unit).toBe("ms")
	const { count, average, p50, p95, p99 } = distribution!.total
	expect([count, average]).toEqual([100, 50.5])
	// The real ones are 50, 95 and 99, and a bucket is at most 16% wide.
	for (const [estimate, real] of [[p50, 50], [p95, 95], [p99, 99]] as const) expect(Math.abs(estimate! / real - 1)).toBeLessThan(0.08)
})

test("what an envelope may store is limited, and what is too much is refused by itself", async () => {
	const database = temporaryDatabase()
	const botel = await startBotel(database)
	const id = newId()
	// Each span would store the 1 MB in the name of its release again.
	const spans = Array.from({ length: 400 }, (_, i) => ({ ...child(`${i + 1}`, "a", "", 0), timestamp: now + 1 }))
	const transaction = { transaction: "large", release: "x".repeat(1_000_000), start_timestamp: now, timestamp: now + 1, contexts: { trace: { trace_id: traceId, span_id: "a".padStart(16, "0") } }, spans }
	const many = `{"items":[${Array(1_000_001).fill("{}").join()}]}`
	const body = envelope({ event_id: id }, [{ type: "transaction" }, transaction], [{ type: "event" }, { message: "kept" }], container({ ...child("b", undefined, "kept", 0), end_timestamp: now + 1 }), [{ type: "log" }, many], [{ type: "log" }, { items: [{ timestamp: now, body: "after it" }] }])
	expect(await sendEnvelope(botel.url, body)).toEqual([200, { id }])
	expect((await errorsOf(botel)).map(({ value }) => value)).toEqual(["kept"])
	expect((await spansOf(botel)).flat().map(({ span }) => span.operationName)).toEqual(["kept"])
	expect(botel.output.stderr).toContain("refused 401 spans of an envelope: the envelope would store over 320 MB")
	expect(botel.output.stderr).toContain("refused 1 logs of an envelope: the envelope holds over 1000000 objects")
	const probe = new DatabaseSync(database, { readOnly: true })
	expect(probe.prepare("SELECT count(*) AS count FROM logs").get()).toEqual({ count: 1 })
	probe.close()
}, 30_000)

test("a small envelope that names a million copies of a long text needs no memory", async () => {
	const botel = await startBotel(temporaryDatabase())
	const { pid } = await (await fetch(`${botel.url}/api/health`)).json() as { pid: number }
	const fields = Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`f${i}`, i]))
	const transaction = { start_timestamp: now, timestamp: now, contexts: { trace: { trace_id: traceId, span_id: "a".padStart(16, "0") }, ["c".repeat(300_000)]: fields } }
	expect((await sendEnvelope(botel.url, envelope({}, [{ type: "transaction" }, transaction])))[0]).toBe(200)
	// A name of the service that all spans share.
	const items = Array.from({ length: 20_000 }, (_, i) => ({ ...child(`${i + 1}`, undefined, "", 0), end_timestamp: now }))
	const body = envelope({ dsn: `http://${"s".repeat(1_000_000)}@localhost/1` }, container(...items))
	expect((await fetch(`${botel.url}/api/1/envelope/`, { method: "POST", body })).status).toBe(200)
	expect(botel.output.stderr).toContain("refused 1 spans of an envelope: the envelope would store over 320 MB")
	const peak = Number(/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))![1]) / 1024
	expect(peak).toBeLessThan(600)
}, 30_000)

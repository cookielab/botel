import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { context, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace"
import { Effect } from "effect"
import { expect, test } from "vitest"
import { runToExit, startBotel, temporaryDatabase } from "./botel.ts"

const run = Effect.runPromise

/** An OTLP request with one span that started now and took a second. */
const oneSpan = (span: Record<string, unknown>) => {
	const now = BigInt(Date.now()) * 1_000_000n
	return JSON.stringify({
		resourceSpans: [{
			resource: { attributes: [{ key: "service.name", value: { stringValue: "raw" } }] },
			scopeSpans: [{ spans: [{ name: "op", startTimeUnixNano: `${now}`, endTimeUnixNano: `${now + 1_000_000_000n}`, ...span }] }],
		}],
	})
}

/** What a real app does: an instrumented request that fails. */
const exportFailedRequest = async (url: string) => {
	const provider = new TracerProvider({
		resource: resourceFromAttributes({ "service.name": "shop" }),
		spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${url}/v1/traces` }) })],
	})
	const tracer = provider.getTracer("shop-tracer")
	const root = tracer.startSpan("GET /cart", { kind: SpanKind.SERVER, attributes: { "http.route": "/cart", retries: 2, tags: ["a", "b"] } })
	const child = tracer.startSpan("SELECT cart", { kind: SpanKind.CLIENT }, trace.setSpan(context.active(), root))
	child.addEvent("cache miss", { key: "cart:1" })
	child.recordException(new Error("connection reset"))
	child.setStatus({ code: SpanStatusCode.ERROR, message: "connection reset" })
	child.end()
	root.end()
	await provider.shutdown()
	return { traceId: root.spanContext().traceId, rootId: root.spanContext().spanId, childId: child.spanContext().spanId }
}

test("a trace from an OpenTelemetry app reads back through the typed client, also after a restart", async () => {
	const database = temporaryDatabase()
	const first = await startBotel(database)
	const { traceId, rootId, childId } = await exportFailedRequest(first.url)

	const read = async ({ api }: typeof first) => ({
		services: await run(api.services()),
		list: await run(api.traces({ query: { service: "shop", limit: 5 } })),
		detail: await run(api.trace({ params: { traceId } })),
		spans: await run(api.traceSpans({ params: { traceId } })),
		child: await run(api.span({ params: { spanId: childId } })),
	})
	const { services, list, detail, spans, child } = await read(first)

	expect(services.data).toEqual(["shop"])
	expect(list.meta).toEqual({ limit: 5, lookback: "1h", returned: 1, truncated: false, nextCursor: null })
	expect(list.data[0]).toMatchObject({ traceId, serviceName: "shop", rootOperationName: "GET /cart", spanCount: 2, errorCount: 1, isRunning: false })

	expect(detail.data.spans.map((span) => [span.depth, span.spanId])).toEqual([[0, rootId], [1, childId]])
	expect(detail.data.spans[0]).toMatchObject({
		kind: "server",
		scopeName: "shop-tracer",
		status: "ok",
		parentSpanId: null,
		tags: { "service.name": "shop", "http.route": "/cart", retries: "2", tags: "a b" },
	})
	expect(spans.data.map((item) => item.parentOperationName)).toEqual([null, "GET /cart"])

	expect(child.data).toMatchObject({ traceId, rootOperationName: "GET /cart", parentOperationName: "GET /cart" })
	expect(child.data.span).toMatchObject({ kind: "client", status: "error", depth: 1 })
	expect(child.data.span.events.map((event) => event.name)).toEqual(["cache miss", "exception"])
	expect(child.data.span.events[0]!.attributes).toEqual({ key: "cart:1" })
	expect(child.data.span.events[1]!.attributes).toMatchObject({ "exception.message": "connection reset" })

	expect(await first.stop()).toBe(0)
	expect(await read(await startBotel(database))).toEqual({ services, list, detail, spans, child })
})

test("a child may arrive before its root, and a span sent twice is stored once", async () => {
	const { api, post } = await startBotel(temporaryDatabase())
	const child = oneSpan({ traceId: "t", spanId: "child", parentSpanId: "root" })
	for (let round = 0; round < 2; round++) {
		expect(await (await post(child)).json()).toEqual({ insertedSpans: 1 })
	}
	const orphan = await run(api.trace({ params: { traceId: "t" } }))
	expect(orphan.data.spans.map((span) => span.operationName)).toEqual(["[missing parent root]", "op"])
	expect(orphan.data.warnings).toEqual(["missing span root (1 child)"])

	await post(oneSpan({ traceId: "t", spanId: "root", name: "the root" }))
	const whole = await run(api.trace({ params: { traceId: "t" } }))
	expect(whole.data).toMatchObject({ rootOperationName: "the root", spanCount: 2, errorCount: 0, warnings: [] })
	expect((await run(api.traces({ query: {} }))).data).toMatchObject([{ rootOperationName: "the root", spanCount: 2 }])
})

test("requests that hold nothing useful change nothing", async () => {
	const { url, api, post } = await startBotel(temporaryDatabase())
	for (const empty of ["{}", '{"resourceSpans":[]}', oneSpan({ traceId: "", spanId: "a" }), oneSpan({ traceId: "a" })]) {
		const response = await post(empty)
		expect([response.status, await response.json()]).toEqual([200, { insertedSpans: 0 }])
	}

	const truncated = await post(oneSpan({ traceId: "t", spanId: "s" }).slice(0, -1))
	expect(truncated.status).toBe(500)
	expect(await truncated.json()).toEqual({ error: expect.stringContaining("invalid OTLP JSON at byte") })
	expect((await post("")).status).toBe(500)
	expect((await post(oneSpan({ traceId: "t", spanId: "s", name: "x".repeat(1024 * 1024) }))).status).toBe(413)

	expect((await run(api.services())).data).toEqual([])
	expect(await run(Effect.flip(api.trace({ params: { traceId: "t" } })))).toEqual({ error: "Trace not found" })
	expect(await run(Effect.flip(api.span({ params: { spanId: "s" } })))).toEqual({ error: "Span not found" })
	expect((await run(api.traceSpans({ params: { traceId: "t" } }))).data).toEqual([])
	expect((await fetch(`${url}/api/nope`)).status).toBe(404)
})

test("list parameters are as lenient as Motel's", async () => {
	const { url, post } = await startBotel(temporaryDatabase())
	for (const id of ["a", "b", "c"]) await post(oneSpan({ traceId: id, spanId: id }))
	const meta = async (query: string) => {
		const response = await fetch(`${url}/api/traces?${query}`)
		const body = await response.json() as { meta: { limit: number; lookback: string; returned: number; truncated: boolean } }
		return response.status === 200 ? [body.meta.limit, body.meta.lookback, body.meta.returned, body.meta.truncated] : response.status
	}
	expect(await meta("")).toEqual([20, "1h", 3, false])
	expect(await meta("limit=2&lookback=90m")).toEqual([2, "90m", 2, true])
	expect(await meta("limit=3&lookback=3H")).toEqual([3, "3h", 3, false])
	expect(await meta("limit=500&lookback=9d")).toEqual([100, "1d", 3, false])
	expect(await meta("limit=0&lookback=zz")).toEqual([20, "1h", 3, false])
	expect(await meta("limit=NaN&lookback=0m&foo=1")).toEqual([20, "1h", 3, false])
	expect(await meta("limit=5.9&service=")).toEqual([5, "1h", 3, false])
	expect(await meta("service=nope")).toEqual([20, "1h", 0, false])
	expect(await meta("limit=abc")).toBe(400)
	expect(await meta("limit=")).toBe(400)
})

test("a database that is not Botel's stops the server and stays as it was", async () => {
	const path = temporaryDatabase()
	mkdirSync(dirname(path))
	writeFileSync(path, "these are notes, not a database. ".repeat(40))
	expect(await runToExit(path)).toEqual({ code: 1, stderr: expect.stringContaining(`cannot open ${path}: file is not a database`) })

	const foreign = temporaryDatabase()
	mkdirSync(dirname(foreign))
	const db = new DatabaseSync(foreign)
	db.exec("CREATE TABLE notes(x); INSERT INTO notes VALUES (1)")
	db.close()
	const before = readFileSync(foreign)
	expect(await runToExit(foreign)).toEqual({ code: 1, stderr: expect.stringContaining(`cannot use ${foreign}: it is not a Botel database`) })
	expect(readFileSync(foreign).equals(before)).toBe(true)
})

import { get, type IncomingMessage } from "node:http"
import { DatabaseSync } from "node:sqlite"
import { buffer } from "node:stream/consumers"
import { gunzipSync } from "node:zlib"
import { context, SpanKind, trace } from "@opentelemetry/api"
import { OTLPLogExporter as JsonLogExporter } from "@opentelemetry/exporter-logs-otlp-http"
import { OTLPLogExporter as ProtobufLogExporter } from "@opentelemetry/exporter-logs-otlp-proto"
import { OTLPTraceExporter as JsonTraceExporter } from "@opentelemetry/exporter-trace-otlp-http"
import { OTLPTraceExporter as ProtobufTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { BatchLogRecordProcessor, LoggerProvider } from "@opentelemetry/sdk-logs"
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace"
import { Effect } from "effect"
import { expect, test } from "vitest"
import { spawnServer, startBotel, temporaryDatabase } from "./botel.ts"

const run = Effect.runPromise

type Botel = Awaited<ReturnType<typeof startBotel>>

const post = ({ url }: Botel, path: string, contentType: string, body: string | Uint8Array<ArrayBuffer>) =>
	fetch(`${url}${path}`, { method: "POST", headers: { "content-type": contentType }, body })

/** An OTLP request with logs that were written now. */
const logsJson = (...logs: ReadonlyArray<Record<string, unknown>>) =>
	JSON.stringify({
		resourceLogs: [{
			resource: { attributes: [{ key: "service.name", value: { stringValue: "raw" } }] },
			scopeLogs: [{ logRecords: logs.map((log) => ({ timeUnixNano: `${Date.now()}000000`, ...log })) }],
		}],
	})

/** A protobuf field that holds bytes, text or a message. */
const field = (number: number, ...content: ReadonlyArray<string | Uint8Array>) => {
	const payload = Buffer.concat(content.map((part) => Buffer.from(part as string)))
	const length = payload.length < 128 ? [payload.length] : [(payload.length & 127) | 128, payload.length >> 7]
	return Buffer.concat([Uint8Array.of((number << 3) | 2, ...length), payload])
}

/** The same request as `logsJson` with one log, in protobuf. */
const logProtobuf = (service: string, ...fields: ReadonlyArray<Uint8Array>) => {
	const time = Buffer.alloc(9, (1 << 3) | 1)
	time.writeBigUInt64LE(BigInt(Date.now()) * 1_000_000n, 1)
	const resource = field(1, field(1, field(1, "service.name"), field(2, field(1, service))))
	return field(1, resource, field(2, field(2, time, ...fields)))
}

test("the OpenTelemetry exporters give the same answers in JSON and protobuf, and a log is found under its span", async () => {
	const json = await startBotel(temporaryDatabase())
	const protobuf = await startBotel(temporaryDatabase())
	const resource = resourceFromAttributes({ "service.name": "shop", replicas: 3 })
	const tracing = new TracerProvider({
		resource,
		spanProcessors: [
			new BatchSpanProcessor({ exporter: new JsonTraceExporter({ url: `${json.url}/v1/traces` }) }),
			new BatchSpanProcessor({ exporter: new ProtobufTraceExporter({ url: `${protobuf.url}/v1/traces` }) }),
		],
	})
	const logging = new LoggerProvider({
		resource,
		processors: [
			new BatchLogRecordProcessor({ exporter: new JsonLogExporter({ url: `${json.url}/v1/logs` }) }),
			new BatchLogRecordProcessor({ exporter: new ProtobufLogExporter({ url: `${protobuf.url}/v1/logs` }) }),
		],
	})
	const attributes = {
		nested: { list: [1, "two", { deep: null }], empty: {} },
		mixed: ["a", 1, true, 1.5, [2, 3]],
		bytes: Uint8Array.of(1, 2, 255),
		negative: -42,
		large: Number.MAX_SAFE_INTEGER,
		tiny: -0.25,
	}
	const tracer = tracing.getTracer("")
	const root = tracer.startSpan("GET /cart", { kind: SpanKind.SERVER, attributes })
	const inRoot = trace.setSpan(context.active(), root)
	const child = tracer.startSpan("", {}, inRoot)
	child.addEvent("cache miss", { key: "cart:1" })
	const logger = logging.getLogger("cart")
	logger.emit({ severityText: "WARN", body: "retrying", attributes, context: inRoot })
	logger.emit({ body: { user: { id: -7 }, tags: ["x", 2] }, context: trace.setSpan(context.active(), child) })
	logger.emit({ severityText: "", body: "outside" })
	child.end()
	root.end()
	await Promise.all([tracing.shutdown(), logging.shutdown()])

	const { traceId, spanId } = root.spanContext()
	const read = async ({ api }: Botel) => ({
		services: await run(api.services()),
		traces: await run(api.traces({ query: {} })),
		trace: await run(api.trace({ params: { traceId } })),
		logs: await run(api.logs({ query: { service: "shop" } })),
		traceLogs: await run(api.traceLogs({ params: { traceId }, query: {} })),
		spanLogs: await run(api.spanLogs({ params: { spanId }, query: {} })),
	})
	const answers = await read(protobuf)
	expect(answers).toEqual(await read(json))

	const text = {
		nested: '{"list":[1,"two",{"deep":null}],"empty":{}}',
		mixed: "a 1 true 1.5 2 3",
		bytes: "AQL/",
		negative: "-42",
		large: "9007199254740991",
		tiny: "-0.25",
	}
	expect(answers.trace.data.spans.map((span) => [span.operationName, span.scopeName])).toEqual([["GET /cart", null], ["unknown", null]])
	expect(answers.trace.data.spans[0]!.tags).toMatchObject({ ...text, "service.name": "shop", replicas: "3" })
	expect(answers.trace.data.spans[1]!.events[0]!.attributes).toEqual({ key: "cart:1" })
	expect(answers.logs.data.map((log) => [log.severityText, log.body, log.traceId])).toEqual([
		["INFO", "outside", null],
		["INFO", '{"user":{"id":-7},"tags":["x",2]}', traceId],
		["WARN", "retrying", traceId],
	])
	expect(answers.traceLogs.data).toEqual(answers.logs.data.slice(1))
	expect(answers.spanLogs.data).toEqual(answers.logs.data.slice(2))
	expect(answers.spanLogs.data[0]).toMatchObject({ serviceName: "shop", scopeName: "cart", spanId, attributes: { ...text, replicas: "3" } })
	expect(answers.logs.meta).toEqual({ limit: 100, lookback: "1h", returned: 3, truncated: false, nextCursor: expect.any(String) })
})

test("large remote log pages use gzip and decode to the same bytes as on loopback", async () => {
	const botel = await startBotel(temporaryDatabase(), { BOTEL_TRUSTED_HOSTS: "botel.test" })
	const traceId = "ab".repeat(16)
	const spanId = "cd".repeat(8)
	const logs = logsJson({ traceId, spanId, body: { stringValue: "failure\n".repeat(10_000) } })
	expect((await post(botel, "/v1/logs", "application/json", logs)).status).toBe(200)

	const local = await fetch(`${botel.url}/api/logs`, { headers: { "accept-encoding": "gzip" } })
	expect(local.headers.get("content-encoding")).toBeNull()
	const plain = Buffer.from(await local.arrayBuffer())
	for (const path of ["/api/logs", "/api/logs/search", `/api/traces/${traceId}/logs`, `/api/spans/${spanId}/logs`]) {
		const headers = { host: "botel.test", "accept-encoding": "gzip, deflate" }
		const remote = await new Promise<IncomingMessage>((resolve, reject) => {
			get(botel.url + path, { headers }, resolve).on("error", reject)
		})
		expect(remote.headers["content-encoding"]).toBe("gzip")
		expect(remote.headers.vary).toBe("Accept-Encoding")
		expect(gunzipSync(await buffer(remote)).equals(plain)).toBe(true)
	}
})

test("only the same complete log page can be acknowledged without its body", async () => {
	const botel = await startBotel(temporaryDatabase())
	const path = `${botel.url}/api/logs?limit=1`
	const read = (page: string, extra: Record<string, string> = {}) => fetch(path, { headers: { "x-botel-log-page": page, ...extra } })
	await post(botel, "/v1/logs", "application/json", logsJson({ body: { stringValue: "newest" } }))
	const first = await read("new")
	const page = first.headers.get("x-botel-log-page")!
	expect(page).toMatch(/^[a-f0-9]{64}$/)
	expect(first.headers.get("cache-control")).toContain("no-store")
	const unchanged = await read(page)
	expect(unchanged.status).toBe(204)
	expect(unchanged.headers.get("x-botel-log-page")).toBe(page)
	expect(unchanged.headers.get("cache-control")).toContain("no-store")
	expect(await unchanged.text()).toBe("")
	expect((await read(page, { "sec-fetch-site": "cross-site" })).status).toBe(403)
	expect((await read(page, { cookie: "session=other" })).status).toBe(200)
	expect((await fetch(path + "&service=raw", { headers: { "x-botel-log-page": page } })).status).toBe(200)

	// A late arrival changes only the answer to whether there are older logs.
	await post(botel, "/v1/logs", "application/json", logsJson({ timeUnixNano: `${Date.now() - 1000}000000`, body: { stringValue: "older" } }))
	const changed = await read(page)
	expect(changed.status).toBe(200)
	expect(changed.headers.get("x-botel-log-page")).not.toBe(page)
	const original = await first.json()
	expect(original.meta.truncated).toBe(false)
	expect(await changed.json()).toMatchObject({ data: original.data, meta: { truncated: true } })
})

test("accepts OTLP protobuf log payloads", async () => {
	const database = temporaryDatabase()
	const botel = await startBotel(database)
	const response = await post(botel, "/v1/logs", "application/x-protobuf", logProtobuf("protobuf-fixture", field(3, "INFO"), field(5, field(1, "protobuf log"))))
	expect(response.status).toBe(200)
	// An empty message, because exporters may decode the answer.
	expect(response.headers.get("content-type")).toBe("application/x-protobuf")
	expect((await response.arrayBuffer()).byteLength).toBe(0)

	const probe = new DatabaseSync(database, { readOnly: true })
	expect({ ...probe.prepare("SELECT service_name, body FROM logs").get() }).toEqual({ service_name: "protobuf-fixture", body: "protobuf log" })
	probe.close()
	expect((await run(botel.api.services())).data).toEqual(["protobuf-fixture"])
})

test("IDs are the same in every form an exporter may send", async () => {
	const botel = await startBotel(temporaryDatabase())
	const traceId = "0123456789abcdef0123456789abcdef"
	const spanId = "fedcba9876543210"
	const [traceBytes, spanBytes] = [Buffer.from(traceId, "hex"), Buffer.from(spanId, "hex")]
	const forms = [
		{ traceId, spanId },
		{ traceId: traceId.toUpperCase(), spanId: spanId.toUpperCase() },
		{ traceId: traceBytes.toString("base64"), spanId: spanBytes.toString("base64") },
	]
	expect(await (await post(botel, "/v1/logs", "application/json", logsJson(...forms))).json()).toEqual({ insertedLogs: 3 })
	expect((await post(botel, "/v1/logs", "Application/Protobuf; v=1", logProtobuf("raw", field(9, traceBytes), field(10, spanBytes)))).status).toBe(200)
	const logs = (await run(botel.api.spanLogs({ params: { spanId }, query: {} }))).data
	expect(logs.map((log) => log.traceId)).toEqual([traceId, traceId, traceId, traceId])
})

test("a body that cannot be decoded or is too large changes nothing", async () => {
	const botel = await startBotel(temporaryDatabase())
	const good = logProtobuf("lost", field(5, field(1, "text")))
	for (const path of ["/v1/logs", "/v1/traces"]) {
		const truncated = await post(botel, path, "application/x-protobuf", good.subarray(0, -1))
		expect([truncated.status, await truncated.json()]).toEqual([400, { error: expect.stringContaining("invalid OTLP protobuf at byte") }])
		expect((await post(botel, path, "application/x-protobuf", Buffer.concat([good, Uint8Array.of(0x08, 0x01)]))).status).toBe(400)
		expect((await post(botel, path, "application/json", good)).status).toBe(400)
		expect((await post(botel, path, "application/json", " ".repeat(32 * 1024 * 1024 + 1))).status).toBe(413)
	}
	// Tiny messages take far more memory than their bytes, so their number has a limit too.
	const emptyLogs = field(1, field(2, Buffer.alloc(16_000, Uint8Array.of(0x12, 0))))
	expect((await post(botel, "/v1/logs", "application/x-protobuf", Buffer.concat(Array(130).fill(emptyLogs)))).status).toBe(413)
	expect((await post(botel, "/v1/logs", "application/json", `{"resourceLogs":[${"{},".repeat(1_000_000)}{}]}`)).status).toBe(413)
	const deep = `${'{"arrayValue":{"values":['.repeat(1000)}${"]}}".repeat(1000)}`
	expect((await post(botel, "/v1/logs", "application/json", `{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"body":${deep}}]}]}]}`)).status).toBe(400)
	expect((await run(botel.api.logs({ query: {} }))).data).toEqual([])
	expect((await run(botel.api.services())).data).toEqual([])

	// Only the OTLP routes take more than 1 MiB.
	const long = "x".repeat(31 * 1024 * 1024)
	expect((await post(botel, "/v1/logs", "application/json", logsJson({ body: { stringValue: long } }))).status).toBe(200)
	expect((await run(botel.api.logs({ query: {} }))).data[0]!.body).toHaveLength(long.length)
	expect((await post(botel, "/api/nope", "text/plain", "x".repeat(1024 * 1024 + 1))).status).toBe(413)
}, 30_000)

test("a request that would store far more than it holds is refused, and a full batch of a Collector is not", async () => {
	const botel = await startBotel(temporaryDatabase())
	const now = `${Date.now()}000000`
	const records = (count: number) => Array.from({ length: count }, (_, i) => ({ traceId: "ab".repeat(16), spanId: `${i + 1}`.padStart(16, "0"), timeUnixNano: now, startTimeUnixNano: now, endTimeUnixNano: now }))
	const attributes = (count: number, length: number) => Array.from({ length: count }, (_, i) => ({ key: `attribute.${i}`, value: { stringValue: "x".repeat(length) } }))
	const traces = (count: number, resource: { attributes: unknown }) => JSON.stringify({ resourceSpans: [{ resource, scopeSpans: [{ spans: records(count) }] }] })
	const logs = (count: number, resource: { attributes: unknown }) => JSON.stringify({ resourceLogs: [{ resource, scopeLogs: [{ logRecords: records(count) }] }] })
	const refuse = async (path: string, body: string) => {
		const refused = await post(botel, path, "application/json", body)
		expect([refused.status, await refused.json()]).toEqual([413, { error: expect.stringContaining("would store over 320 MB") }])
	}
	for (const resource of [{ attributes: attributes(1, 1_000_000) }, { attributes: attributes(1000, 1) }]) {
		for (const [path, body] of [["/v1/traces", traces(4000, resource)], ["/v1/logs", logs(4000, resource)]] as const) {
			await refuse(path, body)
		}
	}
	// The name of the scope is stored for every record, both IDs for every attribute, and each row takes space of its own.
	const scope = { name: "x".repeat(200_000) }
	await refuse("/v1/traces", JSON.stringify({ resourceSpans: [{ scopeSpans: [{ scope, spans: records(4000) }] }] }))
	await refuse("/v1/logs", JSON.stringify({ resourceLogs: [{ scopeLogs: [{ scope, logRecords: records(4000) }] }] }))
	const longIds = records(1000).map((record) => ({ ...record, traceId: "x".repeat(10_000) }))
	await refuse("/v1/traces", JSON.stringify({ resourceSpans: [{ resource: { attributes: attributes(100, 1) }, scopeSpans: [{ spans: longIds }] }] }))
	await refuse("/v1/traces", JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: Array.from({ length: 250_000 }, (_, i) => ({ traceId: "t", spanId: `${i}` })) }] }] }))
	expect(botel.output.stderr).toContain("botel: refused telemetry: the request would store over 320 MB")
	expect((await run(botel.api.services())).data).toEqual([])
	const spans = records(8192).map((record) => ({ ...record, attributes: attributes(24, 15) }))
	const batch = JSON.stringify({ resourceSpans: [{ resource: { attributes: attributes(30, 50) }, scopeSpans: [{ spans }] }] })
	const stored = await post(botel, "/v1/traces", "application/json", batch)
	expect(await stored.json()).toEqual({ insertedSpans: 8192 })
}, 30_000)

test("a server whose output nobody reads any more refuses, answers and stops as usual", async () => {
	const { child, output, exited } = spawnServer(temporaryDatabase())
	await expect.poll(() => output.stderr, { timeout: 5_000 }).toContain("listening on")
	const url = `http://${output.stderr.match(/127\.0\.0\.1:\d+/)![0]}`
	child.stdout.destroy()
	child.stderr.destroy()
	const scope = { name: "x".repeat(200_000) }
	const body = JSON.stringify({ resourceLogs: [{ scopeLogs: [{ scope, logRecords: Array(4000).fill({}) }] }] })
	for (let i = 0; i < 3; i++) expect((await fetch(`${url}/v1/logs`, { method: "POST", headers: { "content-type": "application/json" }, body })).status).toBe(413)
	expect((await fetch(`${url}/api/services`)).status).toBe(200)
	child.kill("SIGTERM")
	expect(await exited).toBe(0)
})

test("log lists have Motel's bounds", async () => {
	const botel = await startBotel(temporaryDatabase())
	const old = { timeUnixNano: `${Date.now() - 2 * 3_600_000}000000`, body: { stringValue: "old" }, traceId: "t" }
	await post(botel, "/v1/logs", "application/json", logsJson(...Array.from({ length: 101 }, () => ({ traceId: "t" })), old))
	const meta = async (path: string) => {
		const response = await fetch(`${botel.url}${path}`)
		const body = await response.json() as { meta: { limit: number; lookback: string; returned: number; truncated: boolean } }
		return response.status === 200 ? [body.meta.limit, body.meta.lookback, body.meta.returned, body.meta.truncated] : response.status
	}
	expect(await meta("/api/logs")).toEqual([100, "1h", 100, true])
	expect(await meta("/api/logs?limit=900&lookback=3h&service=raw")).toEqual([500, "3h", 102, false])
	expect(await meta("/api/logs?service=nope")).toEqual([100, "1h", 0, false])
	expect(await meta("/api/traces/t/logs?limit=101")).toEqual([101, "1h", 101, false])
	// Those of one trace or span may be of any age.
	expect(await meta("/api/traces/t/logs?limit=500&lookback=9d")).toEqual([500, "9d", 102, false])
	expect(await meta("/api/logs?limit=500&lookback=9d&traceId=t")).toEqual([500, "1d", 102, false])
	expect(await meta("/api/spans/none/logs")).toEqual([100, "1h", 0, false])
	expect(await meta("/api/traces/t/logs?limit=abc")).toBe(400)
})

test("logs are filtered, counted and paged by what the request asks for, which is only ever data", async () => {
	const botel = await startBotel(temporaryDatabase())
	const key = `it's "odd" ?1 %`
	const attributes = (values: Record<string, string>) => Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }))
	await post(botel, "/v1/logs", "application/json", logsJson(
		{ severityText: "Error", body: { stringValue: "payment failed:\ncard declined" }, traceId: "t", spanId: "s", attributes: attributes({ [key]: "x' OR 1=1 --", tenant: "Acme" }) },
		{ severityText: "error", body: { stringValue: "payment retried" }, traceId: "t", attributes: attributes({ tenant: "other" }) },
		{ body: { stringValue: "100% München" } },
	))
	const bodies = async (path: string, params: Record<string, string>) => {
		const response = await fetch(`${botel.url}/api/${path}?${new URLSearchParams(params)}`)
		expect(response.status).toBe(200)
		return ((await response.json()) as { data: ReadonlyArray<{ body: string }> }).data.map((log) => log.body.split(/[ :]/, 2).join(" "))
	}
	const cases: ReadonlyArray<readonly [Record<string, string>, ReadonlyArray<string>]> = [
		[{ severity: "ERROR" }, ["payment retried", "payment failed"]],
		[{ severity: "' OR 1=1 --" }, []],
		[{ body: "declined PAY" }, ["payment failed"]],
		[{ body: 'pay" OR body : "x' }, []],
		[{ body: "ü" }, ["100% München"]],
		[{ body: "MÜNCHEN" }, ["100% München"]],
		[{ traceId: "t", spanId: "s" }, ["payment failed"]],
		[{ [`attr.${key}`]: "x' OR 1=1 --" }, ["payment failed"]],
		[{ "attr.' OR 1=1 --": "x" }, []],
		[{ "attrContains.tenant": "CM", severity: "error" }, ["payment failed"]],
		[{ "attrContains.tenant": "%" }, []],
	]
	for (const [params, expected] of cases) {
		expect([params, await bodies("logs", params)]).toEqual([params, expected])
		expect([params, await bodies("logs/search", params)]).toEqual([params, expected])
	}
	expect(await bodies("traces/t/logs", { "attr.tenant": "other" })).toEqual(["payment retried"])
	expect(await bodies("spans/s/logs", { "attr.tenant": "other" })).toEqual([])

	const first = await run(botel.api.searchLogs({ query: { body: "payment", limit: 1 } }))
	const second = await run(botel.api.searchLogs({ query: { body: "payment", limit: 1, cursor: first.meta.nextCursor! } }))
	expect([first, second].map((page) => [page.data[0]!.severityText, page.meta.truncated])).toEqual([["error", true], ["Error", false]])

	const stats = await run(botel.api.logStats({ query: { groupBy: "severity", agg: "count" } }))
	expect(stats.data).toEqual([{ group: "ERROR", value: 2, count: 2 }, { group: "INFO", value: 1, count: 1 }])
	expect((await run(botel.api.logStats({ query: { groupBy: "attr.tenant", agg: "count", body: "retried" } }))).data).toEqual([{ group: "other", value: 1, count: 1 }])
	expect((await run(botel.api.facets({ query: { type: "logs", field: "severity", service: "raw" } }))).data).toEqual([{ value: "ERROR", count: 2 }, { value: "INFO", count: 1 }])
})

test("facets look back as far as configured, or further if asked", async () => {
	const botel = await startBotel(temporaryDatabase(), { BOTEL_OTEL_TRACE_LOOKBACK_MINUTES: "120" })
	const hoursAgo = (hours: number) => ({ timeUnixNano: `${Date.now() - hours * 3_600_000}000000` })
	await post(botel, "/v1/logs", "application/json", logsJson({}, hoursAgo(1.5), hoursAgo(3), hoursAgo(50)))
	const count = async (lookback?: string) =>
		(await run(botel.api.facets({ query: { type: "logs", field: "service", ...(lookback === undefined ? {} : { lookback }) } }))).data[0]!.count
	expect([await count(), await count("1h"), await count("4h"), await count("7d")]).toEqual([2, 1, 3, 4])
})

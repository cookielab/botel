import { DatabaseSync } from "node:sqlite"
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
import { startBotel, temporaryDatabase } from "./botel.ts"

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
	expect(await meta("/api/spans/none/logs")).toEqual([100, "1h", 0, false])
	expect(await meta("/api/traces/t/logs?limit=abc")).toBe(400)
})

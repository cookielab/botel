import assert from "node:assert/strict"
import { SpanKind, SpanStatusCode, TraceFlags, type HrTime } from "@opentelemetry/api"
import { ProtobufLogsSerializer, ProtobufMetricsSerializer, ProtobufTraceSerializer } from "@opentelemetry/otlp-transformer"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { batchSize, type records } from "../../bench/workload.mts"

const resource = resourceFromAttributes({ "service.name": "bench-api", "host.name": "bench-host" })
const instrumentationScope = { name: "bench" }
const hr = (ms: number): HrTime => [Math.floor(ms / 1000), ms % 1000 * 1_000_000]

export function encode(signal: "logs" | "traces", data: ReturnType<typeof records>) {
	return data.map(batch => {
		const items = batch.map(item => ({
			resource, instrumentationScope, attributes: item.attributes, droppedAttributesCount: 0,
			spanContext: { traceId: item.traceId, spanId: item.spanId, traceFlags: TraceFlags.SAMPLED },
		}))
		const bytes = signal === "logs"
			? ProtobufLogsSerializer.serializeRequest(batch.map((item, i) => ({
				...items[i], hrTime: hr(item.time), hrTimeObserved: hr(item.time),
				body: item.body, severityText: item.severityText,
			})))
			: ProtobufTraceSerializer.serializeRequest(batch.map((item, i) => ({
				...items[i], name: item.name, kind: item.parentSpanId ? SpanKind.INTERNAL : SpanKind.SERVER,
				spanContext: () => items[i].spanContext,
				...(item.parentSpanId && { parentSpanContext: { ...items[i].spanContext, spanId: item.parentSpanId } }),
				startTime: hr(item.time), endTime: hr(item.time + item.duration), duration: hr(item.duration),
				status: { code: SpanStatusCode.UNSET }, ended: true,
				links: [], events: [], droppedEventsCount: 0, droppedLinksCount: 0,
			})))
		assert(bytes)
		return Buffer.from(bytes)
	})
}

export async function writeOtlp(url: string, signal: "logs" | "traces" | "metrics", payload: Buffer<ArrayBuffer>, headers: Record<string, string>) {
	const timeout = AbortSignal.timeout(15_000)
	const before = performance.now()
	const response = await fetch(url + "/v1/" + signal, {
		method: "POST",
		headers: { ...headers, "content-type": "application/x-protobuf" },
		body: payload,
		signal: timeout,
	})
	const body = await response.bytes()
	const ms = performance.now() - before
	assert(response.ok, `${url} returned ${response.status}: ${Buffer.from(body).toString()}`)
	if (response.headers.get("content-type")?.includes("json")) {
		// Motel returns its insert count as JSON even for protobuf requests.
		const result: { insertedLogs?: number; insertedSpans?: number } = JSON.parse(Buffer.from(body).toString())
		assert.equal(signal === "logs" ? result.insertedLogs : result.insertedSpans, batchSize)
	} else if (signal === "logs") {
		const { partialSuccess } = ProtobufLogsSerializer.deserializeResponse(body)
		assert.equal(partialSuccess?.rejectedLogRecords ?? 0, 0, partialSuccess?.errorMessage)
	} else if (signal === "traces") {
		const { partialSuccess } = ProtobufTraceSerializer.deserializeResponse(body)
		assert.equal(partialSuccess?.rejectedSpans ?? 0, 0, partialSuccess?.errorMessage)
	} else {
		const { partialSuccess } = ProtobufMetricsSerializer.deserializeResponse(body)
		assert.equal(partialSuccess?.rejectedDataPoints ?? 0, 0, partialSuccess?.errorMessage)
	}
	return ms
}

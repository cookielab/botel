// VictoriaMetrics accepts OTLP protobuf. Encode the same requests once for all four servers.
import assert from "node:assert/strict"
import { ValueType } from "@opentelemetry/api"
import { ProtobufMetricsSerializer } from "@opentelemetry/otlp-transformer"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { AggregationTemporality, DataPointType } from "@opentelemetry/sdk-metrics"
import { batchSize, batches, total, warmup } from "../../bench/workload.mts"

export const series = 128
export const gauge = "bench_gauge"
const step = 10
export const lastSample = Math.floor(Date.now() / (step * 1000)) * step - 120
const start = lastSample - (total / series - 1) * step
const timestamp = (i: number) => start + Math.floor(i / series) * step
export const samples = (slot: number) => Array.from({ length: total / series }, (_, n) => {
	const i = n * series + slot
	return `${timestamp(i)}=${i + 1}`
})

const resource = resourceFromAttributes({ "service.name": "bench-api", "host.name": "bench-host" })
const payloads = Array.from({ length: warmup + batches }, (_, batch) => {
	const bytes = ProtobufMetricsSerializer.serializeRequest({
		resource,
		scopeMetrics: [{
			scope: { name: "bench" },
			metrics: [{
				descriptor: { name: gauge, description: "", unit: "", valueType: ValueType.DOUBLE },
				dataPointType: DataPointType.GAUGE,
				aggregationTemporality: AggregationTemporality.CUMULATIVE,
				dataPoints: Array.from({ length: batchSize }, (_, offset) => {
					const i = batch * batchSize + offset
					return {
						attributes: { slot: String(i % series) },
						startTime: [start, 0],
						endTime: [timestamp(i), 0],
						value: i + 1,
					}
				}),
			}],
		}],
	})
	assert(bytes)
	return Buffer.from(bytes)
})

export async function writeMetrics(url: string, headers: Record<string, string>, batch: number) {
	const signal = AbortSignal.timeout(15_000)
	const before = performance.now()
	const response = await fetch(url + "/v1/metrics", {
		method: "POST",
		headers: { ...headers, "content-type": "application/x-protobuf" },
		body: payloads[batch],
		signal,
	})
	const body = await response.bytes()
	const ms = performance.now() - before
	assert(response.ok, `${url} returned ${response.status}: ${Buffer.from(body).toString()}`)
	const { partialSuccess } = ProtobufMetricsSerializer.deserializeResponse(body)
	assert.equal(partialSuccess?.rejectedDataPoints ?? 0, 0, partialSuccess?.errorMessage)
	return ms
}

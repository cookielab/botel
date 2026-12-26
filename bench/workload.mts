import assert from "node:assert/strict"
import { setTimeout as sleep } from "node:timers/promises"

export const batchSize = 512
export const warmup = 4
export const batches = 16
export const total = (warmup + batches) * batchSize
export const traceSize = 32
export function median(values: number[]) {
	const sorted = values.toSorted((a, b) => a - b)
	const mid = Math.floor(sorted.length / 2)
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export const traceId = (trace: number) => (trace + 1).toString(16).padStart(32, "0")
export const spanId = (i: number) => (i + 1).toString(16).padStart(16, "0")
export const targetLogs = Array.from({ length: Math.ceil(total / 9) }, (_, i) => `log ${i * 9} search target`)
export const targetSpans = Array.from({ length: total / traceSize }, (_, i) => spanId(i * traceSize + 7))

// Keep JSON and protobuf workloads aligned, with a distinct timestamp per record.
export function records() {
	const start = Date.now() - total - 10_000
	return Array.from({ length: warmup + batches }, (_, batch) =>
		Array.from({ length: batchSize }, (_, index) => {
			const i = batch * batchSize + index
			const trace = Math.floor(i / traceSize)
			const offset = i % traceSize
			return {
				traceId: traceId(trace),
				spanId: spanId(i),
				attributes: { tenant: `tenant-${trace % 10}`, workflow: `workflow-${trace % 4}` },
				time: start + i,
				body: i % 9 === 0 ? `log ${i} search target` : `log ${i} regular payload`,
				severityText: i % 11 === 0 ? "ERROR" : "INFO",
				name: offset === 0 ? "request.root" : offset === 7 ? "search.target" : `worker.step.${offset % 5}`,
				parentSpanId: offset === 0 ? undefined : spanId(i - offset),
				duration: offset === 0 ? traceSize : 1,
			}
		}),
	)
}

export async function requestText(url: string, options?: RequestInit) {
	const signal = AbortSignal.timeout(15_000)
	const before = performance.now()
	const response = await fetch(url, { ...options, signal })
	const body = await response.text()
	const ms = performance.now() - before
	assert.equal(response.status, 200, `${url} returned ${response.status}: ${body}`)
	return { ms, body }
}

export async function request<T>(url: string, options?: RequestInit) {
	const { ms, body } = await requestText(url, options)
	return { ms, result: JSON.parse(body) as T }
}

export async function writeBatches(send: (index: number) => Promise<number>) {
	const times = []
	for (let i = 0; i < warmup + batches; i++) {
		const ms = await send(i)
		if (i >= warmup) times.push(ms)
	}
	const elapsed = times.reduce((a, b) => a + b, 0)
	return { rate: batches * batchSize * 1000 / elapsed, times }
}

// Starts a request every `interval` ms. Time spent waiting for the previous request counts as latency.
export async function paced(count: number, interval: number, send: (index: number) => Promise<number>) {
	const start = performance.now()
	const times = []
	for (let i = 0; i < count; i++) {
		const wait = start + i * interval - performance.now()
		if (wait > 0) await sleep(wait)
		times.push(Math.max(0, -wait) + await send(i))
	}
	return times
}

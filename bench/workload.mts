import assert from "node:assert/strict"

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

const attribute = (key: string, stringValue: string) => ({ key, value: { stringValue } })
const resource = { attributes: [attribute("service.name", "bench-api"), attribute("host.name", "bench-host")] }
const scope = { name: "bench" }
export const traceId = (trace: number) => (trace + 1).toString(16).padStart(32, "0")
export const spanId = (i: number) => (i + 1).toString(16).padStart(16, "0")
export const targetLogs = Array.from({ length: Math.ceil(total / 9) }, (_, i) => `log ${i * 9} search target`)
export const targetSpans = Array.from({ length: total / traceSize }, (_, i) => spanId(i * traceSize + 7))

// One log per span. Give every record a distinct timestamp so pages have a known order.
export function payloads() {
	// Keep spans inside Tempo's recent-data window across long runs.
	const start = Date.now() - total - 10_000
	return Array.from({ length: warmup + batches }, (_, batch) => {
		const logRecords = []
		const spans = []
		for (let i = batch * batchSize; i < (batch + 1) * batchSize; i++) {
			const trace = Math.floor(i / traceSize)
			const offset = i % traceSize
			const fields = {
				traceId: traceId(trace),
				spanId: spanId(i),
				attributes: [attribute("tenant", `tenant-${trace % 10}`), attribute("workflow", `workflow-${trace % 4}`)],
			}
			const body = i % 9 === 0 ? `log ${i} search target` : `log ${i} regular payload`
			logRecords.push({
				...fields,
				timeUnixNano: `${start + i}000000`,
				body: { stringValue: body },
				severityText: i % 11 === 0 ? "ERROR" : "INFO",
			})
			spans.push({
				...fields,
				name: offset === 0 ? "request.root" : offset === 7 ? "search.target" : `worker.step.${offset % 5}`,
				kind: offset === 0 ? 2 : 1,
				parentSpanId: offset === 0 ? undefined : spanId(i - offset),
				startTimeUnixNano: `${start + i}000000`,
				endTimeUnixNano: `${start + i + (offset === 0 ? traceSize : 1)}000000`,
			})
		}
		return {
			logs: JSON.stringify({ resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords }] }] }),
			traces: JSON.stringify({ resourceSpans: [{ resource, scopeSpans: [{ scope, spans }] }] }),
		}
	})
}

export async function request<T>(url: string, options?: RequestInit) {
	const signal = AbortSignal.timeout(15_000)
	const before = performance.now()
	const response = await fetch(url, { ...options, signal })
	const body = await response.text()
	const ms = performance.now() - before
	assert.equal(response.status, 200, `${url} returned ${response.status}: ${body}`)
	return { ms, result: JSON.parse(body) as T }
}

type Acknowledgement = {
	insertedLogs?: number
	insertedSpans?: number
	partialSuccess?: { rejectedLogRecords?: string; rejectedSpans?: string; errorMessage?: string }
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

export async function ingest(url: string, signal: "logs" | "traces", data: ReturnType<typeof payloads>, standard = false, headers: Record<string, string> = {}) {
	return writeBatches(async index => {
		const { ms, result } = await request<Acknowledgement>(`${url}/v1/${signal}`, {
			method: "POST",
			headers: { ...headers, "content-type": "application/json" },
			body: data[index][signal],
		})
		if (standard) {
			const partial = result.partialSuccess
			assert.equal(Number(partial?.rejectedLogRecords ?? 0), 0, partial?.errorMessage)
			assert.equal(Number(partial?.rejectedSpans ?? 0), 0, partial?.errorMessage)
		} else {
			assert.equal(signal === "logs" ? result.insertedLogs : result.insertedSpans, batchSize)
		}
		return ms
	})
}

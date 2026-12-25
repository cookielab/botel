import assert from "node:assert/strict"

const batchSize = 512
const warmup = 4
const batches = 16
export const total = (warmup + batches) * batchSize
export const traceSize = 32
export const median = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]

const attribute = (key: string, stringValue: string) => ({ key, value: { stringValue } })
const resource = { attributes: [attribute("service.name", "bench-api"), attribute("host.name", "bench-host")] }
const scope = { name: "bench" }
const start = Date.now() - total
export const traceId = (trace: number) => (trace + 1).toString(16).padStart(32, "0")
export const spanId = (i: number) => (i + 1).toString(16).padStart(16, "0")
export const targetLogs: string[] = []
export const targetSpans: string[] = []

// One log per span. Give every record a distinct timestamp so pages have a known order.
const payloads = Array.from({ length: warmup + batches }, (_, batch) => {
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
		if (i % 9 === 0) targetLogs.push(body)
		logRecords.push({
			...fields,
			timeUnixNano: `${start + i}000000`,
			body: { stringValue: body },
			severityText: i % 11 === 0 ? "ERROR" : "INFO",
		})
		if (offset === 7) targetSpans.push(fields.spanId)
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

export async function ingest(url: string, signal: "logs" | "traces", standard = false, headers: Record<string, string> = {}) {
	let elapsed = 0
	for (const [index, batch] of payloads.entries()) {
		const { ms, result } = await request<Acknowledgement>(`${url}/v1/${signal}`, {
			method: "POST",
			headers: { ...headers, "content-type": "application/json" },
			body: batch[signal],
		})
		if (standard) {
			const partial = result.partialSuccess
			assert.equal(Number(partial?.rejectedLogRecords ?? 0), 0, partial?.errorMessage)
			assert.equal(Number(partial?.rejectedSpans ?? 0), 0, partial?.errorMessage)
		} else {
			assert.equal(signal === "logs" ? result.insertedLogs : result.insertedSpans, batchSize)
		}
		if (index >= warmup) elapsed += ms
	}
	return batches * batchSize * 1000 / elapsed
}

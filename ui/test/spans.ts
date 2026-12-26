import type { TraceSpanItem } from "../src/domain.ts"

export const START = Date.parse("2026-12-23T10:00:00.000Z")

/** A span of 100 ms that starts `at` milliseconds after the trace. */
export const span = (spanId: string, depth: number, at: number, fields: Partial<TraceSpanItem> = {}): TraceSpanItem => ({
	spanId,
	parentSpanId: null,
	serviceName: "shop",
	scopeName: null,
	kind: null,
	operationName: spanId,
	startTime: new Date(START + at),
	isRunning: false,
	durationMs: 100,
	status: "ok",
	depth,
	tags: {},
	warnings: [],
	events: [],
	...fields,
})

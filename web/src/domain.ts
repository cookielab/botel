import { Schema } from "effect"

const StringRecord = Schema.Record(Schema.String, Schema.String)

const DateFromString = Schema.DateFromString

export const TraceSpanStatus = Schema.Literals(["ok", "error"])
export type TraceSpanStatus = typeof TraceSpanStatus.Type

export const TraceSpanEvent = Schema.Struct({
	name: Schema.String.pipe(Schema.annotateKey({ description: "Event name" })),
	timestamp: DateFromString.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp" })),
	attributes: StringRecord.pipe(Schema.annotateKey({ description: "Key-value attributes attached to the event" })),
}).annotate({ identifier: "TraceSpanEvent" })

export type TraceSpanEvent = typeof TraceSpanEvent.Type

export const TraceSpanItem = Schema.Struct({
	spanId: Schema.String,
	parentSpanId: Schema.NullOr(Schema.String),
	serviceName: Schema.String,
	scopeName: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "Instrumentation scope (e.g. module or library name)" })),
	kind: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "Span kind: client, server, producer, consumer, or internal" })),
	operationName: Schema.String.pipe(Schema.annotateKey({ description: "The operation this span represents (e.g. HTTP handler, DB query)" })),
	startTime: DateFromString.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp" })),
	isRunning: Schema.Boolean.pipe(Schema.annotateKey({ description: "True when the span has not reported an end timestamp yet" })),
	durationMs: Schema.Number.pipe(Schema.annotateKey({ description: "Wall-clock duration in milliseconds" })),
	status: TraceSpanStatus.pipe(Schema.annotateKey({ description: "ok or error" })),
	depth: Schema.Number.pipe(Schema.annotateKey({ description: "Nesting depth in the span tree (root = 0)" })),
	tags: StringRecord.pipe(Schema.annotateKey({ description: "Span attributes as key-value pairs" })),
	warnings: Schema.Array(Schema.String).pipe(Schema.annotateKey({ description: "Structural warnings (e.g. missing parent span)" })),
	events: Schema.Array(TraceSpanEvent),
}).annotate({ identifier: "TraceSpan" })

export type TraceSpanItem = typeof TraceSpanItem.Type

export const TraceItem = Schema.Struct({
	traceId: Schema.String,
	serviceName: Schema.String.pipe(Schema.annotateKey({ description: "Service that owns the root span" })),
	rootOperationName: Schema.String.pipe(Schema.annotateKey({ description: "Operation name of the root span" })),
	startedAt: DateFromString.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp of the earliest span" })),
	isRunning: Schema.Boolean.pipe(Schema.annotateKey({ description: "True when any span in the trace is still open" })),
	durationMs: Schema.Number.pipe(Schema.annotateKey({ description: "End-to-end trace duration in milliseconds" })),
	spanCount: Schema.Number,
	errorCount: Schema.Number.pipe(Schema.annotateKey({ description: "Number of spans with status=error" })),
	warnings: Schema.Array(Schema.String),
	spans: Schema.Array(TraceSpanItem).pipe(Schema.annotateKey({ description: "Spans ordered by parent-child hierarchy, depth-first" })),
}).annotate({ identifier: "Trace" })

export type TraceItem = typeof TraceItem.Type

export const TraceSummaryItem = Schema.Struct({
	traceId: Schema.String,
	serviceName: Schema.String,
	rootOperationName: Schema.String,
	startedAt: DateFromString.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp" })),
	isRunning: Schema.Boolean,
	durationMs: Schema.Number,
	spanCount: Schema.Number,
	errorCount: Schema.Number,
	warnings: Schema.Array(Schema.String),
}).annotate({ identifier: "TraceSummary" })

export type TraceSummaryItem = typeof TraceSummaryItem.Type

export const SpanItem = Schema.Struct({
	traceId: Schema.String,
	rootOperationName: Schema.String.pipe(Schema.annotateKey({ description: "Operation name of the trace's root span, for context" })),
	parentOperationName: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "Parent span operation name, if present" })),
	span: TraceSpanItem,
}).annotate({ identifier: "SpanWithContext" })

export type SpanItem = typeof SpanItem.Type

export const LogItem = Schema.Struct({
	id: Schema.String,
	timestamp: DateFromString.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp" })),
	serviceName: Schema.String,
	severityText: Schema.String.pipe(Schema.annotateKey({ description: "Log level: TRACE, DEBUG, INFO, WARN, ERROR, FATAL" })),
	body: Schema.String.pipe(Schema.annotateKey({ description: "Log message body" })),
	traceId: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "Associated trace ID, if the log was emitted inside a span" })),
	spanId: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "Associated span ID, if the log was emitted inside a span" })),
	scopeName: Schema.NullOr(Schema.String),
	attributes: StringRecord.pipe(Schema.annotateKey({ description: "Merged resource + log attributes as key-value pairs" })),
}).annotate({ identifier: "Log" })

export type LogItem = typeof LogItem.Type

export const FacetItem = Schema.Struct({
	value: Schema.String.pipe(Schema.annotateKey({ description: "Distinct value for the faceted field" })),
	count: Schema.Number.pipe(Schema.annotateKey({ description: "Number of traces or logs that have it" })),
}).annotate({ identifier: "Facet" })

export type FacetItem = typeof FacetItem.Type

export const StatsItem = Schema.Struct({
	group: Schema.String.pipe(Schema.annotateKey({ description: "Grouping key" })),
	value: Schema.Number.pipe(Schema.annotateKey({ description: "Aggregate value for the chosen metric" })),
	count: Schema.Number.pipe(Schema.annotateKey({ description: "Number of samples in the group" })),
}).annotate({ identifier: "Stat" })

export type StatsItem = typeof StatsItem.Type

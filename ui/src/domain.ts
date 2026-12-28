import { Effect, Schema, SchemaParser } from "effect"
import { SchemaCompiler } from "effect/schema"

const StringRecord = Schema.Record(Schema.String, Schema.String)

const DateFromString = Schema.DateFromString

export const TraceSpanStatus = Schema.Literals(["ok", "error"])
export type TraceSpanStatus = typeof TraceSpanStatus.Type

const TraceSpanEvent = Schema.Struct({
	name: Schema.String.pipe(Schema.annotateKey({ description: "Event name" })),
	timestamp: DateFromString.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp" })),
	attributes: StringRecord.pipe(Schema.annotateKey({ description: "Key-value attributes attached to the event" })),
}).annotate({ identifier: "TraceSpanEvent" })

type TraceSpanEvent = typeof TraceSpanEvent.Type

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
	value: Schema.String.pipe(Schema.annotateKey({ description: "Distinct value of the field or attribute" })),
	count: Schema.Number.pipe(Schema.annotateKey({ description: "Number of traces, logs or series that have it" })),
}).annotate({ identifier: "Facet" })

export type FacetItem = typeof FacetItem.Type

export const StatsItem = Schema.Struct({
	group: Schema.String.pipe(Schema.annotateKey({ description: "Grouping key" })),
	value: Schema.Number.pipe(Schema.annotateKey({ description: "Aggregate value for the chosen metric" })),
	count: Schema.Number.pipe(Schema.annotateKey({ description: "Number of samples in the group" })),
}).annotate({ identifier: "Stat" })

export type StatsItem = typeof StatsItem.Type

export const MetricItem = Schema.Struct({
	name: Schema.String,
	serviceName: Schema.String,
	type: Schema.Literals(["gauge", "sum", "histogram", "summary"]),
	unit: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "Such as ms, By or 1, as the application sent it" })),
	description: Schema.NullOr(Schema.String),
	temporality: Schema.NullOr(Schema.Literals(["delta", "cumulative"])).pipe(Schema.annotateKey({ description: "For sums and histograms: whether each point counts from the one before or from the start" })),
	isMonotonic: Schema.NullOr(Schema.Boolean).pipe(Schema.annotateKey({ description: "For sums: whether it only grows" })),
	seriesCount: Schema.Number.pipe(Schema.annotateKey({ description: "Number of series, which differ in their attributes, resource or scope" })),
	lastPointAt: Schema.String.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp of the latest point" })),
}).annotate({ identifier: "Metric" })

export type MetricItem = typeof MetricItem.Type

export const MetricAttributeItem = Schema.Struct({
	key: Schema.String,
	valueCount: Schema.Number.pipe(Schema.annotateKey({ description: "How many different values there are" })),
	values: Schema.Array(FacetItem).pipe(Schema.annotateKey({ description: "The most frequent ones, each with the number of series that have it" })),
}).annotate({ identifier: "MetricAttribute" })

export type MetricAttributeItem = typeof MetricAttributeItem.Type

// Every point has ten optional numbers. Most are absent, and the rest normally
// need no conversion. Leave special strings and diagnostics to the JSON codec.
const decodeNumber = SchemaParser.decodeUnknownEffect(Schema.toCodecJson(Schema.Number))
const missing = Effect.succeed(SchemaCompiler.missing)
const known = (description: string) => {
	const field = Schema.optionalKey(Schema.Number).pipe(Schema.annotateKey({ description }))
	SchemaCompiler.set(Schema.toCodecJson(field).ast, {
		decodeEffect(input, options) {
			if (input === SchemaCompiler.missing) return missing
			return Number.isFinite(input) ? Effect.succeed(input) : decodeNumber(input, options)
		},
	})
	return field
}

const metricStats = {
	increase: known("Sums: how much was counted. It can have a fraction, because what was counted between two points is spread evenly over the steps between them"),
	rate: known("Sums: the increase per second"),
	last: known("Gauges, and cumulative sums that are not monotonic: the last value"),
	count: known("Histograms and summaries: how many values were recorded"),
	average: known("Gauges, histograms and summaries"),
	min: known("Gauges"),
	max: known("Gauges"),
	p50: known("Histograms: an estimate from the buckets, as p95 and p99"),
	p95: known("Histograms"),
	p99: known("Histograms"),
	atLeast: Schema.optionalKey(Schema.Array(Schema.Literals(["p50", "p95", "p99"]))).pipe(
		Schema.annotateKey({ description: "The percentiles that can be higher than given, because they are in the last bucket, which has no upper bound" }),
	),
	quantiles: Schema.optionalKey(Schema.Array(Schema.Struct({ quantile: Schema.Number, value: Schema.Number }))).pipe(
		Schema.annotateKey({ description: "Summaries: what the application computed. Absent if several series have a point in the step, because quantiles can't be combined" }),
	),
}

export const MetricStats = Schema.Struct(metricStats).annotate({ identifier: "MetricStats" })

export type MetricStats = typeof MetricStats.Type

const MetricPoint = Schema.Struct({
	time: Schema.String.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp of the start of the step" })),
	...metricStats,
}).annotate({ identifier: "MetricPoint" })

type MetricPoint = typeof MetricPoint.Type

export const MetricGroup = Schema.Struct({
	group: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "The value of the attribute, or null if the series don't have it or groupBy is absent" })),
	seriesCount: Schema.Number.pipe(Schema.annotateKey({ description: "Number of series that were added up" })),
	isEstimate: Schema.optionalKey(Schema.Boolean).pipe(Schema.annotateKey({ description: "True if p50, p95 and p99 are estimated from the buckets of a histogram" })),
	total: MetricStats.pipe(Schema.annotateKey({ description: "Over the whole time. last is that of the last step, and quantiles are only in the points" })),
	inGaps: known("Sums, histograms and summaries: the part of the increase or count in total that no point has, because it was counted in a gap"),
	completeUntil: Schema.String.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp up to which all applications that still report have done so. Steps that end later can still change" })),
	points: Schema.Array(MetricPoint).pipe(Schema.annotateKey({ description: "In the order of time. Steps without data are missing" })),
}).annotate({ identifier: "MetricGroup" })

export type MetricGroup = typeof MetricGroup.Type

export const MetricSeriesItem = Schema.Struct({
	...MetricItem.fields,
	groups: Schema.Array(MetricGroup).pipe(Schema.annotateKey({ description: "Highest total first: last of gauges and of cumulative sums that are not monotonic, increase of other sums, count of histograms and summaries" })),
	leftOut: Schema.Number.pipe(Schema.annotateKey({ description: "How many groups with lower totals are missing" })),
	skippedPoints: Schema.Number.pipe(Schema.annotateKey({ description: "How many points had NaN or infinity, which no number here includes" })),
}).annotate({ identifier: "MetricSeries" })

export type MetricSeriesItem = typeof MetricSeriesItem.Type

const AiUsage = Schema.Struct({
	inputTokens: Schema.NullOr(Schema.Number),
	outputTokens: Schema.NullOr(Schema.Number),
	totalTokens: Schema.NullOr(Schema.Number),
	cachedInputTokens: Schema.NullOr(Schema.Number),
	reasoningTokens: Schema.NullOr(Schema.Number),
}).annotate({ identifier: "AiUsage" })

type AiUsage = typeof AiUsage.Type

export const AiCallSummary = Schema.Struct({
	traceId: Schema.String,
	spanId: Schema.String,
	operation: Schema.String.pipe(Schema.annotateKey({ description: "AI operation: streamText, generateText, streamObject, etc." })),
	service: Schema.String,
	functionId: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "ai.telemetry.functionId" })),
	provider: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "ai.model.provider (e.g. openai.responses)" })),
	model: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "ai.model.id (e.g. gpt-5.4)" })),
	status: TraceSpanStatus,
	startedAt: Schema.String.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp" })),
	durationMs: Schema.Number,
	sessionId: Schema.NullOr(Schema.String),
	userId: Schema.NullOr(Schema.String),
	promptPreview: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "First 200 characters of the prompt" })),
	responsePreview: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "First 200 characters of the response" })),
	finishReason: Schema.NullOr(Schema.String),
	toolCallCount: Schema.Number.pipe(Schema.annotateKey({ description: "Number of tool calls below the call or its steps" })),
	usage: AiUsage,
}).annotate({ identifier: "AiCallSummary" })

export type AiCallSummary = typeof AiCallSummary.Type

export const AiToolCall = Schema.Struct({
	name: Schema.String,
	spanId: Schema.String,
	status: TraceSpanStatus,
	durationMs: Schema.Number,
}).annotate({ identifier: "AiToolCall" })

export type AiToolCall = typeof AiToolCall.Type

export const AiCallDetail = Schema.Struct({
	traceId: Schema.String,
	spanId: Schema.String,
	operation: Schema.String,
	service: Schema.String,
	functionId: Schema.NullOr(Schema.String),
	provider: Schema.NullOr(Schema.String),
	model: Schema.NullOr(Schema.String),
	status: TraceSpanStatus,
	startedAt: Schema.String,
	durationMs: Schema.Number,
	sessionId: Schema.NullOr(Schema.String),
	userId: Schema.NullOr(Schema.String),
	finishReason: Schema.NullOr(Schema.String),
	promptMessages: Schema.Unknown.pipe(Schema.annotateKey({ description: "The whole ai.prompt.messages or ai.prompt, as JSON if it is JSON" })),
	responseText: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "The whole ai.response.text" })),
	toolCalls: Schema.Array(AiToolCall),
	toolsAvailable: Schema.Unknown.pipe(Schema.annotateKey({ description: "The whole ai.prompt.tools, as JSON if it is JSON" })),
	providerMetadata: Schema.Unknown,
	usage: AiUsage,
	timing: Schema.Struct({
		msToFirstChunk: Schema.NullOr(Schema.Number),
		msToFinish: Schema.NullOr(Schema.Number),
		avgOutputTokensPerSecond: Schema.NullOr(Schema.Number),
	}),
	logs: Schema.Array(LogItem).pipe(Schema.annotateKey({ description: "The newest 500 logs of the span, oldest first" })),
	logsProblem: Schema.optionalKey(Schema.String).pipe(Schema.annotateKey({ description: "Why logs is empty although the span has some: they are too large to read at once" })),
}).annotate({ identifier: "AiCallDetail" })

export type AiCallDetail = typeof AiCallDetail.Type

const errorFields = {
	serviceName: Schema.String.pipe(Schema.annotateKey({ description: "The key of the DSN, or the tag service.name" })),
	type: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "Type of the exception. A message has none" })),
	value: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "The first 1,000 bytes of the message" })),
	culprit: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "Where it was thrown, as function (file:line), or the name of the transaction" })),
	level: Schema.String.pipe(Schema.annotateKey({ description: "fatal, error, warning, info or debug" })),
}

const pageOrigin = Schema.NullOr(Schema.String).pipe(
	Schema.annotateKey({ description: "Origin of the web page that sent it, as the browser said, for the latest one of a group. A page can use the name of any service. Null for services" }),
)

export const ErrorGroupItem = Schema.Struct({
	groupId: Schema.String,
	...errorFields,
	count: Schema.Number.pipe(Schema.annotateKey({ description: "Errors in the time asked for" })),
	unhandledCount: Schema.Number.pipe(Schema.annotateKey({ description: "How many of them the application did not catch" })),
	firstSeenAt: DateFromString.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp of the oldest error stored, whatever time was asked for" })),
	lastSeenAt: DateFromString.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp" })),
	lastEventId: Schema.String.pipe(Schema.annotateKey({ description: "The latest error, for /api/errors/events/{eventId}" })),
	pageOrigin,
}).annotate({ identifier: "ErrorGroup" })

export type ErrorGroupItem = typeof ErrorGroupItem.Type

const eventFields = {
	eventId: Schema.String,
	groupId: Schema.String,
	...errorFields,
	timestamp: DateFromString.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp" })),
	handled: Schema.NullOr(Schema.Boolean).pipe(Schema.annotateKey({ description: "Whether the application caught it, if the SDK says so" })),
	environment: Schema.NullOr(Schema.String),
	release: Schema.NullOr(Schema.String),
	traceId: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "For /api/traces/{traceId}. SDKs send it also if they don't send the trace" })),
	spanId: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "For /api/spans/{spanId}" })),
	pageOrigin,
}

export const ErrorEventItem = Schema.Struct(eventFields).annotate({ identifier: "ErrorEvent" })

export type ErrorEventItem = typeof ErrorEventItem.Type

const errorLinks = {
	newerEventId: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "The next error of the group" })),
	olderEventId: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "The one before it" })),
	isTraceStored: Schema.Boolean.pipe(Schema.annotateKey({ description: "Whether /api/traces/{traceId} has spans" })),
}

export const ErrorDetail = Schema.Struct({
	...eventFields,
	...errorLinks,
	event: Schema.Record(Schema.String, Schema.Unknown).pipe(Schema.annotateKey({ description: "The event as the SDK sent it, with stack trace, breadcrumbs, tags, request, user and contexts. It can hold personal data" })),
}).annotate({ identifier: "ErrorDetail" })

export type ErrorDetail = typeof ErrorDetail.Type

const cutPart = (description: string) => Schema.Unknown.pipe(Schema.annotateKey({ description }))

export const ErrorBrief = Schema.Struct({
	...eventFields,
	...errorLinks,
	transaction: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "Name of the request or page in which it happened" })),
	message: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "What was said besides the exception" })),
	exceptions: Schema.Array(Schema.Struct({
		type: Schema.NullOr(Schema.String),
		value: Schema.NullOr(Schema.String).pipe(Schema.annotateKey({ description: "The first 2,000 bytes" })),
		mechanism: Schema.optionalKey(Schema.Unknown).pipe(Schema.annotateKey({ description: "As sent, such as whether it was handled, and in source how the one before has it. Other fields, such as module, stand beside it" })),
		frames: Schema.Array(Schema.Struct({
			at: Schema.String.pipe(Schema.annotateKey({ description: "function (file:line:column), or an address in memory" })),
			isApp: Schema.Boolean.pipe(Schema.annotateKey({ description: "Whether it is code of the application and not of a library" })),
			source: Schema.optionalKey(Schema.String).pipe(Schema.annotateKey({ description: "Up to 10 lines before and after the one that ran, which has a >. The first 5 frames of the application have it, or of libraries if there are no others" })),
			variables: Schema.optionalKey(Schema.Unknown),
		})).pipe(Schema.annotateKey({ description: "From where it was thrown outwards. At most 20 of the application and 10 others" })),
	})).pipe(Schema.annotateKey({ description: "The one that was reported, then its causes. A message is one without a type" })),
	breadcrumbs: cutPart("What happened before, at most the last 20, the oldest first"),
	request: cutPart("As sent, with long texts and lists cut, as the next ones"),
	user: cutPart("As sent"),
	tags: cutPart("As sent"),
	contexts: cutPart("As sent"),
	extra: cutPart("As sent"),
	leftOut: Schema.Array(Schema.String).pipe(Schema.annotateKey({ description: "Everything that was cut or is missing here. /api/errors/events/{eventId} has it" })),
}).annotate({ identifier: "ErrorBrief" })

export type ErrorBrief = typeof ErrorBrief.Type

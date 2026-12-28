import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { AiCallDetail, AiCallSummary, ErrorBrief, ErrorDetail, ErrorEventItem, ErrorGroupItem, FacetItem, LogItem, MetricAttributeItem, MetricItem, MetricSeriesItem, SpanItem, StatsItem, TraceItem, TraceSpanStatus, TraceSummaryItem } from "./domain.ts"

const ErrorResponse = Schema.Struct({ error: Schema.String })
const NotFound = ErrorResponse.pipe(HttpApiSchema.status(404))
const BadRequest = ErrorResponse.pipe(HttpApiSchema.status(400))
/** What was asked for has more bytes than the server reads for one answer. The message says how to ask for less. */
const TooLarge = ErrorResponse.pipe(HttpApiSchema.status(422))
const Meta = Schema.Struct({
	limit: Schema.Number,
	lookback: Schema.String,
	returned: Schema.Number,
	truncated: Schema.Boolean,
	nextCursor: Schema.NullOr(Schema.String),
}).annotate({ identifier: "ListMeta" })

const ServiceList = Schema.Struct({ data: Schema.Array(Schema.String) })
const Health = Schema.Struct({
	ok: Schema.Boolean,
	service: Schema.String.pipe(Schema.annotateKey({ description: "Stable identity string. Always 'botel-local-server' — used by the MCP shim to detect impostor processes on a stale port." })),
	databasePath: Schema.String,
	pid: Schema.Number.pipe(Schema.annotateKey({ description: "Process ID of this Botel instance. Used by the MCP shim to verify a registry entry points at the expected process." })),
	url: Schema.String.pipe(Schema.annotateKey({ description: "Base URL this instance is actually bound to, including the dynamically-chosen port." })),
	workdir: Schema.String.pipe(Schema.annotateKey({ description: "Working directory at the time the server started. Used by MCP discovery to match the current project via longest-prefix." })),
	startedAt: Schema.String.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp of when the server bound its port." })),
	version: Schema.String.pipe(Schema.annotateKey({ description: "Botel version string." })),
	telemetryUrl: Schema.optionalKey(Schema.String).pipe(Schema.annotateKey({ description: "The OTLP server that gets the spans, logs and metrics of this Botel, if it observes itself." })),
	instanceId: Schema.optionalKey(Schema.String).pipe(Schema.annotateKey({ description: "Managed-daemon instance nonce used for readiness and safe shutdown identity checks." })),
})
const IngestTraceResponse = Schema.Struct({ insertedSpans: Schema.Number })
const IngestLogResponse = Schema.Struct({ insertedLogs: Schema.Number })
const IngestMetricResponse = Schema.Struct({
	insertedPoints: Schema.Number,
	partialSuccess: Schema.optionalKey(Schema.Struct({ rejectedDataPoints: Schema.String, errorMessage: Schema.String })).pipe(
		Schema.annotateKey({ description: "What was left out and why, such as exponential histograms. The other points are stored" }),
	),
})
const TraceSummaryList = Schema.Struct({ data: Schema.Array(TraceSummaryItem), meta: Meta })
const SpanResponse = Schema.Struct({ data: SpanItem })
const SpanList = Schema.Struct({ data: Schema.Array(SpanItem) })
const PaginatedSpanList = Schema.Struct({ data: Schema.Array(SpanItem), meta: Meta })
const TraceResponse = Schema.Struct({ data: TraceItem })
const LogList = Schema.Struct({ data: Schema.Array(LogItem), meta: Meta })
const FacetList = Schema.Struct({ data: Schema.Array(FacetItem) })
const StatList = Schema.Struct({ data: Schema.Array(StatsItem) })
const MetricList = Schema.Struct({ data: Schema.Array(MetricItem), meta: Meta })
const MetricAttributeList = Schema.Struct({ data: Schema.Array(MetricAttributeItem), meta: Meta })
const MetricSeriesList = Schema.Struct({
	data: Schema.Array(MetricSeriesItem),
	meta: Schema.Struct({
		from: Schema.String.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp of the start of the first step" })),
		to: Schema.String.pipe(Schema.annotateKey({ description: "ISO 8601 timestamp of the end, which is now" })),
		step: Schema.Number.pipe(Schema.annotateKey({ description: "Seconds from one step to the next. Longer than asked for if there would be over 1,000" })),
		truncated: Schema.Boolean.pipe(Schema.annotateKey({ description: "True if over 10 metrics have this name. Pass service" })),
	}),
})
const ErrorGroupList = Schema.Struct({ data: Schema.Array(ErrorGroupItem), meta: Meta })
const ErrorEventList = Schema.Struct({ data: Schema.Array(ErrorEventItem), meta: Meta })
const ErrorResponseItem = Schema.Struct({ data: ErrorDetail })
const ErrorBriefResponse = Schema.Struct({ data: ErrorBrief })
const ReceivedEnvelope = Schema.Struct({ id: Schema.optionalKey(Schema.String) })
const AiCallList = Schema.Struct({ data: Schema.Array(AiCallSummary), meta: Meta })
const AiCallDetailResponse = Schema.Struct({ data: AiCallDetail })
const DocIndex = Schema.Struct({
	docs: Schema.Array(Schema.Struct({
		name: Schema.String.pipe(Schema.annotateKey({ description: "Document identifier used in the URL path" })),
		title: Schema.String.pipe(Schema.annotateKey({ description: "Human-readable title" })),
		path: Schema.String.pipe(Schema.annotateKey({ description: "API path to fetch this document" })),
	})),
}).annotate({ identifier: "DocIndex" })
const PlainText = Schema.String.pipe(HttpApiSchema.asText())

// Shared query parameter schemas
const LookbackParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Time window to look back. Examples: 30m, 1h, 6h, 1d. Default: 1h, maximum: 1d" }),
)
const AnyLookbackParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Time window to look back, of any length. Examples: 30m, 6h, 7d. Default: 1h" }),
)
const DayLookbackParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Time window to look back, of any length. Examples: 30m, 6h, 7d. Default: 1d" }),
)
const GroupParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Only this group, as in /api/errors" }),
)
const LimitParam = Schema.optionalKey(Schema.Number).pipe(
	Schema.annotateKey({ description: "Maximum number of results to return" }),
)
const CursorParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Opaque pagination cursor from a previous response" }),
)
/** What the words of a search don't find by the start of a word. */
const SUBSTRINGS = "Without a word of two or more letters, digits or _, and for words in scripts without spaces, such as Japanese, it finds substrings of at most 200 characters in the first 300,000"
const OperationParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: `Words that begin words in the operation name, in any order and case. ${SUBSTRINGS}` }),
)
const MinDurationParam = Schema.optionalKey(Schema.Number).pipe(
	Schema.annotateKey({ description: "Only traces that took at least this long (milliseconds). A running trace counts with its time so far" }),
)
const TraceStatusParam = Schema.optionalKey(TraceSpanStatus).pipe(
	Schema.annotateKey({ description: "Filter by trace health: 'error' = at least one span errored, 'ok' = no errors" }),
)
const SeverityParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Filter by log severity: TRACE, DEBUG, INFO, WARN, ERROR, FATAL (case-insensitive)" }),
)
const LogTraceParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Filter logs by trace ID" }),
)
const LogSpanParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Filter logs by span ID" }),
)
const BodyParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: `Words that begin words in the log body, in any order and case. ${SUBSTRINGS}` }),
)
const ServiceParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Filter by service name" }),
)
/** `attr.<key>=<value>`, any number of them. `openapi.json` can't name them, so the descriptions do. */
const attributeFilters = [Schema.Record(Schema.TemplateLiteral(["attr.", Schema.String]), Schema.String)] as const
const MetricNameParam = Schema.String.pipe(Schema.annotateKey({ description: "Name of the metric, as in /api/metrics" }))
/** What the list and the statistics of AI calls share. */
const aiFilters = {
	service: ServiceParam,
	traceId: Schema.optionalKey(Schema.String).pipe(Schema.annotateKey({ description: "Scope to a single trace" })),
	sessionId: Schema.optionalKey(Schema.String).pipe(Schema.annotateKey({ description: "Filter by ai.telemetry.metadata.sessionId" })),
	functionId: Schema.optionalKey(Schema.String).pipe(Schema.annotateKey({ description: "Filter by ai.telemetry.functionId" })),
	provider: Schema.optionalKey(Schema.String).pipe(Schema.annotateKey({ description: "Filter by ai.model.provider (e.g. openai.responses)" })),
	model: Schema.optionalKey(Schema.String).pipe(Schema.annotateKey({ description: "Filter by ai.model.id (e.g. gpt-5.4)" })),
	operation: Schema.optionalKey(Schema.String).pipe(Schema.annotateKey({ description: "Start of the AI operation: streamText, generateText, streamObject, toolCall, etc., or invoke_agent, chat, embeddings, execute_tool, etc. for gen_ai spans" })),
	status: Schema.optionalKey(TraceSpanStatus),
	minDurationMs: Schema.optionalKey(Schema.Number).pipe(Schema.annotateKey({ description: "Only calls that took at least this long (milliseconds)" })),
}

export const BotelHttpApi = HttpApi.make("BotelTelemetry")
	.annotate(OpenApi.Title, "Botel Telemetry API")
	.annotate(OpenApi.Version, "1.0.0")
	.annotate(OpenApi.Description, "Local OpenTelemetry ingest, query, and debugging API. Accepts OTLP HTTP traces, logs and metrics, stores them in SQLite, and exposes query endpoints.")
	.add(
		HttpApiGroup.make("telemetry")
			.annotate(OpenApi.Description, "Query traces, spans, logs, and service metadata from the local telemetry store")
			.add(
				HttpApiEndpoint.get("health", "/api/health", { success: Health })
					.annotate(OpenApi.Summary, "Health check and identity handshake")
					.annotate(OpenApi.Description, "Returns liveness plus identity fields (pid, url, workdir, startedAt, version). Doubles as the MCP discovery handshake: clients compare the returned pid against a registry entry to detect stale registrations that now point at an impostor process on the same port."),

				HttpApiEndpoint.post("ingestTraces", "/v1/traces", {
					payload: Schema.Unknown,
					success: IngestTraceResponse,
					error: BadRequest,
				})
					.annotate(OpenApi.Summary, "Ingest OTLP traces")
					.annotate(OpenApi.Description, "Accepts OTLP HTTP trace export requests and stores them in the local SQLite telemetry store. A protobuf request gets a protobuf answer."),

				HttpApiEndpoint.post("ingestLogs", "/v1/logs", {
					payload: Schema.Unknown,
					success: IngestLogResponse,
					error: BadRequest,
				})
					.annotate(OpenApi.Summary, "Ingest OTLP logs")
					.annotate(OpenApi.Description, "Accepts OTLP HTTP log export requests and stores them in the local SQLite telemetry store. A protobuf request gets a protobuf answer."),

				HttpApiEndpoint.post("ingestMetrics", "/v1/metrics", {
					payload: Schema.Unknown,
					success: IngestMetricResponse,
					error: BadRequest,
				})
					.annotate(OpenApi.Summary, "Ingest OTLP metrics")
					.annotate(OpenApi.Description, "Accepts OTLP HTTP metric export requests and stores gauges, sums, histograms with explicit buckets, and summaries. Exponential histograms are left out, and the answer says how many. A protobuf request gets a protobuf answer."),

				HttpApiEndpoint.post("ingestEnvelope", "/api/:projectId/envelope/", {
					params: {
						projectId: Schema.String.pipe(Schema.annotateKey({ description: "Any number. SDKs want one in the DSN, and Botel ignores it" })),
					},
					payload: Schema.Unknown,
					success: ReceivedEnvelope,
					error: BadRequest,
				})
					.annotate(OpenApi.Summary, "Ingest errors, spans, logs and metrics from Sentry SDKs")
					.annotate(OpenApi.Description, "Accepts envelopes of Sentry SDKs with the DSN http://<service>@<host>/1 and stores their errors, transactions, spans, logs and metrics. Other items are counted and discarded. What cannot be stored doesn't fail its envelope. This is the only route that web pages of other origins may use."),

				HttpApiEndpoint.get("services", "/api/services", { success: ServiceList })
					.annotate(OpenApi.Summary, "List active services")
					.annotate(OpenApi.Description, "Returns service names that have sent spans, logs, metrics or errors within the default lookback window. Use this to discover what services are reporting, then query their traces, logs, metrics or errors."),

				HttpApiEndpoint.get("traces", "/api/traces", {
					query: {
						service: ServiceParam,
						limit: LimitParam,
						lookback: LookbackParam,
						cursor: CursorParam,
					},
					success: TraceSummaryList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "List recent traces")
					.annotate(OpenApi.Description, "Returns compact trace summaries ordered by start time descending. Use /api/traces/{traceId} for the full span tree. Supports cursor pagination and applies default/max limit and lookback bounds."),

				HttpApiEndpoint.get("searchTraces", "/api/traces/search", {
					query: {
						service: ServiceParam,
						operation: OperationParam,
						status: TraceStatusParam,
						minDurationMs: MinDurationParam,
						aiText: Schema.optionalKey(Schema.String).pipe(
							Schema.annotateKey({ description: "Words that begin words in one prompt, response or tool text of the trace, in any order and case. Without a word of two or more letters, digits or _, it has no effect. Words in scripts without spaces, such as Japanese, are found as substrings of at most 200 characters in the first 300,000" }),
						),
						lookback: LookbackParam,
						limit: LimitParam,
						cursor: CursorParam,
					},
					success: TraceSummaryList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "Search traces with filters")
					.annotate(OpenApi.Description, "Search compact trace summaries with filters. Use /api/traces/{traceId} for full details. Supports cursor pagination, and attr.<key>=<value> (exact match) and attrContains.<key>=<substring> (case-insensitive, in the first 300,000 characters of the value) in the query string. One span of the trace has to match all attribute filters. aiText searches what was said to language models and what they answered."),

				HttpApiEndpoint.get("traceStats", "/api/traces/stats", {
					query: {
						groupBy: Schema.String.pipe(Schema.annotateKey({ description: "Grouping field: service, operation, status, or attr.<key>, which groups values by their first 500 characters" })),
						agg: Schema.Literals(["count", "avg_duration", "p95_duration", "error_rate"]),
						service: ServiceParam,
						operation: OperationParam,
						status: TraceStatusParam,
						minDurationMs: MinDurationParam,
						lookback: LookbackParam,
						limit: LimitParam,
					},
					success: StatList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "Aggregate trace statistics")
					.annotate(OpenApi.Description, "Returns grouped trace aggregates such as count, average duration, p95 duration, or error rate. Supports the same filters as trace search plus groupBy dimensions like service, operation, status, and attr.<key>."),

				HttpApiEndpoint.get("trace", "/api/traces/:traceId", {
					params: {
						traceId: Schema.String.pipe(Schema.annotateKey({ description: "Full 32-character hex trace ID" })),
					},
					success: TraceResponse,
					error: [BadRequest, NotFound, TooLarge],
				})
					.annotate(OpenApi.Summary, "Get a single trace")
					.annotate(OpenApi.Description, "Returns the full trace with all spans ordered by parent-child hierarchy. Returns 404 if the trace ID is not found or has expired, and 422 if its spans have over 100 MB. /api/spans/search?traceId=<id>&limit=<n> reads a few of them."),

				HttpApiEndpoint.get("traceLogs", "/api/traces/:traceId/logs", {
					params: {
						traceId: Schema.String.pipe(Schema.annotateKey({ description: "Full 32-character hex trace ID" })),
					},
					query: {
						lookback: AnyLookbackParam,
						limit: LimitParam,
						cursor: CursorParam,
					},
					success: LogList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "Get logs for a trace")
					.annotate(OpenApi.Description, "Returns log records correlated with the given trace, across all spans. Ordered by timestamp descending. Supports cursor pagination, a lookback of any length, a bounded limit, and attr.<key> and attrContains.<key> filters in the query string."),

				HttpApiEndpoint.get("traceSpans", "/api/traces/:traceId/spans", {
					params: {
						traceId: Schema.String.pipe(Schema.annotateKey({ description: "Full 32-character hex trace ID" })),
					},
					success: SpanList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "List spans for a trace")
					.annotate(OpenApi.Description, "Returns the flat list of spans for one trace, preserving trace context on each row. Useful for span-level filtering and sorting without traversing the full tree shape."),

				HttpApiEndpoint.get("span", "/api/spans/:spanId", {
					params: {
						spanId: Schema.String.pipe(Schema.annotateKey({ description: "Full 16-character hex span ID" })),
					},
					success: SpanResponse,
					error: [BadRequest, NotFound, TooLarge],
				})
					.annotate(OpenApi.Summary, "Get a single span")
					.annotate(OpenApi.Description, "Returns a span by its ID, including the parent trace ID and root operation name for context. Returns 404 if the span is not found."),

				HttpApiEndpoint.get("spanLogs", "/api/spans/:spanId/logs", {
					params: {
						spanId: Schema.String.pipe(Schema.annotateKey({ description: "Full 16-character hex span ID" })),
					},
					query: {
						lookback: AnyLookbackParam,
						limit: LimitParam,
						cursor: CursorParam,
					},
					success: LogList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "Get logs for a span")
					.annotate(OpenApi.Description, "Returns log records correlated with the given span. Ordered by timestamp descending. Supports cursor pagination, a lookback of any length, a bounded limit, and attr.<key> and attrContains.<key> filters in the query string."),

				HttpApiEndpoint.get("searchSpans", "/api/spans/search", {
					query: {
						service: ServiceParam,
						traceId: Schema.optionalKey(Schema.String).pipe(
							Schema.annotateKey({ description: "Scope search to a single trace" }),
						),
						operation: OperationParam,
						parentOperation: Schema.optionalKey(Schema.String).pipe(
							Schema.annotateKey({ description: "Substring of the parent's operation name (case-insensitive), at most 200 characters. Only the first 300,000 of the name are searched" }),
						),
						status: Schema.optionalKey(TraceSpanStatus),
						lookback: LookbackParam,
						limit: LimitParam,
					},
					success: PaginatedSpanList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "Search spans directly")
					.annotate(OpenApi.Description, "Search spans directly instead of root traces. Supports service, traceId, operation, parentOperation, status, lookback, limit, attr.<key>=<value> (exact match), and attrContains.<key>=<substring> (case-insensitive substring search inside the first 300,000 characters of attribute values) in the query string."),

				HttpApiEndpoint.get("logs", "/api/logs", {
					query: {
						service: ServiceParam,
						severity: SeverityParam,
						traceId: LogTraceParam,
						spanId: LogSpanParam,
						body: BodyParam,
						lookback: LookbackParam,
						limit: LimitParam,
						cursor: CursorParam,
					},
					success: LogList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "Search logs")
					.annotate(OpenApi.Description, "Search log records by service, severity, trace/span correlation, or body text (case-insensitive). Supports attr.<key>=<value> (exact match) and attrContains.<key>=<substring> (case-insensitive substring, in the first 300,000 characters of the value) in the query string. Cursor pagination and bounded lookback/limit defaults. Ordered by timestamp descending."),

				HttpApiEndpoint.get("searchLogs", "/api/logs/search", {
					query: {
						service: ServiceParam,
						severity: SeverityParam,
						traceId: LogTraceParam,
						spanId: LogSpanParam,
						body: BodyParam,
						lookback: LookbackParam,
						limit: LimitParam,
						cursor: CursorParam,
					},
					success: LogList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "Alias for log search")
					.annotate(OpenApi.Description, "Same behavior as GET /api/logs. Exists as an explicit search endpoint for agents and scripts that distinguish list vs search routes."),

				HttpApiEndpoint.get("logStats", "/api/logs/stats", {
					query: {
						groupBy: Schema.String.pipe(Schema.annotateKey({ description: "Grouping field: service, severity, scope, or attr.<key>, which groups values by their first 500 characters" })),
						agg: Schema.Literals(["count"]),
						service: ServiceParam,
						traceId: LogTraceParam,
						spanId: LogSpanParam,
						body: BodyParam,
						lookback: LookbackParam,
						limit: LimitParam,
					},
					success: StatList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "Aggregate log statistics")
					.annotate(OpenApi.Description, "Returns grouped log counts by fields like severity, service, scope, or attr.<key>. Supports attr.<key> and attrContains.<key> filters in the query string. Useful for quickly understanding log distribution before drilling into raw entries."),

				HttpApiEndpoint.get("facets", "/api/facets", {
					query: {
						type: Schema.Literals(["traces", "logs"]).pipe(
							Schema.annotateKey({ description: "Data source to facet: 'traces' facets span columns, 'logs' facets log columns" }),
						),
						field: Schema.String.pipe(
							Schema.annotateKey({ description: "Column to facet. Traces: service, operation, status, attribute_keys, attribute_values. Logs: service, severity, scope. For attribute_values, also pass key=<attribute-name>." }),
						),
						key: Schema.optionalKey(Schema.String).pipe(
							Schema.annotateKey({ description: "Attribute key to get values for (required when field=attribute_values)." }),
						),
						service: ServiceParam,
						lookback: Schema.optionalKey(Schema.String).pipe(
							Schema.annotateKey({ description: "Time window to look back. Examples: 30m, 1h, 6h, 7d. Default: BOTEL_OTEL_TRACE_LOOKBACK_MINUTES, which is 1d" }),
						),
						limit: LimitParam,
					},
					success: FacetList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "Get facet value counts")
					.annotate(OpenApi.Description, "Returns distinct values and their counts for a given field, useful for discovering what data exists before querying. Examples: ?type=logs&field=severity returns log level distribution; ?type=traces&field=attribute_keys&service=opencode lists top span attribute keys; ?type=traces&field=attribute_values&key=ai.model.id lists values seen for that key."),

				HttpApiEndpoint.get("metrics", "/api/metrics", {
					query: {
						service: ServiceParam,
						lookback: Schema.optionalKey(Schema.String).pipe(
							Schema.annotateKey({ description: "Only metrics with a point in this time. Examples: 30m, 1h, 6h, 7d. Default: BOTEL_OTEL_TRACE_LOOKBACK_MINUTES, which is 1d" }),
						),
						limit: LimitParam,
					},
					success: MetricList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "List metrics")
					.annotate(OpenApi.Description, "Returns which metrics exist, by service and name, with type, unit, description, temporality, the number of series and the time of the last point. The same name with another type or unit is another entry."),

				HttpApiEndpoint.get("metricAttributes", "/api/metrics/attributes", {
					query: Schema.StructWithRest(Schema.Struct({
						name: MetricNameParam,
						service: ServiceParam,
						key: Schema.optionalKey(Schema.String).pipe(Schema.annotateKey({ description: "Only this attribute" })),
						lookback: Schema.optionalKey(Schema.String).pipe(
							Schema.annotateKey({ description: "Only series with a point in this time. Examples: 30m, 1h, 6h, 7d. Default: 1d" }),
						),
						limit: Schema.optionalKey(Schema.Number).pipe(Schema.annotateKey({ description: "Maximum number of values for each attribute. Default: 20, maximum: 500" })),
					}), attributeFilters),
					success: MetricAttributeList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "List the attributes of a metric")
					.annotate(OpenApi.Description, "Returns up to 100 keys to filter and group the metric by, with their most frequent values. Keys with several values come first. Attributes of the resource are included. attr.<key>=<value> in the query string leaves the series that match."),

				HttpApiEndpoint.get("metricSeries", "/api/metrics/series", {
					query: Schema.StructWithRest(Schema.Struct({
						name: MetricNameParam,
						service: ServiceParam,
						groupBy: Schema.optionalKey(Schema.String).pipe(
							Schema.annotateKey({ description: "attr.<key>, which makes one group for each value, by their first 500 characters. Without it, all series are added up" }),
						),
						lookback: AnyLookbackParam,
						step: Schema.optionalKey(Schema.String).pipe(
							Schema.annotateKey({ description: "Time from one point to the next. Examples: 10s, 5m, 1h. By default there are 12 to 24 points, and at most 1,000" }),
						),
						limit: Schema.optionalKey(Schema.Number).pipe(
							Schema.annotateKey({ description: "Maximum number of groups. Default: 20, maximum: 500, and fewer if they had over 10,000 points together" }),
						),
					}), attributeFilters),
					success: MetricSeriesList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "Read a metric over time")
					.annotate(OpenApi.Description, "Returns one entry for each metric with this name, which can differ in service, type or unit, with its groups over time. Supports attr.<key>=<value> (exact match) in the query string. What a counter counted is computed for each series by itself, also over restarts, and then added up. Percentiles of histograms are estimates. Returns 422 if the points cannot be read in 8 seconds."),

				HttpApiEndpoint.get("errors", "/api/errors", {
					query: {
						service: ServiceParam,
						groupId: GroupParam,
						lookback: DayLookbackParam,
						limit: LimitParam,
					},
					success: ErrorGroupList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "List groups of errors")
					.annotate(OpenApi.Description, "Returns the errors that Sentry SDKs have sent, grouped by the fingerprint that the application set, else by type and stack, else by message. The group with the latest error comes first, and shows what that one has. Groups belong to one service."),

				HttpApiEndpoint.get("errorServices", "/api/errors/services", {
					query: { lookback: DayLookbackParam, limit: LimitParam },
					success: ServiceList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "List services of error groups")
					.annotate(OpenApi.Description, "Returns distinct service names from the latest groups in /api/errors. The limit applies to groups before taking distinct names."),

				HttpApiEndpoint.get("errorEvents", "/api/errors/events", {
					query: {
						service: ServiceParam,
						groupId: GroupParam,
						traceId: Schema.optionalKey(Schema.String).pipe(Schema.annotateKey({ description: "Only errors of this trace" })),
						spanId: Schema.optionalKey(Schema.String).pipe(Schema.annotateKey({ description: "Only errors of this span" })),
						lookback: DayLookbackParam,
						limit: LimitParam,
						cursor: CursorParam,
					},
					success: ErrorEventList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "List single errors")
					.annotate(OpenApi.Description, "Returns errors, newest first, without their stack traces. Supports cursor pagination. Use /api/errors/events/{eventId} for all that was sent."),

				HttpApiEndpoint.get("errorEvent", "/api/errors/events/:eventId", {
					params: {
						eventId: Schema.String.pipe(Schema.annotateKey({ description: "ID of the error, 32 hex characters" })),
					},
					success: ErrorResponseItem,
					error: [BadRequest, NotFound, TooLarge],
				})
					.annotate(OpenApi.Summary, "Get a single error")
					.annotate(OpenApi.Description, "Returns an error with the whole event as it was sent. Returns 404 if the ID is not found or has expired."),

				HttpApiEndpoint.get("errorBrief", "/api/errors/events/:eventId/brief", {
					params: {
						eventId: Schema.String.pipe(Schema.annotateKey({ description: "ID of the error, 32 hex characters" })),
					},
					success: ErrorBriefResponse,
					error: [BadRequest, NotFound, TooLarge],
				})
					.annotate(OpenApi.Summary, "Get what matters of an error")
					.annotate(OpenApi.Description, "Returns an error in at most about 50 KB: its exceptions with their causes, frames from where they were thrown, source lines and variables, the last breadcrumbs, request, user, tags, contexts and extra. leftOut says what was cut."),

				HttpApiEndpoint.get("docs", "/api/docs", { success: DocIndex })
					.annotate(OpenApi.Summary, "List available documentation")
					.annotate(OpenApi.Description, "Returns an index of available documentation pages. Use GET /api/docs/{name} to fetch the full content of a specific document."),

				HttpApiEndpoint.get("doc", "/api/docs/:name", {
					params: {
						name: Schema.String.pipe(Schema.annotateKey({ description: "Document name, as GET /api/docs lists it" })),
					},
					success: PlainText,
					error: NotFound,
				})
					.annotate(OpenApi.Summary, "Get a documentation page")
					.annotate(OpenApi.Description, "Returns the full markdown content of a documentation page. Available documents: 'debug' (hypothesis-driven debugging workflow using Botel), 'effect' (Effect-specific instrumentation and runtime guidance), 'blood' (setup and instrumentation of Blood apps), 'sentry' (the same with a Sentry SDK)."),

				HttpApiEndpoint.get("aiCalls", "/api/ai/calls", {
					query: {
						...aiFilters,
						text: Schema.optionalKey(Schema.String).pipe(
							Schema.annotateKey({ description: `Words that begin words in one prompt, response or tool text of the call, in any order and case. ${SUBSTRINGS}` }),
						),
						lookback: LookbackParam,
						limit: LimitParam,
					},
					success: AiCallList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "Search AI calls")
					.annotate(OpenApi.Description, "Search AI SDK calls (streamText, generateText, embed, etc.) and their tool calls, newest first. Returns compact summaries with previews. Use /api/ai/calls/{spanId} for full prompt/response payloads. Recognizes spans named ai.* and spans with the attribute gen_ai.operation.name, which AI SDK 7 sends."),

				HttpApiEndpoint.get("aiCall", "/api/ai/calls/:spanId", {
					params: {
						spanId: Schema.String.pipe(Schema.annotateKey({ description: "The span ID of the AI call" })),
					},
					success: AiCallDetailResponse,
					error: [BadRequest, NotFound, TooLarge],
				})
					.annotate(OpenApi.Summary, "Get AI call detail")
					.annotate(OpenApi.Description, "Returns the full detail of a single AI call including complete prompt messages, response text, tool calls, token usage, timing, provider metadata, and correlated logs."),

				HttpApiEndpoint.get("aiStats", "/api/ai/stats", {
					query: {
						groupBy: Schema.Literals(["provider", "model", "functionId", "sessionId", "status"]).pipe(
							Schema.annotateKey({ description: "Group results by this field" }),
						),
						agg: Schema.Literals(["count", "avg_duration", "p95_duration", "total_input_tokens", "total_output_tokens"]).pipe(
							Schema.annotateKey({ description: "Aggregation function" }),
						),
						...aiFilters,
						lookback: LookbackParam,
						limit: LimitParam,
					},
					success: StatList,
					error: [BadRequest, TooLarge],
				})
					.annotate(OpenApi.Summary, "Aggregate AI call statistics")
					.annotate(OpenApi.Description, "Returns grouped statistics for AI calls, highest value first. Supports the same filters as the AI call search except text."),
			)
	)

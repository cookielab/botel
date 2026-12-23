import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { FacetItem, LogItem, SpanItem, StatsItem, TraceItem, TraceSpanStatus, TraceSummaryItem } from "./domain.ts"

const ErrorResponse = Schema.Struct({ error: Schema.String })
const NotFound = ErrorResponse.pipe(HttpApiSchema.status(404))
const BadRequest = ErrorResponse.pipe(HttpApiSchema.status(400))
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
	instanceId: Schema.optionalKey(Schema.String).pipe(Schema.annotateKey({ description: "Managed-daemon instance nonce used for readiness and safe shutdown identity checks." })),
})
const IngestTraceResponse = Schema.Struct({ insertedSpans: Schema.Number })
const IngestLogResponse = Schema.Struct({ insertedLogs: Schema.Number })
const TraceSummaryList = Schema.Struct({ data: Schema.Array(TraceSummaryItem), meta: Meta })
const SpanResponse = Schema.Struct({ data: SpanItem })
const SpanList = Schema.Struct({ data: Schema.Array(SpanItem) })
const PaginatedSpanList = Schema.Struct({ data: Schema.Array(SpanItem), meta: Meta })
const TraceResponse = Schema.Struct({ data: TraceItem })
const LogList = Schema.Struct({ data: Schema.Array(LogItem), meta: Meta })
const FacetList = Schema.Struct({ data: Schema.Array(FacetItem) })
const StatList = Schema.Struct({ data: Schema.Array(StatsItem) })

// Shared query parameter schemas
const LookbackParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Time window to look back. Examples: 30m, 1h, 6h, 1d. Default: 1h, maximum: 1d" }),
)
const LimitParam = Schema.optionalKey(Schema.Number).pipe(
	Schema.annotateKey({ description: "Maximum number of results to return" }),
)
const CursorParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Opaque pagination cursor from a previous response" }),
)
const OperationParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Words that begin words in the operation name, in any order and case. Without a word of two or more ASCII letters, digits or _, a substring" }),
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
	Schema.annotateKey({ description: "Words that begin words in the log body, in any order and case. Without a word of two or more ASCII letters, digits or _, a substring" }),
)
const ServiceParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Filter by service name" }),
)

export const BotelHttpApi = HttpApi.make("BotelTelemetry")
	.annotate(OpenApi.Title, "Botel Telemetry API")
	.annotate(OpenApi.Version, "1.0.0")
	.annotate(OpenApi.Description, "Local OpenTelemetry ingest, query, and debugging API. Accepts OTLP HTTP traces and logs, stores them in SQLite, and exposes query endpoints.")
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

				HttpApiEndpoint.get("services", "/api/services", { success: ServiceList })
					.annotate(OpenApi.Summary, "List active services")
					.annotate(OpenApi.Description, "Returns service names that have emitted spans or logs within the default lookback window. Use this to discover what services are reporting, then query their traces or logs."),

				HttpApiEndpoint.get("traces", "/api/traces", {
					query: {
						service: ServiceParam,
						limit: LimitParam,
						lookback: LookbackParam,
						cursor: CursorParam,
					},
					success: TraceSummaryList,
					error: BadRequest,
				})
					.annotate(OpenApi.Summary, "List recent traces")
					.annotate(OpenApi.Description, "Returns compact trace summaries ordered by start time descending. Use /api/traces/{traceId} for the full span tree. Supports cursor pagination and applies default/max limit and lookback bounds."),

				HttpApiEndpoint.get("searchTraces", "/api/traces/search", {
					query: {
						service: ServiceParam,
						operation: OperationParam,
						status: TraceStatusParam,
						minDurationMs: MinDurationParam,
						lookback: LookbackParam,
						limit: LimitParam,
						cursor: CursorParam,
					},
					success: TraceSummaryList,
					error: BadRequest,
				})
					.annotate(OpenApi.Summary, "Search traces with filters")
					.annotate(OpenApi.Description, "Search compact trace summaries with filters. Use /api/traces/{traceId} for full details. Supports cursor pagination, and attr.<key>=<value> (exact match) and attrContains.<key>=<substring> (case-insensitive) in the query string. One span of the trace has to match all attribute filters."),

				HttpApiEndpoint.get("traceStats", "/api/traces/stats", {
					query: {
						groupBy: Schema.String.pipe(Schema.annotateKey({ description: "Grouping field: service, operation, status, or attr.<key>" })),
						agg: Schema.Literals(["count", "avg_duration", "p95_duration", "error_rate"]),
						service: ServiceParam,
						operation: OperationParam,
						status: TraceStatusParam,
						minDurationMs: MinDurationParam,
						lookback: LookbackParam,
						limit: LimitParam,
					},
					success: StatList,
					error: BadRequest,
				})
					.annotate(OpenApi.Summary, "Aggregate trace statistics")
					.annotate(OpenApi.Description, "Returns grouped trace aggregates such as count, average duration, p95 duration, or error rate. Supports the same filters as trace search plus groupBy dimensions like service, operation, status, and attr.<key>."),

				HttpApiEndpoint.get("trace", "/api/traces/:traceId", {
					params: {
						traceId: Schema.String.pipe(Schema.annotateKey({ description: "Full 32-character hex trace ID" })),
					},
					success: TraceResponse,
					error: [BadRequest, NotFound],
				})
					.annotate(OpenApi.Summary, "Get a single trace")
					.annotate(OpenApi.Description, "Returns the full trace with all spans ordered by parent-child hierarchy. Returns 404 if the trace ID is not found or has expired."),

				HttpApiEndpoint.get("traceLogs", "/api/traces/:traceId/logs", {
					params: {
						traceId: Schema.String.pipe(Schema.annotateKey({ description: "Full 32-character hex trace ID" })),
					},
					query: {
						lookback: LookbackParam,
						limit: LimitParam,
						cursor: CursorParam,
					},
					success: LogList,
					error: BadRequest,
				})
					.annotate(OpenApi.Summary, "Get logs for a trace")
					.annotate(OpenApi.Description, "Returns log records correlated with the given trace, across all spans. Ordered by timestamp descending. Supports cursor pagination, bounded lookback/limit defaults, and attr.<key> and attrContains.<key> filters in the query string."),

				HttpApiEndpoint.get("traceSpans", "/api/traces/:traceId/spans", {
					params: {
						traceId: Schema.String.pipe(Schema.annotateKey({ description: "Full 32-character hex trace ID" })),
					},
					success: SpanList,
					error: BadRequest,
				})
					.annotate(OpenApi.Summary, "List spans for a trace")
					.annotate(OpenApi.Description, "Returns the flat list of spans for one trace, preserving trace context on each row. Useful for span-level filtering and sorting without traversing the full tree shape."),

				HttpApiEndpoint.get("span", "/api/spans/:spanId", {
					params: {
						spanId: Schema.String.pipe(Schema.annotateKey({ description: "Full 16-character hex span ID" })),
					},
					success: SpanResponse,
					error: [BadRequest, NotFound],
				})
					.annotate(OpenApi.Summary, "Get a single span")
					.annotate(OpenApi.Description, "Returns a span by its ID, including the parent trace ID and root operation name for context. Returns 404 if the span is not found."),

				HttpApiEndpoint.get("spanLogs", "/api/spans/:spanId/logs", {
					params: {
						spanId: Schema.String.pipe(Schema.annotateKey({ description: "Full 16-character hex span ID" })),
					},
					query: {
						lookback: LookbackParam,
						limit: LimitParam,
						cursor: CursorParam,
					},
					success: LogList,
					error: BadRequest,
				})
					.annotate(OpenApi.Summary, "Get logs for a span")
					.annotate(OpenApi.Description, "Returns log records correlated with the given span. Ordered by timestamp descending. Supports cursor pagination, bounded lookback/limit defaults, and attr.<key> and attrContains.<key> filters in the query string."),

				HttpApiEndpoint.get("searchSpans", "/api/spans/search", {
					query: {
						service: ServiceParam,
						traceId: Schema.optionalKey(Schema.String).pipe(
							Schema.annotateKey({ description: "Scope search to a single trace" }),
						),
						operation: OperationParam,
						parentOperation: Schema.optionalKey(Schema.String).pipe(
							Schema.annotateKey({ description: "Substring of the parent's operation name (case-insensitive)" }),
						),
						status: Schema.optionalKey(TraceSpanStatus),
						lookback: LookbackParam,
						limit: LimitParam,
					},
					success: PaginatedSpanList,
					error: BadRequest,
				})
					.annotate(OpenApi.Summary, "Search spans directly")
					.annotate(OpenApi.Description, "Search spans directly instead of root traces. Supports service, traceId, operation, parentOperation, status, lookback, limit, attr.<key>=<value> (exact match), and attrContains.<key>=<substring> (case-insensitive substring search inside attribute values) in the query string."),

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
					error: BadRequest,
				})
					.annotate(OpenApi.Summary, "Search logs")
					.annotate(OpenApi.Description, "Search log records by service, severity, trace/span correlation, or body text (case-insensitive). Supports attr.<key>=<value> (exact match) and attrContains.<key>=<substring> (case-insensitive substring) in the query string. Cursor pagination and bounded lookback/limit defaults. Ordered by timestamp descending."),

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
					error: BadRequest,
				})
					.annotate(OpenApi.Summary, "Alias for log search")
					.annotate(OpenApi.Description, "Same behavior as GET /api/logs. Exists as an explicit search endpoint for agents and scripts that distinguish list vs search routes."),

				HttpApiEndpoint.get("logStats", "/api/logs/stats", {
					query: {
						groupBy: Schema.String.pipe(Schema.annotateKey({ description: "Grouping field: service, severity, scope, or attr.<key>" })),
						agg: Schema.Literals(["count"]),
						service: ServiceParam,
						traceId: LogTraceParam,
						spanId: LogSpanParam,
						body: BodyParam,
						lookback: LookbackParam,
						limit: LimitParam,
					},
					success: StatList,
					error: BadRequest,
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
					error: BadRequest,
				})
					.annotate(OpenApi.Summary, "Get facet value counts")
					.annotate(OpenApi.Description, "Returns distinct values and their counts for a given field, useful for discovering what data exists before querying. Examples: ?type=logs&field=severity returns log level distribution; ?type=traces&field=attribute_keys&service=opencode lists top span attribute keys; ?type=traces&field=attribute_values&key=ai.model.id lists values seen for that key."),
			)
	)

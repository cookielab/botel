import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { SpanItem, TraceItem, TraceSummaryItem } from "./domain.ts"

const NotFound = Schema.Struct({ error: Schema.String }).pipe(HttpApiSchema.status(404))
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
const TraceSummaryList = Schema.Struct({ data: Schema.Array(TraceSummaryItem), meta: Meta })
const SpanResponse = Schema.Struct({ data: SpanItem })
const SpanList = Schema.Struct({ data: Schema.Array(SpanItem) })
const TraceResponse = Schema.Struct({ data: TraceItem })

// Shared query parameter schemas
const LookbackParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Time window to look back. Examples: 30m, 1h, 6h, 1d. Default: 1h, maximum: 1d" }),
)
const LimitParam = Schema.optionalKey(Schema.Number).pipe(
	Schema.annotateKey({ description: "Maximum number of results to return" }),
)
const ServiceParam = Schema.optionalKey(Schema.String).pipe(
	Schema.annotateKey({ description: "Filter by service name" }),
)

export const BotelHttpApi = HttpApi.make("BotelTelemetry")
	.annotate(OpenApi.Title, "Botel Telemetry API")
	.annotate(OpenApi.Version, "1.0.0")
	.annotate(OpenApi.Description, "Local OpenTelemetry ingest, query, and debugging API. Accepts OTLP HTTP traces, stores them in SQLite, and exposes query endpoints.")
	.add(
		HttpApiGroup.make("telemetry")
			.annotate(OpenApi.Description, "Query traces, spans, and service metadata from the local telemetry store")
			.add(
				HttpApiEndpoint.get("health", "/api/health", { success: Health })
					.annotate(OpenApi.Summary, "Health check and identity handshake")
					.annotate(OpenApi.Description, "Returns liveness plus identity fields (pid, url, workdir, startedAt, version). Doubles as the MCP discovery handshake: clients compare the returned pid against a registry entry to detect stale registrations that now point at an impostor process on the same port."),

				HttpApiEndpoint.post("ingestTraces", "/v1/traces", {
					payload: Schema.Unknown,
					success: IngestTraceResponse,
				})
					.annotate(OpenApi.Summary, "Ingest OTLP traces")
					.annotate(OpenApi.Description, "Accepts OTLP HTTP trace export requests and stores them in the local SQLite telemetry store."),

				HttpApiEndpoint.get("services", "/api/services", { success: ServiceList })
					.annotate(OpenApi.Summary, "List active services")
					.annotate(OpenApi.Description, "Returns service names that have emitted spans within the default lookback window. Use this to discover what services are reporting, then query their traces."),

				HttpApiEndpoint.get("traces", "/api/traces", {
					query: {
						service: ServiceParam,
						limit: LimitParam,
						lookback: LookbackParam,
					},
					success: TraceSummaryList,
				})
					.annotate(OpenApi.Summary, "List recent traces")
					.annotate(OpenApi.Description, "Returns compact trace summaries ordered by start time descending. Use /api/traces/{traceId} for the full span tree. Applies default/max limit and lookback bounds."),

				HttpApiEndpoint.get("trace", "/api/traces/:traceId", {
					params: {
						traceId: Schema.String.pipe(Schema.annotateKey({ description: "Full 32-character hex trace ID" })),
					},
					success: TraceResponse,
					error: NotFound,
				})
					.annotate(OpenApi.Summary, "Get a single trace")
					.annotate(OpenApi.Description, "Returns the full trace with all spans ordered by parent-child hierarchy. Returns 404 if the trace ID is not found or has expired."),

				HttpApiEndpoint.get("traceSpans", "/api/traces/:traceId/spans", {
					params: {
						traceId: Schema.String.pipe(Schema.annotateKey({ description: "Full 32-character hex trace ID" })),
					},
					success: SpanList,
				})
					.annotate(OpenApi.Summary, "List spans for a trace")
					.annotate(OpenApi.Description, "Returns the flat list of spans for one trace, preserving trace context on each row. Useful for span-level filtering and sorting without traversing the full tree shape."),

				HttpApiEndpoint.get("span", "/api/spans/:spanId", {
					params: {
						spanId: Schema.String.pipe(Schema.annotateKey({ description: "Full 16-character hex span ID" })),
					},
					success: SpanResponse,
					error: NotFound,
				})
					.annotate(OpenApi.Summary, "Get a single span")
					.annotate(OpenApi.Description, "Returns a span by its ID, including the parent trace ID and root operation name for context. Returns 404 if the span is not found."),
			)
	)

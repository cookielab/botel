import { Context, Effect, Equal, Exit, Fiber, Layer, Option, Schedule, Schema, Semaphore } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { HttpApiClient, HttpApiClientError } from "effect/http-api"
import { AsyncResult } from "effect/reactivity"
import { Query, UiHttpApi } from "effect/ui"
import { BotelHttpApi } from "./api.ts"
import type { AiCallDetail } from "./domain.ts"
import { DEFAULT_RANGE, parseFilters, RANGE_NAMES, RANGES } from "./metrics.ts"
import { OpenApiDocument } from "./openapiDocument.ts"

/** The server has four readers for everyone, so a third request waits here and not there. */
const turns = Semaphore.makeUnsafe(2)

/**
 * Waits for a turn and keeps it until the server answers, also if nobody wants the answer any more. The server finishes
 * each query that it began, so choosing one slow filter after the other would start them all at once.
 */
const inTurn = <A, E, R>(request: Effect.Effect<A, E, R>) =>
	Effect.uninterruptibleMask((restore) =>
		restore(turns.take(1)).pipe(
			Effect.andThen(Effect.forkDetach(Effect.ensuring(request, turns.release(1)))),
			Effect.flatMap((fiber) => restore(Fiber.join(fiber))),
		)
	)

/** After 250 ms, 500 ms, 1 s and 2 s. It gives up sooner if the server needed seconds for each answer. */
const whenBusy = Schedule.exponential("250 millis").pipe(Schedule.while(({ attempt, elapsed }) => attempt <= 4 && elapsed < 8000))

/** What makes a query ask again for what the page already shows. */
const REFRESHES: ReadonlyArray<unknown> = ["interval", "invalidation", "visibility", "connectivity"] satisfies ReadonlyArray<Query.Trigger>

/**
 * Marks a request that only brings the page up to date. A Botel that observes itself doesn't record it, because an open page
 * would add up to a thousand traces an hour. The span of the query knows why it asks.
 */
const markRefresh = (request: HttpClientRequest.HttpClientRequest) =>
	Effect.currentSpan.pipe(
		Effect.map((span) => (REFRESHES.includes(span.attributes.get("trigger")) ? HttpClientRequest.setHeader(request, "x-botel-refresh", "1") : request)),
		Effect.orElseSucceed(() => request),
	)

/** Whether the server says why it won't answer, such as that there is too much to read. Asking again changes nothing. */
export const isRefusal = (error: unknown): error is { readonly error: string } => typeof error === "object" && error !== null && !("_tag" in error) && "error" in error

/** Waits for its turn, and tries again if the server is busy. */
const patient = (client: HttpClient.HttpClient) =>
	client.pipe(
		HttpClient.mapRequestEffect(markRefresh),
		HttpClient.transformResponse(inTurn),
		HttpClient.retryTransient({ retryOn: "response-only", schedule: whenBusy }),
	)

/** Everything that the app asks the server. */
export class BotelClient extends Context.Service<BotelClient, HttpApiClient.ForApi<typeof BotelHttpApi>>()("BotelClient") {
	static readonly layer = Layer.effect(BotelClient, HttpApiClient.make(BotelHttpApi, { transformClient: patient }))
}

/** Without the filters that are not set, which the client would refuse. */
const defined = <K extends string>(filters: Readonly<Partial<Record<K, string | undefined>>>) =>
	Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined)) as { readonly [_ in K]?: string }

/** The server doesn't say whether a call runs. One that does has neither a duration nor an end. */
const mayRun = ({ status, durationMs, finishReason, responseText }: AiCallDetail) =>
	status === "ok" && durationMs === 0 && finishReason === null && responseText === null

const telemetry = { api: BotelHttpApi, client: BotelClient, group: "telemetry", staleTime: "2 seconds" } as const

export class ListServices extends UiHttpApi.QueryService<ListServices>()("ListServices", {
	...telemetry,
	endpoint: "services",
	refetchInterval: "15 seconds",
}) {}

export class ListTraces extends UiHttpApi.QueryService<ListTraces>()("ListTraces", {
	...telemetry,
	endpoint: "traces",
	args: { service: Schema.optional(Schema.String) },
	request: ({ service }) => ({ query: { ...(service === undefined ? {} : { service }), limit: 100, lookback: "1d" } }),
	refetchInterval: "5 seconds",
}) {}

export class GetTrace extends UiHttpApi.QueryService<GetTrace>()("GetTrace", {
	...telemetry,
	endpoint: "trace",
	args: { traceId: Schema.String },
	request: ({ traceId }) => ({ params: { traceId } }),
	// A failed read keeps the last answer, and the trace may run on.
	refetchInterval: (result) => (Option.exists(AsyncResult.value(result), ({ data }) => data.isRunning) ? "5 seconds" : undefined),
}) {}

/** A hundred years, which is the most that the server takes. */
const EVER = "36500d"

/** `running` says whether more logs may come. It is an argument so that they are asked for once more when the trace ends. */
export class ListTraceLogs extends UiHttpApi.QueryService<ListTraceLogs>()("ListTraceLogs", {
	...telemetry,
	endpoint: "traceLogs",
	args: { traceId: Schema.String, running: Schema.Boolean },
	request: ({ traceId }) => ({ params: { traceId }, query: { limit: 200, lookback: EVER } }),
	refetchInterval: (_result, { running }) => (running ? "5 seconds" : undefined),
}) {}

const forErrors = { ...telemetry, endpoint: "errors", refetchInterval: "5 seconds" } as const

const ErrorRange = Schema.Literals(["7d", "all"])
const errorPage = (range?: typeof ErrorRange.Type) => ({ limit: 500, lookback: range === "all" ? EVER : range ?? "1d" })

/** The groups with an error in the last day, in a longer time, or of any age. */
export class ListErrorGroups extends UiHttpApi.QueryService<ListErrorGroups>()("ListErrorGroups", {
	...forErrors,
	args: { service: Schema.optional(Schema.String), range: Schema.optional(ErrorRange) },
	request: ({ service, range }) => ({ query: { ...defined({ service }), ...errorPage(range) } }),
}) {}

/** The services beside a filtered list, from the same page without the filter. */
export class ListErrorServices extends UiHttpApi.QueryService<ListErrorServices>()("ListErrorServices", {
	...forErrors,
	endpoint: "errorServices",
	args: { range: ErrorRange },
	request: ({ range }) => ({ query: errorPage(range) }),
}) {}

/** One group with all of its errors, as a list of one or none. */
export class GetErrorGroup extends UiHttpApi.QueryService<GetErrorGroup>()("GetErrorGroup", {
	...forErrors,
	args: { groupId: Schema.String },
	request: ({ groupId }) => ({ query: { groupId, limit: 1, lookback: EVER } }),
}) {}

export class GetError extends UiHttpApi.QueryService<GetError>()("GetError", {
	...telemetry,
	endpoint: "errorEvent",
	args: { eventId: Schema.String },
	request: ({ eventId }) => ({ params: { eventId } }),
}) {}

/** The error in short, for what is around it: its neighbors, and whether its trace is there. The event itself can have megabytes. */
export class GetErrorLinks extends UiHttpApi.QueryService<GetErrorLinks>()("GetErrorLinks", {
	...telemetry,
	endpoint: "errorBrief",
	args: { eventId: Schema.String },
	request: ({ eventId }) => ({ params: { eventId } }),
	// SDKs send the trace after the error, some only when a page is left. After five minutes it won't come any more.
	refetchInterval: (result) =>
		Option.exists(AsyncResult.value(result), ({ data }) => data.traceId !== null && !data.isTraceStored && AsyncResult.isSuccess(result) && result.timestamp - data.timestamp.getTime() < 300_000) ? "5 seconds" : undefined,
}) {}

/** The errors of a trace. `running` is as for its logs. */
export class ListTraceErrors extends UiHttpApi.QueryService<ListTraceErrors>()("ListTraceErrors", {
	...telemetry,
	endpoint: "errorEvents",
	args: { traceId: Schema.String, running: Schema.Boolean },
	request: ({ traceId }) => ({ query: { traceId, limit: 500, lookback: EVER } }),
	refetchInterval: (_result, { running }) => (running ? "5 seconds" : undefined),
}) {}

const ErrorEvents = UiHttpApi.schemas({ api: BotelHttpApi, group: "telemetry", endpoint: "errorEvents" })

/** The errors of a group, the newest first, 50 at a time. */
export class ListGroupErrors extends Query.InfiniteService<ListGroupErrors>()("ListGroupErrors", {
	args: { groupId: Schema.String },
	page: ErrorEvents.success,
	items: ({ data }) => data,
	key: ({ eventId }) => eventId,
	error: ErrorEvents.error,
	cursor: Schema.String,
	next: ({ meta }) => (meta.truncated ? Option.fromNullOr(meta.nextCursor) : Option.none()),
	staleTime: telemetry.staleTime,
}) {
	static readonly layer = this.toLayer(
		Effect.map(BotelClient, ({ telemetry }) => ({ groupId }, cursor) =>
			HttpApiClientError.wrap(telemetry.errorEvents({ query: { groupId, ...(Option.isSome(cursor) ? { cursor: cursor.value } : {}), limit: 50, lookback: EVER } }))),
	)
}

const Logs = UiHttpApi.schemas({ api: BotelHttpApi, group: "telemetry", endpoint: "logs" })
const decodeLogs = HttpApiClient.decodeResponse(BotelHttpApi, { group: "telemetry", endpoint: "logs" })
const LOG_PAGE = "x-botel-log-page"
const logRequest = { mode: "same-origin", cache: "no-store" } as const

/** The newest logs that match, a hundred at a time. */
export class ListLogs extends Query.InfiniteService<ListLogs>()("ListLogs", {
	args: { service: Schema.optional(Schema.String), severity: Schema.optional(Schema.String), body: Schema.optional(Schema.String) },
	page: Logs.success,
	items: ({ data }) => data,
	key: ({ id }) => id,
	error: Logs.error,
	cursor: Schema.String,
	next: ({ meta }) => (meta.truncated ? Option.fromNullOr(meta.nextCursor) : Option.none()),
	// Older logs stay in place while someone reads them, so only the page knows when to ask again.
	staleTime: "Infinity",
}) {
	static readonly layer = this.toLayer(
		Effect.map(BotelClient, ({ telemetry }) => {
			// A validator lives only as long as its decoded page. The query owns the logs.
			const validators = new WeakMap<typeof Logs.success.Type, string>()
			return (filters, cursor) => HttpApiClientError.wrap(Effect.gen(function* () {
				const query = { ...defined(filters), limit: 100, lookback: "1d" }
				if (Option.isSome(cursor)) return yield* telemetry.logs({ query: { ...query, cursor: cursor.value } })

				const held = Option.getOrUndefined(AsyncResult.value(yield* ListLogs.peek(filters)))
				const current = held?.length === 1 ? held[0] : undefined
				const previous = current && validators.get(current)
				const response = yield* telemetry.logs({ query, responseMode: "response-only" }).pipe(
					Effect.provideService(FetchHttpClient.RequestInit, { ...logRequest, headers: { [LOG_PAGE]: previous ?? "new" } }),
				)
				const page = response.headers[LOG_PAGE]
				if (response.status === 204) {
					if (current && previous && page === previous) return current
					// A proxy may have removed the validator. Ask once for the full page.
					return yield* telemetry.logs({ query }).pipe(Effect.provideService(FetchHttpClient.RequestInit, logRequest))
				}

				const result = yield* decodeLogs(response)
				if (page && /^[0-9a-f]{64}$/.test(page)) validators.set(result, page)
				return result
			}))
		}),
	)
}

export class ListAiCalls extends UiHttpApi.QueryService<ListAiCalls>()("ListAiCalls", {
	...telemetry,
	endpoint: "aiCalls",
	args: { service: Schema.optional(Schema.String), provider: Schema.optional(Schema.String), model: Schema.optional(Schema.String) },
	// The most that the server gives, because it has no cursor for calls, and an agent can have hundreds of tool calls.
	request: (filters) => ({ query: { ...defined(filters), limit: 500, lookback: "1d" } }),
	refetchInterval: "5 seconds",
}) {}

/** The providers or models that were called, for a filter. */
export class ListAiGroups extends UiHttpApi.QueryService<ListAiGroups>()("ListAiGroups", {
	...telemetry,
	endpoint: "aiStats",
	args: { groupBy: Schema.Literals(["provider", "model"]), service: Schema.optional(Schema.String) },
	request: ({ groupBy, service }) => ({ query: { groupBy, agg: "count" as const, ...defined({ service }), limit: 100, lookback: "1d" } }),
	staleTime: "1 minute",
	refetchInterval: "1 minute",
}) {}

export class GetAiCall extends UiHttpApi.QueryService<GetAiCall>()("GetAiCall", {
	...telemetry,
	endpoint: "aiCall",
	args: { spanId: Schema.String },
	request: ({ spanId }) => ({ params: { spanId } }),
	refetchInterval: (result) => (Option.exists(AsyncResult.value(result), ({ data }) => mayRun(data)) ? "5 seconds" : undefined),
}) {}

export class ListMetrics extends UiHttpApi.QueryService<ListMetrics>()("ListMetrics", {
	...telemetry,
	endpoint: "metrics",
	args: { service: Schema.optional(Schema.String) },
	request: (filters) => ({ query: { ...defined(filters), limit: 500, lookback: "1d" } }),
	refetchInterval: "5 seconds",
}) {}

/** Which series of a metric are wanted, as the address has it. */
const seriesArgs = {
	name: Schema.String,
	service: Schema.optional(Schema.String),
	attr: Schema.optional(Schema.Array(Schema.String)),
	range: Schema.optional(Schema.Literals(RANGE_NAMES)),
}
const seriesQuery = ({ name, service, attr = [], range = DEFAULT_RANGE }: Schema.Struct<typeof seriesArgs>["Type"]) => ({
	...(Object.fromEntries(parseFilters(attr).map(({ key, value }) => [`attr.${key}`, value])) as Readonly<Record<`attr.${string}`, string>>),
	name,
	...(service === undefined ? {} : { service }),
	lookback: range,
})

const SIGNALS: ReadonlyArray<unknown> = ["visibility", "connectivity"] satisfies ReadonlyArray<Query.Trigger>

/**
 * Remembers what the server refuses. A tab that is seen again asks for all that failed, which could take one of the
 * server's readers for 8 seconds, so that gets the refusal from here.
 */
const rememberRefusals = () => {
	const refusals = new Map<string, { readonly error: string }>()
	return <A, E, R>(query: object, request: Effect.Effect<A, E, R>) => {
		const text = JSON.stringify(query)
		const ask = request.pipe(
			Effect.onExit((exit) =>
				Effect.sync(() => {
					const error = Option.getOrUndefined(Exit.findErrorOption(exit))
					if (isRefusal(error)) refusals.set(text, error)
					else refusals.delete(text)
				})
			),
		)
		return Effect.flatMap(Effect.option(Effect.currentSpan), (span): Effect.Effect<A, E | { readonly error: string }, R> => {
			const refusal = refusals.get(text)
			return refusal !== undefined && Option.exists(span, ({ attributes }) => SIGNALS.includes(attributes.get("trigger"))) ? Effect.fail(refusal) : ask
		})
	}
}

const MetricAttributes = UiHttpApi.schemas({ api: BotelHttpApi, group: "telemetry", endpoint: "metricAttributes" })

/** The attributes of the series that match, or all values of the one with this `key`. */
export class ListMetricAttributes extends Query.Service<ListMetricAttributes>()("ListMetricAttributes", {
	args: { ...seriesArgs, key: Schema.optional(Schema.String) },
	success: MetricAttributes.success,
	error: MetricAttributes.error,
	staleTime: "1 minute",
	refetchInterval: (result) =>
		Option.exists(AsyncResult.error(result), isRefusal)
			? undefined
			// Nothing has come yet, and the chart will show the first points at once.
			: Option.exists(AsyncResult.value(result), ({ data }) => data.length === 0) ? "10 seconds" : "1 minute",
}) {
	static readonly layer = this.toLayer(
		Effect.map(BotelClient, ({ telemetry }) => {
			const unlessRefused = rememberRefusals()
			return ({ key, ...series }) => {
				const query = { ...seriesQuery(series), ...(key === undefined ? { limit: 1 } : { key, limit: 500 }) }
				return unlessRefused(query, HttpApiClientError.wrap(telemetry.metricAttributes({ query })))
			}
		}),
	)
}

const MetricSeries = UiHttpApi.schemas({ api: BotelHttpApi, group: "telemetry", endpoint: "metricSeries" })

/** A metric over time. */
export class GetMetricSeries extends Query.Service<GetMetricSeries>()("GetMetricSeries", {
	args: { ...seriesArgs, by: Schema.optional(Schema.String) },
	success: MetricSeries.success,
	error: MetricSeries.error,
	staleTime: "2 seconds",
	// What was refused after 8 seconds would be refused again, and what took the database too long would do so again.
	refetchInterval: (result, { range = DEFAULT_RANGE }) =>
		Option.match(AsyncResult.error(result), {
			onNone: () => RANGES[range].refresh,
			onSome: (error) => (isRefusal(error) ? undefined : error.status === 503 ? "1 minute" : RANGES[range].refresh),
		}),
}) {
	static readonly layer = this.toLayer(
		Effect.map(BotelClient, ({ telemetry }) => {
			const unlessRefused = rememberRefusals()
			return ({ by, ...series }) => {
				// More groups than a chart shows, because the server sorts them by their count, and the slowest one can be rare.
				const query = { ...seriesQuery(series), ...(by === undefined ? {} : { groupBy: `attr.${by}` }), step: RANGES[series.range ?? DEFAULT_RANGE].step, limit: 100 }
				return unlessRefused(query, HttpApiClientError.wrap(telemetry.metricSeries({ query }))).pipe(
					// The time window moves with each answer. Hashing and comparing thousands of points costs more than redrawing the chart.
					Effect.map((answer) => ({ ...answer, data: answer.data.map(Equal.byReference) })),
				)
			}
		}),
	)
}

export class GetOpenApi extends Query.Service<GetOpenApi>()("GetOpenApi", {
	success: OpenApiDocument,
	error: Schema.String,
	staleTime: "Infinity",
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const client = HttpClient.filterStatusOk(patient(yield* HttpClient.HttpClient))
			return () =>
				client.get("/openapi.json").pipe(
					Effect.flatMap(HttpClientResponse.schemaBodyJson(OpenApiDocument)),
					Effect.mapError((error) => error.message),
				)
		}),
	)
}

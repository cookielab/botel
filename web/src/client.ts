import { Context, Effect, Fiber, Layer, Option, Schedule, Schema, Semaphore } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { HttpApiClient, HttpApiClientError } from "effect/http-api"
import { AsyncResult } from "effect/reactivity"
import { Query, UiHttpApi } from "effect/ui"
import { BotelHttpApi } from "./api.ts"
import type { AiCallDetail } from "./domain.ts"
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

const Logs = UiHttpApi.schemas({ api: BotelHttpApi, group: "telemetry", endpoint: "logs" })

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
		Effect.map(BotelClient, ({ telemetry }) => (filters, cursor) =>
			HttpApiClientError.wrap(
				telemetry.logs({ query: { ...defined(filters), ...(Option.isSome(cursor) ? { cursor: cursor.value } : {}), limit: 100, lookback: "1d" } }),
			)),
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

import { Schema } from "effect"
import { Route } from "effect/ui"
import { RANGE_NAMES } from "./metrics.ts"

export const AppRoute = Route.union(
	{
		Traces: Route.make("/traces", { search: { service: Schema.optional(Schema.String) } }),
		Trace: Route.make("/trace/:traceId", {
			params: { traceId: Schema.String },
			search: { span: Schema.optional(Schema.String), view: Schema.optional(Schema.Literals(["logs", "errors"])) },
		}),
		Errors: Route.make("/errors", { search: { service: Schema.optional(Schema.String), range: Schema.optional(Schema.Literals(["7d", "all"])) } }),
		ErrorGroup: Route.make("/errors/:groupId", { params: { groupId: Schema.String }, search: { event: Schema.optional(Schema.String) } }),
		Logs: Route.make("/logs", {
			search: { service: Schema.optional(Schema.String), severity: Schema.optional(Schema.String), body: Schema.optional(Schema.String) },
		}),
		Metrics: Route.make("/metrics", {
			search: {
				service: Schema.optional(Schema.String),
				name: Schema.optional(Schema.String),
				/** Each as `filterText` writes it. */
				attr: Schema.optional(Schema.Array(Schema.String)),
				by: Schema.optional(Schema.String),
				show: Schema.optional(Schema.String),
				range: Schema.optional(Schema.Literals(RANGE_NAMES)),
			},
		}),
		AiCalls: Route.make("/ai", {
			search: { service: Schema.optional(Schema.String), provider: Schema.optional(Schema.String), model: Schema.optional(Schema.String), tools: Schema.optional(Schema.Literal("shown")) },
		}),
		AiCall: Route.make("/ai/:spanId", { params: { spanId: Schema.String } }),
		Docs: Route.make("/docs"),
		NotFound: Route.make("/*"),
	},
	Route.redirect("/", () => ({ _tag: "Traces", search: {} })),
)

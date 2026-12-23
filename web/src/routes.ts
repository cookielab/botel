import { Schema } from "effect"
import { Route } from "effect/ui"

export const AppRoute = Route.union(
	{
		Traces: Route.make("/traces", { search: { service: Schema.optional(Schema.String) } }),
		Trace: Route.make("/trace/:traceId", {
			params: { traceId: Schema.String },
			search: { span: Schema.optional(Schema.String), view: Schema.optional(Schema.Literal("logs")) },
		}),
		Logs: Route.make("/logs", {
			search: { service: Schema.optional(Schema.String), severity: Schema.optional(Schema.String), body: Schema.optional(Schema.String) },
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

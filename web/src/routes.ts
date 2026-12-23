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
		Docs: Route.make("/docs"),
		NotFound: Route.make("/*"),
	},
	Route.redirect("/", () => ({ _tag: "Traces", search: {} })),
)

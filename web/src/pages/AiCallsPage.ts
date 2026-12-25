import { Clock, Layer, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { BotelClient, ListAiCalls, ListAiGroups, ListServices } from "../client.ts"
import { ServiceNav } from "../components/ServiceNav.ts"
import { clip, ErrorSign, Loaded, Notice, Refresh, TextButton, visible } from "../components/shared.ts"
import type { AiCallSummary, StatsItem } from "../domain.ts"
import { formatDuration, formatRelativeTime, formatTimestamp, plural } from "../format.ts"
import { previewOf } from "../messages.ts"
import { AppRoute } from "../routes.ts"

const AiCallsPageMessage = UiSchema.TaggedEnum({
	SelectedProvider: { provider: Schema.String },
	SelectedModel: { model: Schema.String },
	ToggledTools: { checked: Schema.Boolean },
	ClickedRefresh: {},
	Ticked: { now: Schema.Number },
})

/** What the two integrations of the AI SDK name the call of a tool. */
const isToolCall = ({ operation }: AiCallSummary) => operation === "toolCall" || operation === "execute_tool"

export const AiCallsPageNoDeps = Html.component({
	name: "AiCallsPage",
	props: Schema.Struct({ route: AppRoute.subset(["AiCalls"]) }),
	/** The time, for how long ago each call started. 0 until the first tick. */
	model: Schema.Struct({ now: Schema.Number }),
	message: AiCallsPageMessage,
	queries: {
		// First, because the requests take turns.
		calls: {
			query: ListAiCalls,
			args: ({ props: { route: { search: { tools: _, ...filters } } } }) => filters,
			// The calls of another filter would mislead.
			dropPrevious: true,
			restore: false,
		},
		services: { query: ListServices, args: () => ({}) },
		providers: { query: ListAiGroups, args: ({ props }) => ({ groupBy: "provider" as const, service: props.route.search.service }) },
		models: { query: ListAiGroups, args: ({ props }) => ({ groupBy: "model" as const, service: props.route.search.service }) },
	},
}).make({
	init: () => ({ now: 0 }),
	update: ($, message) => {
		const show = (search: Partial<typeof $.props.route.search>) =>
			$.run(Router.patchSearch(AppRoute, $.props.route, search, { history: "push" }).pipe(Command.asNoop))
		return AiCallsPageMessage.match(message, {
			SelectedProvider: ({ provider }) => show({ provider: provider || undefined }),
			SelectedModel: ({ model }) => show({ model: model || undefined }),
			ToggledTools: ({ checked }) => show({ tools: checked ? "shown" : undefined }),
			ClickedRefresh: () => $.run(Refresh.make()),
			Ticked: ({ now }) => ({ now }),
		})
	},
	subscriptions: () => [
		Subscription.make("clock", Stream.tick("1 second").pipe(Stream.mapEffect(() => Clock.currentTimeMillis), Stream.map((now) => AiCallsPageMessage.Ticked({ now })))),
	],
	head: ({ props }) => [Head.title(props.route.search.service === undefined ? "AI calls" : `AI calls of ${clip(props.route.search.service)}`)],
	view: (h, { now }) => {
		const { search } = h.props.route
		const { service, provider, model, tools } = search

		const filter = <E>(label: string, all: string, selected: string | undefined, result: AsyncResult.AsyncResult<{ readonly data: ReadonlyArray<StatsItem> }, E>, choose: (value: string) => typeof AiCallsPageMessage.Type) => {
			// Tool calls have none, which the server calls unknown.
			const groups = AsyncResult.getOrElse(result, () => ({ data: [] as ReadonlyArray<StatsItem> })).data.map(({ group }) => group).filter((group) => group !== "unknown")
			const options = selected === undefined || groups.includes(selected) ? groups : [selected, ...groups]
			return h.label.class("flex min-w-0 items-center gap-2 text-ink-2").children(
				label,
				h.select.class("max-w-56 min-w-0 rounded border border-line bg-panel px-2 py-1 text-ink").value(selected ?? "").on("change", ({ value }) => choose(value)).children(
					h.option.attr("value", "").children(all),
					options.map((name) => h.option.key(name).attr("value", name).children(clip(name))),
				),
			)
		}

		const table = (calls: ReadonlyArray<AiCallSummary>) => {
			const head = "sticky top-0 z-10 h-9 border-b border-line bg-page px-2 text-left font-normal text-ink-3"
			const cell = "border-b border-line/50 px-2 py-2 align-top"
			const tokens = (count: number | null) => (count === null ? h.span.attr("aria-label", "unknown").class("text-ink-3").children("–") : count.toLocaleString("en-US"))
			return h.table.class("w-full table-fixed border-separate border-spacing-0").children(
				h.caption.class("sr-only").children("The newest calls to language models. Each row links to its call, or for a tool call to its span"),
				h.thead(h.tr(
					h.th.attr("scope", "col").class(head, "pl-4 md:pl-6").children("Call"),
					h.th.attr("scope", "col").class(head, "hidden w-48 lg:table-cell").children("Model"),
					h.th.attr("scope", "col").class(head, "w-20 pr-4 text-right sm:pr-2").children("Duration"),
					h.th.attr("scope", "col").class(head, "hidden w-24 text-right sm:table-cell").children("Tokens in"),
					h.th.attr("scope", "col").class(head, "hidden w-24 text-right sm:table-cell").children("Tokens out"),
					h.th.attr("scope", "col").class(head, "hidden w-24 pr-4 text-right sm:table-cell md:pr-6").children("Started"),
				)),
				h.tbody(calls.map((call) => {
					const startedAt = new Date(call.startedAt)
					const ago = now === 0 ? formatTimestamp(startedAt) : formatRelativeTime(startedAt, now)
					const name = clip(call.functionId ?? call.operation)
					return h.tr.key(`${call.traceId} ${call.spanId}`).class("relative hover:bg-raised/50 has-focus-visible:bg-raised").children(
						h.td.class(cell, "pl-4 md:pl-6").children(
							h.div.class("flex items-center gap-2").children(
								call.status === "error" && ErrorSign(h),
								// The link covers the whole row.
								h.a.attr("href", isToolCall(call) ? AppRoute.Trace.href({ params: { traceId: call.traceId }, search: { span: call.spanId } }) : AppRoute.AiCall.href({ params: { spanId: call.spanId } })).attr("title", name)
									.class("truncate font-medium after:absolute after:inset-0").children(name),
								call.functionId !== null && h.span.class("max-w-1/2 shrink-0 truncate text-ink-3").children(clip(call.operation)),
								call.toolCallCount > 0 && h.span.class("shrink-0 text-ink-3").children(plural(call.toolCallCount, "tool call")),
							),
							call.promptPreview !== null && h.p.class("truncate text-ink-2").children(visible(previewOf(call.promptPreview))),
							call.responsePreview !== null && h.p.class("truncate").children(visible(call.responsePreview)),
							h.p.class("flex gap-3 text-xs text-ink-3 lg:hidden").children(
								call.model !== null && h.span.class("truncate").children(clip(call.model)),
								call.usage.inputTokens !== null && h.span.class("shrink-0 sm:hidden").children(
									`${call.usage.inputTokens.toLocaleString("en-US")} in`,
									call.usage.outputTokens !== null && `, ${call.usage.outputTokens.toLocaleString("en-US")} out`,
								),
								h.span.class("shrink-0 sm:hidden").children(ago),
							),
						),
						h.td.class(cell, "hidden lg:table-cell").children(
							h.div.class("truncate").children(clip(call.model ?? "")),
							h.div.class("truncate text-xs text-ink-3").children(clip(call.provider ?? "")),
						),
						h.td.class(cell, "pr-4 text-right tabular-nums sm:pr-2").children(formatDuration(call.durationMs)),
						h.td.class(cell, "hidden text-right text-ink-2 tabular-nums sm:table-cell").children(tokens(call.usage.inputTokens)),
						h.td.class(cell, "hidden text-right text-ink-2 tabular-nums sm:table-cell").children(tokens(call.usage.outputTokens)),
						h.td.class(cell, "hidden pr-4 text-right whitespace-nowrap text-ink-2 tabular-nums sm:table-cell md:pr-6").children(
							h.time.attrs({ datetime: call.startedAt, title: startedAt.toString() }).children(ago),
						),
					)
				})),
			)
		}

		/** An agent can have hundreds of tool calls, which would hide everything else. Its page lists them. */
		const shown = (all: ReadonlyArray<AiCallSummary>) => {
			const calls = all.filter((call) => !isToolCall(call))
			return tools === "shown" || calls.length === 0 ? all : calls
		}
		const count = ({ data, meta }: { readonly data: ReadonlyArray<AiCallSummary>; readonly meta: { readonly truncated: boolean } }) => {
			const toolCalls = data.filter(isToolCall).length
			const counts = `${plural(data.length - toolCalls, "call")}${toolCalls > 0 ? ` and ${plural(toolCalls, "tool call")}` : ""}`
			return meta.truncated ? `The newest ${counts}` : `${counts} in 24 hours`
		}

		return h.div.class("flex flex-1 flex-col md:flex-row").children(
			ServiceNav(h, { services: h.queries.services, selected: service, hrefOf: (service) => AppRoute.AiCalls.href({ search: { ...search, service } }) }),
			h.section.class("min-w-0 flex-1").children(
				h.div.class("flex min-h-12 items-center gap-4 px-4 py-2 md:px-6").children(
					h.h1.class("max-w-1/2 shrink-0 truncate text-base font-medium").children(clip(service ?? "All services")),
					AsyncResult.isSuccess(h.queries.calls) &&
						h.p.attr("role", "status").class("min-w-0 text-ink-3").children(count(h.queries.calls.value)),
					h.div.class("ml-auto").children(TextButton(h).on("click", AiCallsPageMessage.ClickedRefresh()).children("Refresh")),
				),
				h.div.class("flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-line px-4 pb-3 md:px-6").children(
					filter("Provider", "All providers", provider, h.queries.providers, (provider) => AiCallsPageMessage.SelectedProvider({ provider })),
					filter("Model", "All models", model, h.queries.models, (model) => AiCallsPageMessage.SelectedModel({ model })),
					h.label.class("flex items-center gap-2 py-1 text-ink-2").children(
						h.input.attr("type", "checkbox").class("size-4 accent-teal").checked(tools === "shown").on("change", ({ checked }) => AiCallsPageMessage.ToggledTools({ checked })),
						"Tool calls",
					),
				),
				Loaded(h, h.queries.calls, {
					what: "the AI calls",
					retry: AiCallsPageMessage.ClickedRefresh(),
					children: ({ data }) =>
						data.length > 0
							? table(shown(data))
							: service === undefined && provider === undefined && model === undefined
							? Notice(h, {
								title: "No AI calls yet",
								children: [
									h.p("Botel shows the calls to language models of the last 24 hours. The AI SDK sends them if its telemetry is on, with an OpenTelemetry exporter for OTLP over HTTP and the path ", h.code("/v1/traces"), " of this address."),
									h.p(h.a.attr("href", AppRoute.Docs.href()).class("text-teal underline").children("Read the API reference")),
								],
							})
							: Notice(h, {
								title: "No AI calls match",
								children: [
									h.p("There are none in the last 24 hours."),
									h.p(h.a.attr("href", AppRoute.AiCalls.href()).class("text-teal underline").children("Show all AI calls")),
								],
							}),
				}),
			),
		)
	},
})

export const AiCallsPage = AiCallsPageNoDeps.pipe(
	Component.provide(Layer.mergeAll(ListServices.layer, ListAiCalls.layer, ListAiGroups.layer).pipe(Layer.provide(BotelClient.layer), Layer.merge(Refresh.layer))),
)

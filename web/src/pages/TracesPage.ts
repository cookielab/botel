import { Clock, Effect, Layer, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { BotelClient, ListServices, ListTraces } from "../client.ts"
import { clip, ErrorSign, Loaded, Notice, Refresh, RunningSign, TextButton } from "../components/shared.ts"
import type { TraceSummaryItem } from "../domain.ts"
import { formatDuration, formatRelativeTime, formatTimestamp, plural } from "../format.ts"
import { AppRoute } from "../routes.ts"

const TracesPageMessage = UiSchema.TaggedEnum({ ClickedRefresh: {}, Ticked: { now: Schema.Number } })

/** Where a duration is on the scale. Botel stores times in milliseconds, so everything shorter is at the start. */
const powerOf = (ms: number) => Math.log10(Math.max(ms, 1))

/** Powers of ten that hold all durations: the ends of the scale in the head of the table. */
const scaleOf = (traces: ReadonlyArray<TraceSummaryItem>) => {
	const powers = traces.map(({ durationMs }) => powerOf(durationMs))
	const low = Math.floor(Math.min(...powers))
	return { low, high: Math.max(low + 1, Math.ceil(Math.max(...powers))) }
}
const SCALE_LABELS = ["1ms", "10ms", "0.1s", "1s", "10s", "100s"]

export const TracesPageNoDeps = Html.component({
	name: "TracesPage",
	props: Schema.Struct({ route: AppRoute.subset(["Traces"]) }),
	/** The time, for how long ago each trace started. 0 until the first tick. */
	model: Schema.Struct({ now: Schema.Number }),
	message: TracesPageMessage,
	queries: {
		services: { query: ListServices, args: () => ({}) },
		traces: {
			query: ListTraces,
			args: ({ props }) => ({ service: props.route.search.service }),
			// The rows of another service would mislead.
			dropPrevious: true,
		},
	},
}).make({
	init: () => ({ now: 0 }),
	update: {
		ClickedRefresh: ($) => $.run(Refresh.make()),
		Ticked: (_, { now }) => ({ now }),
	},
	subscriptions: () => [
		Subscription.make("clock", Stream.tick("1 second").pipe(Stream.mapEffect(() => Clock.currentTimeMillis), Stream.map((now) => TracesPageMessage.Ticked({ now })))),
	],
	head: ({ props }) => [Head.title(props.route.search.service === undefined ? "Traces" : `Traces of ${clip(props.route.search.service)}`)],
	view: (h, { now }) => {
		const { service } = h.props.route.search
		const listed = AsyncResult.getOrElse(h.queries.services, () => ({ data: [] as ReadonlyArray<string> })).data
		const services = service === undefined || listed.includes(service) ? listed : [service, ...listed]

		const serviceLink = (name: string | undefined) =>
			h.li.key(name ?? "").class("shrink-0").children(
				h.a.attr("href", AppRoute.Traces.href({ search: { service: name } }))
					.attr("aria-current", name === service ? "true" : undefined)
					.class("block max-w-56 truncate rounded px-2 py-1.5", name === service ? "bg-raised font-medium text-ink" : "text-ink-2 hover:bg-raised/50 hover:text-ink")
					.children(clip(name ?? "All services")),
			)

		const table = (traces: ReadonlyArray<TraceSummaryItem>) => {
			const { low, high } = scaleOf(traces)
			const place = (power: number) => `${(((power - low) / (high - low)) * 100).toFixed(2)}%`
			const head = "sticky top-0 z-10 h-9 border-b border-line bg-page px-2 text-left font-normal text-ink-3"
			return h.table.class("w-full table-fixed border-separate border-spacing-0").children(
				h.caption.class("sr-only").children("The newest traces. Each row links to its trace"),
				h.thead(h.tr(
					h.th.attr("scope", "col").class(head, "pl-4 md:pl-6").children("Operation"),
					h.th.attr("scope", "col").class(head, "hidden w-44 md:table-cell").children("Service"),
					h.th.attr("scope", "col").class(head, "w-20 text-right").children("Duration"),
					h.th.attr("scope", "col").class(head, "hidden w-56 lg:table-cell").children(
						h.span.class("sr-only").children("Duration on a scale"),
						h.span.attr("aria-hidden", "true").class("relative mx-3 block h-9").children(
							Array.from({ length: high - low + 1 }, (_, index) =>
								h.span.key(`${index}`).class("absolute bottom-0 h-2 border-l border-ink-3").style({ left: place(low + index) }).children(
									h.span.class("absolute bottom-2 -translate-x-1/2 text-xs whitespace-nowrap").children(SCALE_LABELS[low + index] ?? `${10 ** (low + index - 3)}s`),
								)),
						),
					),
					h.th.attr("scope", "col").class(head, "hidden w-16 text-right sm:table-cell").children("Spans"),
					h.th.attr("scope", "col").class(head, "w-16 pr-4 text-right sm:pr-2").children("Errors"),
					h.th.attr("scope", "col").class(head, "hidden w-24 pr-4 text-right sm:table-cell md:pr-6").children("Started"),
				)),
				h.tbody(traces.map((trace) => {
					const cell = "h-9 border-b border-line/50 px-2"
					const ago = now === 0 ? formatTimestamp(trace.startedAt) : formatRelativeTime(trace.startedAt, now)
					return h.tr.key(trace.traceId).class("relative hover:bg-raised/50 has-focus-visible:bg-raised").children(
						h.td.class(cell, "py-1 pl-4 md:pl-6").children(
							h.div.class("flex items-center gap-2").children(
								trace.errorCount > 0 && ErrorSign(h),
								// The link covers the whole row.
								h.a.attr("href", AppRoute.Trace.href({ params: { traceId: trace.traceId } }))
									.attr("title", clip(trace.rootOperationName))
									.class("truncate after:absolute after:inset-0").children(clip(trace.rootOperationName)),
								trace.isRunning && RunningSign(h),
							),
							h.div.class("flex gap-3 text-xs text-ink-3 md:hidden").children(
								h.span.class("truncate").children(clip(trace.serviceName)),
								h.span.class("shrink-0 sm:hidden").children(ago),
							),
						),
						h.td.class(cell, "hidden truncate text-ink-2 md:table-cell").children(clip(trace.serviceName)),
						h.td.class(cell, "text-right tabular-nums").children(formatDuration(trace.durationMs)),
						h.td.class(cell, "hidden lg:table-cell").attr("aria-hidden", "true").children(
							h.span.class("relative mx-3 block h-9").children(
								h.span.class("absolute inset-y-2.5 w-[3px] -translate-x-1/2", trace.errorCount > 0 ? "bg-error" : "bg-teal")
									.style({ left: place(powerOf(trace.durationMs)) }),
							),
						),
						h.td.class(cell, "hidden text-right text-ink-2 tabular-nums sm:table-cell").children(trace.spanCount.toLocaleString("en-US")),
						h.td.class(cell, "pr-4 text-right tabular-nums sm:pr-2", trace.errorCount > 0 ? "font-medium text-error" : "text-ink-3").children(trace.errorCount.toLocaleString("en-US")),
						h.td.class(cell, "hidden pr-4 text-right whitespace-nowrap text-ink-2 tabular-nums sm:table-cell md:pr-6").children(
							h.time.attrs({ datetime: trace.startedAt.toISOString(), title: trace.startedAt.toString() }).children(ago),
						),
					)
				})),
			)
		}

		return h.div.class("flex flex-1 flex-col md:flex-row").children(
			h.nav.attr("aria-label", "Services").class("shrink-0 border-b border-line md:w-52 md:border-r md:border-b-0").children(
				h.ul.class("flex gap-0.5 overflow-x-auto p-2 md:sticky md:top-0 md:max-h-dvh md:flex-col md:overflow-y-auto").children([undefined, ...services].map(serviceLink)),
			),
			h.section.class("min-w-0 flex-1").children(
				h.div.class("flex min-h-12 items-center gap-4 px-4 py-2 md:px-6").children(
					h.h1.class("truncate text-base font-medium").children(clip(service ?? "All services")),
					AsyncResult.isSuccess(h.queries.traces) &&
						h.p.class("shrink-0 text-ink-3").children(
							h.queries.traces.value.meta.truncated
								? `The newest ${plural(h.queries.traces.value.data.length, "trace")}`
								: `${plural(h.queries.traces.value.data.length, "trace")} in 24 hours`,
						),
					h.div.class("ml-auto").children(TextButton(h).on("click", TracesPageMessage.ClickedRefresh()).children("Refresh")),
				),
				Loaded(h, h.queries.traces, {
					what: "the traces",
					retry: TracesPageMessage.ClickedRefresh(),
					children: ({ data }) =>
						data.length > 0
							? table(data)
							: service === undefined
							? Notice(h, {
								title: "No traces yet",
								children: [
									h.p("Botel shows the traces of the last 24 hours. Send some with an OpenTelemetry exporter for OTLP over HTTP, as JSON or protobuf, to the path ", h.code("/v1/traces"), " of this address. They appear here on their own."),
									h.p(h.a.attr("href", AppRoute.Docs.href()).class("text-teal underline").children("Read the API reference")),
								],
							})
							: Notice(h, {
								title: `No traces of ${clip(service)}`,
								children: [
									h.p("The service has started none in the last 24 hours."),
									h.p(h.a.attr("href", AppRoute.Traces.href()).class("text-teal underline").children("Show all services")),
								],
							}),
				}),
			),
		)
	},
})

export const TracesPage = TracesPageNoDeps.pipe(
	Component.provide(Layer.mergeAll(ListServices.layer, ListTraces.layer).pipe(Layer.provide(BotelClient.layer), Layer.merge(Refresh.layer))),
)

import { Clock, Effect, Layer, Option, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Query, Router, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { BotelClient, ListLogs, ListServices } from "../client.ts"
import { ServiceNav } from "../components/ServiceNav.ts"
import { Attributes, Chevron, clip, explain, Loaded, LongText, Notice, Refresh, RefreshLogs, Severity, TextButton } from "../components/shared.ts"
import type { LogItem } from "../domain.ts"
import { formatDay, formatTimestamp, plural } from "../format.ts"
import { AppRoute } from "../routes.ts"

const LogsPageMessage = UiSchema.TaggedEnum({
	UpdatedText: { text: Schema.String },
	SubmittedText: {},
	/** The text in the address changed, also with Back. */
	ChangedText: { text: Schema.String },
	ClickedLog: { id: Schema.String },
	ClickedMore: {},
	/** It is time for newer logs. */
	Waited: {},
	ClickedRefresh: {},
})

/** Until somebody sees the page. */
const seen = Effect.flatMap(Query.Visibility, (visibility) =>
	Effect.callback<void>((resume) => {
		if (visibility.get()) return resume(Effect.void)
		const unsubscribe = visibility.subscribe((isVisible) => {
			if (!isVisible) return
			unsubscribe()
			resume(Effect.void)
		})
		return Effect.sync(unsubscribe)
	}))

/** Waits until the answer from the time `at` is `pause` old, or for a `pause` if there is none, and then as long between two rounds. */
const rounds = ([at, pause]: readonly [at: number | null, pause: number]) =>
	Stream.fromEffect(Effect.flatMap(Clock.currentTimeMillis, (now) => Effect.sleep(at === null ? pause : Math.max(0, at + pause - now)))).pipe(
		Stream.concat(Stream.tick(pause).pipe(Stream.drop(1))),
		Stream.mapEffect(() => seen),
		Stream.map(() => LogsPageMessage.Waited()),
	)

const SEVERITIES = ["FATAL", "ERROR", "WARN", "INFO", "DEBUG", "TRACE"]

// The search draft changes on every keystroke. Only the results and expanded rows affect the table body.
const LogRows = (h: Html.H<typeof LogsPageMessage.Type>, items: ReadonlyArray<LogItem>, open: ReadonlySet<string>) =>
	h.tbody(
		items.map((log, index) => {
			const previous = items[index - 1]
			const cell = "border-b border-line/50 px-2 py-1.5 align-top"
			const isOpen = open.has(log.id)
			const day = formatDay(log.timestamp)
			const fact = (name: string, value: string | null) =>
				value !== null && h.div.key(name).class("flex min-w-0 gap-1.5").children(h.dt.class("shrink-0 text-ink-3").children(name), h.dd.class("min-w-0 wrap-anywhere").children(clip(value)))
			const traceLink = log.traceId !== null &&
				h.a.attr("href", AppRoute.Trace.href({ params: { traceId: log.traceId }, search: { span: log.spanId ?? undefined } })).class("text-teal hover:underline").children("Trace")
			return h.tr.key(log.id).class(isOpen && "bg-raised/50").children(
				h.td.class(cell, "pl-2 text-ink-3 tabular-nums md:pl-4").children(
					// Only where another day begins, because the last 24 hours have two at most.
					(previous === undefined || formatDay(previous.timestamp) !== day) && h.div.class("pl-3.5 text-xs text-ink-3").children(day),
					h.button.attrs({ type: "button", "aria-expanded": `${isOpen}`, "aria-label": `${formatTimestamp(log.timestamp)}, details` })
						.class("flex items-center gap-1.5 rounded-sm hover:text-ink").on("click", LogsPageMessage.ClickedLog({ id: log.id }))
						.children(Chevron(h, isOpen), formatTimestamp(log.timestamp)),
				),
				h.td.class(cell).children(h.span.class("block max-w-16 truncate").children(Severity(h, clip(log.severityText)))),
				h.td.class(cell, "hidden truncate text-ink-2 md:table-cell").attr("title", clip(log.serviceName)).children(clip(log.serviceName)),
				h.td.class(cell, "whitespace-pre-wrap wrap-anywhere").children(
					h.div(LongText(h, log.body)),
					h.div.class("flex gap-4 md:hidden").children(h.span.class("truncate text-ink-3").children(clip(log.serviceName)), h.span.class("sm:hidden").children(traceLink)),
					isOpen && h.div.class("my-2 border-l-2 border-line pl-3").children(
						h.dl.class("mb-2 flex flex-wrap gap-x-5 gap-y-0.5").children(
							fact("Scope", log.scopeName),
							fact("Trace ID", log.traceId),
							fact("Span ID", log.spanId),
						),
						Attributes(h, log.attributes),
					),
				),
				h.td.class(cell, "hidden pr-4 text-right sm:table-cell md:pr-6").children(traceLink),
			)
		}),
	)

const LogsPageNoDeps = Html.component({
	name: "LogsPage",
	props: Schema.Struct({ route: AppRoute.subset(["Logs"]) }),
	model: Schema.Struct({
		/** What is typed. It is searched on Enter, because each search can take the server a second. */
		text: Schema.String,
		/** The logs whose attributes are shown. */
		open: Schema.ReadonlySet(Schema.String),
	}),
	message: LogsPageMessage,
	// What is typed belongs to no step back. The address has the text that was searched for.
	restore: (model, { route }) => ({ ...model, text: route.search.body ?? "" }),
	queries: {
		// First, because the requests take turns.
		logs: {
			query: ListLogs,
			args: ({ props }) => props.route.search,
			// The logs of another filter would mislead.
			dropPrevious: true,
			// The browser keeps little for each step back.
			restore: false,
		},
		services: { query: ListServices, args: () => ({}) },
	},
}).make({
	init: ($) => ({ text: $.props.route.search.body ?? "", open: new Set<string>() }),
	onPropsChange: ({ route }, previous) => (route.search.body === previous.route.search.body ? undefined : LogsPageMessage.ChangedText({ text: route.search.body ?? "" })),
	update: ($, message) => {
		const search = (body: string) => Router.patchSearch(AppRoute, $.props.route, { body: body.trim() || undefined }, { history: "push" }).pipe(Command.asNoop)
		return LogsPageMessage.match(message, {
			// The button in the field empties it, which should bring the other logs back.
			UpdatedText: ({ text }) => (text === "" && $.props.route.search.body !== undefined ? $.evolve({ text }).run(search("")) : $.evolve({ text })),
			SubmittedText: () => $.run(search($.model.text)),
			ChangedText: ({ text }) => $.evolve({ text }),
			ClickedLog: ({ id }) => $.evolve({ open: (all) => (all.has(id) ? new Set([...all].filter((other) => other !== id)) : new Set([...all, id])) }),
			ClickedMore: () => $.loadMore("logs"),
			Waited: () => $.run(RefreshLogs.make($.props.route.search)),
			ClickedRefresh: () => $.reset("logs").run(Refresh.make()),
		})
	},
	subscriptions: ({ props, queries: { logs } }) => {
		const isLoading = logs.waiting || Option.exists(AsyncResult.value(logs), ({ more }) => more._tag === "Loading")
		const hasOlder = Option.exists(AsyncResult.value(logs), ({ pages }) => pages.length > 1)
		// Older logs stay in place while someone reads them. A text can take the server a second or more to find.
		const pause = props.route.search.body === undefined ? 5000 : 15_000
		return [!isLoading && !hasOlder && Subscription.make("rounds", [AsyncResult.isSuccess(logs) ? logs.timestamp : null, pause], rounds)]
	},
	head: ({ props }) => [Head.title(props.route.search.service === undefined ? "Logs" : `Logs of ${clip(props.route.search.service)}`)],
	view: (h, { text, open }) => {
		const { search } = h.props.route
		const { service, severity, body } = search
		const severities = severity === undefined || SEVERITIES.includes(severity.toUpperCase()) ? SEVERITIES : [severity, ...SEVERITIES]

		const severityLink = (name: string | undefined) => {
			const isSelected = name?.toUpperCase() === severity?.toUpperCase()
			return h.li.key(name ?? "").children(
				h.a.attr("href", AppRoute.Logs.href({ search: { ...search, severity: name } }))
					.attr("aria-current", isSelected ? "true" : undefined)
					.class("block max-w-32 truncate rounded px-1.5 py-1 md:px-2", isSelected ? "bg-raised font-medium text-ink" : "text-ink-2 hover:bg-raised/50 hover:text-ink")
					.children(clip(name ?? "All levels")),
			)
		}

		const list = ({ items, more }: { readonly items: ReadonlyArray<LogItem>; readonly more: Component.InfiniteData<typeof ListLogs>["more"] }) => {
			const head = "sticky top-0 z-10 h-9 border-b border-line bg-page px-2 text-left font-normal text-ink-3"
			return h.div(
				// Keep edits in the search field from repainting the table. An opaque background preserves text smoothing.
				h.table.class("isolate w-full table-fixed border-separate border-spacing-0 bg-page").children(
					h.caption.class("sr-only").children("The newest logs"),
					h.thead(h.tr(
						h.th.attr("scope", "col").class(head, "w-28 pl-5.5 md:w-32 md:pl-7.5").children("Time"),
						h.th.attr("scope", "col").class(head, "w-16").children("Level"),
						h.th.attr("scope", "col").class(head, "hidden w-36 md:table-cell").children("Service"),
						h.th.attr("scope", "col").class(head).children("Message"),
						h.th.attr("scope", "col").class(head, "hidden w-20 sm:table-cell").children(h.span.class("sr-only").children("Trace")),
					)),
					h.lazy(LogRows, items, open),
				),
				h.div.class("flex flex-wrap items-center gap-4 px-4 py-4 text-ink-2 md:px-6").children(
					more._tag === "End"
						? h.p("These are all logs of the last 24 hours that match.")
						// It stays enabled while it loads, or it would lose the focus.
						: TextButton(h).attr("aria-disabled", more._tag === "Loading" ? "true" : undefined).on("click", LogsPageMessage.ClickedMore()).children(more._tag === "Loading" ? "Loading…" : "Load more"),
					more._tag === "Failed" && h.p.attr("role", "alert").class("text-warning").children(`Can't load more logs. ${explain(more.error)}`),
				),
			)
		}

		const nothing = () =>
			service === undefined && severity === undefined && body === undefined
				? Notice(h, {
					title: "No logs yet",
					children: [
						h.p("Botel shows the logs of the last 24 hours. Send some with an OpenTelemetry exporter for OTLP over HTTP, as JSON or protobuf, to the path ", h.code("/v1/logs"), " of this address. They appear here on their own."),
						h.p(h.a.attr("href", AppRoute.Docs.href()).class("text-teal underline").children("Read the API reference")),
					],
				})
				: Notice(h, {
					title: "No logs match",
					children: [
						h.p("There are none in the last 24 hours. A search finds words by their beginning, in any order."),
						h.p(h.a.attr("href", AppRoute.Logs.href()).class("text-teal underline").children("Show all logs")),
					],
				})

		return h.div.class("flex flex-1 flex-col md:flex-row").children(
			ServiceNav(h, { services: h.queries.services, selected: service, hrefOf: (service) => AppRoute.Logs.href({ search: { ...search, service } }) }),
			h.section.class("min-w-0 flex-1").children(
				h.div.class("flex min-h-12 items-center gap-4 px-4 py-2 md:px-6").children(
					h.h1.class("truncate text-base font-medium").children(clip(service ?? "All services")),
					AsyncResult.isSuccess(h.queries.logs) &&
						h.p.attr("role", "status").class("shrink-0 text-ink-3").children(
							h.queries.logs.value.more._tag === "End" ? plural(h.queries.logs.value.items.length, "log") : `The newest ${plural(h.queries.logs.value.items.length, "log")}`,
						),
					h.div.class("ml-auto").children(TextButton(h).on("click", LogsPageMessage.ClickedRefresh()).children("Refresh")),
				),
				h.div.class("flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 pb-3 md:px-6").children(
					h.form.attr("role", "search").class("flex min-w-0 flex-1 basis-72 gap-2").on("submit", LogsPageMessage.SubmittedText()).children(
						h.input.attrs({ type: "search", "aria-label": "Words in the message", placeholder: "Words in the message" })
							.class("min-w-0 flex-1 rounded border border-line bg-panel px-2.5 py-1 placeholder:text-ink-3")
							.value(text).on("input", ({ value }) => LogsPageMessage.UpdatedText({ text: value })),
						TextButton(h).attr("type", "submit").children("Search"),
					),
					h.nav.attr("aria-label", "Levels").children(h.ul.class("flex flex-wrap max-md:-mx-1.5").children([undefined, ...severities].map(severityLink))),
				),
				Loaded(h, h.queries.logs, {
					what: "the logs",
					retry: LogsPageMessage.ClickedRefresh(),
					children: (logs) => (logs.items.length > 0 ? list(logs) : nothing()),
				}),
			),
		)
	},
})

export const LogsPage = LogsPageNoDeps.pipe(
	Component.provide(Layer.mergeAll(ListServices.layer, ListLogs.layer).pipe(Layer.provide(BotelClient.layer), Layer.merge(Layer.merge(Refresh.layer, RefreshLogs.layer)))),
)

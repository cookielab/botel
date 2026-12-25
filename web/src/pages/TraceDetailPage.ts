import { Effect, Layer, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { Tabs } from "effect/ui/kit"
import { BotelClient, GetTrace, ListTraceErrors, ListTraceLogs } from "../client.ts"
import { SpanDetail } from "../components/SpanDetail.ts"
import { clip, ErrorLink, isNotFound, Loaded, LongText, Notice, PageOrigin, Refresh, RunningSign, Severity, TextButton, Unhandled } from "../components/shared.ts"
import { outlineOf, serviceColor, Waterfall, WATERFALL_ID } from "../components/Waterfall.ts"
import type { ErrorEventItem, LogItem, TraceItem } from "../domain.ts"
import { formatDuration, formatTimestamp } from "../format.ts"
import { AppRoute } from "../routes.ts"

const TraceDetailMessage = UiSchema.TaggedEnum({
	SelectedSpan: { spanId: Schema.String },
	/** With the button or with Escape. */
	RequestedClose: {},
	SelectedTab: { value: Schema.String },
	ClickedRefresh: {},
})

/** Gives the keys back to the waterfall when the button that had the focus goes. */
export const FocusWaterfall = Command.make("FocusWaterfall", {}, () => Effect.sync(() => globalThis.document?.getElementById(WATERFALL_ID)?.focus()))

export const TraceDetailPageNoDeps = Html.component({
	name: "TraceDetailPage",
	props: Schema.Struct({ route: AppRoute.subset(["Trace"]) }),
	model: Schema.Struct({}),
	message: TraceDetailMessage,
	queries: {
		trace: { query: GetTrace, args: ({ props }) => ({ traceId: props.route.params.traceId }) },
		logs: {
			query: ListTraceLogs,
			args: ({ props, queries }) =>
				Option.match(AsyncResult.value(queries.trace), {
					onNone: () => undefined,
					onSome: ({ data }) => ({ traceId: props.route.params.traceId, running: data.isRunning }),
				}),
		},
		errors: {
			query: ListTraceErrors,
			args: ({ props, queries }) =>
				Option.match(AsyncResult.value(queries.trace), {
					onNone: () => undefined,
					onSome: ({ data }) => ({ traceId: props.route.params.traceId, running: data.isRunning }),
				}),
		},
	},
}).make({
	init: () => ({}),
	update: ($, message) => {
		const show = (search: { readonly span?: string | undefined; readonly view?: "logs" | "errors" | undefined }) =>
			$.run(Router.patchSearch(AppRoute, $.props.route, search).pipe(Command.asNoop))
		return TraceDetailMessage.match(message, {
			SelectedSpan: ({ spanId }) => show({ span: spanId }),
			RequestedClose: () => show({ span: undefined }).run(FocusWaterfall.make().pipe(Command.asNoop)),
			SelectedTab: ({ value }) => show({ view: value === "logs" || value === "errors" ? value : undefined }),
			ClickedRefresh: () => $.run(Refresh.make()),
		})
	},
	subscriptions: ({ props }) => [
		props.route.search.span !== undefined && HtmlSubscription.shortcuts([{ key: "Escape", message: TraceDetailMessage.RequestedClose() }]),
	],
	head: ({ props, queries }) => [
		Head.title(Option.match(AsyncResult.value(queries.trace), { onNone: () => `Trace ${props.route.params.traceId}`, onSome: ({ data }) => clip(data.rootOperationName) })),
	],
	view: (h) => {
		const { span: selected, view } = h.props.route.search
		const logs = Option.map(AsyncResult.value(h.queries.logs), ({ data }) => data)
		const allLogs = Option.getOrElse(logs, (): ReadonlyArray<LogItem> => [])

		const errors = Option.map(AsyncResult.value(h.queries.errors), ({ data }) => data)
		const allErrors = Option.getOrElse(errors, (): ReadonlyArray<ErrorEventItem> => [])

		const header = (trace: TraceItem) => {
			const { services } = outlineOf(trace.spans)
			const fact = (name: string, value: string, color = "text-ink") =>
				h.div.key(name).class("flex gap-1.5").children(h.dt.class("text-ink-3").children(name), h.dd.class("tabular-nums", color).children(value))
			return h.header.class("flex items-start gap-4 px-4 pt-3 pb-2 md:px-6").children(
				h.div.class("min-w-0 flex-1").children(
					h.div.class("flex items-center gap-2").children(
						h.h1.class("truncate text-base font-medium").attr("title", clip(trace.rootOperationName)).children(clip(trace.rootOperationName)),
						trace.isRunning && RunningSign(h),
					),
					h.dl.class("mt-1 flex flex-wrap gap-x-5 gap-y-0.5").children(
						fact("Duration", formatDuration(trace.durationMs)),
						fact("Spans", trace.spanCount.toLocaleString("en-US")),
						trace.errorCount > 0 && fact("Failed spans", trace.errorCount.toLocaleString("en-US"), "font-medium text-error"),
						fact("Started", formatTimestamp(trace.startedAt)),
						h.div.key("Services").class("flex flex-wrap gap-x-3").children(
							h.dt.class("sr-only").children("Services"),
							services.slice(0, 6).map((name) =>
								h.dd.key(name).class("flex items-center gap-1.5").children(
									h.span.attr("aria-hidden", "true").class("size-2.5 shrink-0 rounded-xs").style({ backgroundColor: serviceColor(services, name) }),
									h.span.class("max-w-48 truncate").children(clip(name)),
								)
							),
							services.length > 6 &&
								h.dd.class("flex items-center gap-1.5").children(
									h.span.attr("aria-hidden", "true").class("size-2.5 shrink-0 rounded-xs bg-service-more"),
									`${services.length - 6} more`,
								),
						),
					),
				),
				TextButton(h).on("click", TraceDetailMessage.ClickedRefresh()).children("Refresh"),
			)
		}

		const logTable = (trace: TraceItem, list: ReadonlyArray<LogItem>, truncated: boolean) => {
			const { indexes } = outlineOf(trace.spans)
			const head = "sticky top-0 h-8 border-b border-line bg-panel px-2 text-left font-normal text-ink-3"
			const spanButton = (log: LogItem) => {
				const index = log.spanId === null ? undefined : indexes.get(log.spanId)
				return index !== undefined &&
					h.button.attr("type", "button").class("max-w-52 truncate text-left text-teal hover:underline")
						.on("click", TraceDetailMessage.SelectedSpan({ spanId: trace.spans[index]!.spanId }))
						.children(clip(trace.spans[index]!.operationName))
			}
			return list.length === 0
				// It takes the focus when the details close.
				? h.div.id(WATERFALL_ID).attr("tabindex", "-1").class("focus-visible:-outline-offset-2").children(
					Notice(h, { title: "No logs in this trace", children: [h.p("Logs appear here if they are sent to ", h.code("/v1/logs"), " with the ID of this trace.")] }),
				)
				: h.div.id(WATERFALL_ID).attrs({ tabindex: "0", role: "region", "aria-label": "Logs of the trace" }).class("min-h-0 flex-1 overflow-y-auto focus-visible:-outline-offset-2").children(
					truncated && h.p.class("px-4 py-2 text-ink-2 md:px-6").children(`Only the newest ${list.length} logs are shown.`),
					h.table.class("w-full border-separate border-spacing-0").children(
						h.thead(h.tr(
							h.th.attr("scope", "col").class(head, "w-28 pl-4 md:pl-6").children("Time"),
							h.th.attr("scope", "col").class(head, "w-16").children("Level"),
							h.th.attr("scope", "col").class(head).children("Message"),
							h.th.attr("scope", "col").class(head, "hidden w-56 sm:table-cell").children("Span"),
						)),
						h.tbody(list.map((log) => {
							const cell = "border-b border-line/50 px-2 py-1.5 align-top"
							return h.tr.key(log.id).class(log.spanId !== null && log.spanId === selected && "bg-raised").children(
								h.td.class(cell, "pl-4 text-ink-3 tabular-nums md:pl-6").children(formatTimestamp(log.timestamp)),
								h.td.class(cell).children(Severity(h, clip(log.severityText))),
								h.td.class(cell, "whitespace-pre-wrap wrap-anywhere").children(LongText(h, log.body), h.div.class("grid sm:hidden").children(spanButton(log))),
								h.td.class(cell, "hidden sm:table-cell").children(spanButton(log)),
							)
						})),
					),
				)
		}

		const errorTable = (trace: TraceItem, list: ReadonlyArray<ErrorEventItem>, truncated: boolean) => {
			const { indexes } = outlineOf(trace.spans)
			return list.length === 0
				? h.div.id(WATERFALL_ID).attr("tabindex", "-1").class("focus-visible:-outline-offset-2").children(
					Notice(h, { title: "No errors in this trace", children: [h.p("Errors appear here if a Sentry SDK sends them with the ID of this trace. Spans that failed have a sign in the waterfall.")] }),
				)
				: h.div.id(WATERFALL_ID).attrs({ tabindex: "0", role: "region", "aria-label": "Errors of the trace" }).class("min-h-0 flex-1 overflow-y-auto focus-visible:-outline-offset-2").children(
					truncated && h.p.key("truncated").class("px-4 py-2 text-ink-2 md:px-6").children(`Only the newest ${list.length} errors are shown.`),
					h.ol.children(list.map((error) => {
						const index = error.spanId === null ? undefined : indexes.get(error.spanId)
						return h.li.key(error.eventId).class("border-b border-line/50 px-4 py-2 md:px-6", error.spanId !== null && error.spanId === selected && "bg-raised").children(
							h.div.class("flex items-start gap-2").children(
								h.span.class("shrink-0 text-ink-3 tabular-nums").children(formatTimestamp(error.timestamp)),
								h.div.class("line-clamp-2 min-w-0 wrap-anywhere").children(ErrorLink(h, error)),
								error.handled === false && Unhandled(h),
							),
							h.div.class("flex flex-wrap gap-x-4 text-ink-2").children(
								h.span.class("max-w-48 truncate").children(clip(error.serviceName)),
								error.culprit !== null && h.span.key("culprit").class("max-w-full truncate font-mono text-xs/5").children(clip(error.culprit)),
								PageOrigin(h, error),
								error.spanId !== null && index === undefined && h.span.key("missing").children("Its span was not sent"),
								index !== undefined
									&& h.button.key("span").attr("type", "button").class("max-w-full truncate text-left text-teal hover:underline").on("click", TraceDetailMessage.SelectedSpan({ spanId: trace.spans[index]!.spanId })).children(`Span ${clip(trace.spans[index]!.operationName)}`),
							),
						)
					})),
				)
		}

		/** For a link to a span that isn't here, such as from an error. */
		const lost = (spanId: string) => {
			const own = allErrors.filter((error) => error.spanId === spanId)
			return h.p.key("lost").attr("role", "status").class("border-y border-line bg-raised px-4 py-2 wrap-anywhere text-ink-2 md:px-6").children(
				own.length > 0
					? ["The span of this error was not sent, or not yet: ", ErrorLink(h, own[0]!)]
					: `This trace has no span ${clip(spanId)}. It was not sent, or not yet.`,
			)
		}

		const countsOf = (items: ReadonlyArray<{ readonly spanId: string | null }>) => {
			const counts: Record<string, number> = Object.create(null)
			for (const { spanId } of items) if (spanId !== null) counts[spanId] = (counts[spanId] ?? 0) + 1
			return counts
		}

		const body = (trace: TraceItem) => {
			const index = selected === undefined ? undefined : outlineOf(trace.spans).indexes.get(selected)
			const span = index === undefined ? undefined : trace.spans[index]!
			// Most traces have none, but the page says so if it doesn't know.
			const hasErrorTab = view === "errors" || allErrors.length > 0 || AsyncResult.isFailure(h.queries.errors)
			return h.div.class("flex min-h-0 flex-1 flex-col").children(
				header(trace),
				selected !== undefined && span === undefined && lost(selected),
				Tabs(h, {
					props: { value: view ?? "waterfall", tabs: [{ value: "waterfall" }, { value: "logs" }, ...(hasErrorTab ? [{ value: "errors" }] : [])] },
					onEmit: { Selected: ({ value }) => TraceDetailMessage.SelectedTab({ value }) },
					view: (tabs) => {
						const tab = (value: string, label: string) =>
							tabs.tab({ element: h.button.class("border-b-2 border-transparent px-2 py-1.5 text-ink-2 hover:text-ink data-active:border-teal data-active:font-medium data-active:text-ink"), value }).children(label)
						return tabs.root(h.div.class("flex min-h-0 flex-1 flex-col")).children(
							tabs.list(h.div.attr("aria-label", "Views of the trace").class("flex gap-1 border-b border-line px-2 md:px-4")).children(
								tab("waterfall", "Waterfall"),
								tab("logs", Option.match(logs, { onNone: () => "Logs", onSome: (list) => `Logs (${list.length})` })),
								hasErrorTab && tab("errors", Option.match(errors, { onNone: () => "Errors", onSome: (list) => `Errors (${list.length})` })),
							),
							h.div.class("flex min-h-0 flex-1 flex-col md:flex-row").children(
								tabs.panel({ element: h.div.class("flex min-h-0 min-w-0 flex-1 flex-col"), value: "waterfall" })?.children(
									Waterfall(h, {
										props: { spans: trace.spans, startedAt: trace.startedAt.getTime(), durationMs: trace.durationMs, selected: selected ?? null, logCounts: countsOf(allLogs), errorCounts: countsOf(allErrors) },
										onEmit: { Selected: ({ spanId }) => TraceDetailMessage.SelectedSpan({ spanId }) },
									}),
								),
								tabs.panel({ element: h.div.class("flex min-h-0 min-w-0 flex-1 flex-col"), value: "logs" })?.children(
									Loaded(h, h.queries.logs, {
										what: "the logs",
										retry: TraceDetailMessage.ClickedRefresh(),
										children: ({ data, meta }) => logTable(trace, data.toReversed(), meta.truncated),
									}),
								),
								hasErrorTab && tabs.panel({ element: h.div.class("flex min-h-0 min-w-0 flex-1 flex-col"), value: "errors" })?.children(
									Loaded(h, h.queries.errors, {
										what: "the errors",
										retry: TraceDetailMessage.ClickedRefresh(),
										children: ({ data, meta }) => errorTable(trace, data, meta.truncated),
									}),
								),
								span !== undefined &&
									SpanDetail(h, {
										span,
										services: outlineOf(trace.spans).services,
										logs: allLogs.filter(({ spanId }) => spanId === span.spanId).toReversed(),
										errors: allErrors.filter(({ spanId }) => spanId === span.spanId),
										onClose: TraceDetailMessage.RequestedClose(),
									}),
							),
						)
					},
				}),
			)
		}

		const isMissing = Option.exists(AsyncResult.error(h.queries.trace), isNotFound) && Option.isNone(AsyncResult.value(h.queries.trace))
		// The page is as high as the window, and its parts scroll.
		return h.div.class("flex h-[calc(100dvh-3rem)] flex-col").children(
			isMissing
				? Notice(h, {
					title: "Botel does not have this trace",
					isPage: true,
					children: [
						h.p("It may not have arrived yet, or it was deleted to make room for newer ones."),
						h.p.class("flex items-center gap-4").children(
							TextButton(h).on("click", TraceDetailMessage.ClickedRefresh()).children("Look again"),
							h.a.attr("href", AppRoute.Traces.href()).class("text-teal underline").children("Go to the traces"),
						),
					],
				})
				: Loaded(h, h.queries.trace, { what: "the trace", isPage: true, retry: TraceDetailMessage.ClickedRefresh(), children: ({ data }) => body(data) }),
		)
	},
})

export const TraceDetailPage = TraceDetailPageNoDeps.pipe(
	Component.provide(Layer.mergeAll(GetTrace.layer, ListTraceLogs.layer, ListTraceErrors.layer).pipe(Layer.provide(BotelClient.layer), Layer.merge(Refresh.layer))),
)

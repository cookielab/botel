import { Effect, Queue, Schema, Stream } from "effect"
import { Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { VirtualList, VirtualListScrollTarget, VirtualListScrollTo } from "effect/ui/kit"
import { TraceSpanItem } from "../domain.ts"
import { formatDuration, plural } from "../format.ts"
import * as Tree from "../waterfall.ts"
import { Chevron, clip, ErrorSign, RunningSign } from "./shared.ts"

const ROW_HEIGHT = 28
const INDENT = 12
const PAGE = 20

/** The id of the element that takes the keys. */
export const WATERFALL_ID = "waterfall"

export const WaterfallMessage = UiSchema.TaggedEnum({
	ClickedRow: { spanId: Schema.String },
	ClickedToggle: { spanId: Schema.String },
	PressedKey: { key: Schema.String },
	/** `anchor` is the fraction of the timeline that stays in place. */
	Zoomed: { anchor: Schema.Number, factor: Schema.Number },
	/** By a fraction of what the timeline shows. */
	Panned: { fraction: Schema.Number },
	ClickedReset: {},
	ResizedTimeline: { width: Schema.Number },
})

export const WaterfallEvents = UiSchema.TaggedEnum({ Selected: { spanId: Schema.String } })

/**
 * Zooms with the wheel and a modifier, which is also what browsers send for a pinch, and moves with a sideways wheel or
 * by dragging the scale. Effect UI has no event for the wheel, and only the page knows how wide the timeline is.
 */
export const TrackTimeline = Mount.makeStream("TrackTimeline", {}, (node: HTMLElement) =>
	Stream.callback<typeof WaterfallMessage.Type>(
		Effect.fnUntraced(function* (queue) {
			const scale = node.querySelector<HTMLElement>("[data-scale]")!
			const send = (message: typeof WaterfallMessage.Type) => Queue.offerUnsafe(queue, message)
			const listening = new AbortController()
			yield* Effect.addFinalizer(() => Effect.sync(() => listening.abort()))
			const { signal } = listening

			const resized = new ResizeObserver(() => send(WaterfallMessage.ResizedTimeline({ width: scale.clientWidth })))
			resized.observe(scale)
			signal.addEventListener("abort", () => resized.disconnect())

			node.addEventListener("wheel", (event) => {
				const { left, width } = scale.getBoundingClientRect()
				if (width === 0) return
				if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
					event.preventDefault()
					send(WaterfallMessage.Panned({ fraction: event.deltaX / width }))
				} else if (event.ctrlKey || event.metaKey || event.altKey) {
					event.preventDefault()
					const anchor = Math.max(0, Math.min(1, (event.clientX - left) / width))
					send(WaterfallMessage.Zoomed({ anchor, factor: event.deltaY > 0 ? 1.15 : 1 / 1.15 }))
				}
			}, { signal, passive: false })

			scale.addEventListener("pointerdown", (event) => scale.setPointerCapture(event.pointerId), { signal })
			scale.addEventListener("pointermove", (event) => {
				if (scale.hasPointerCapture(event.pointerId)) send(WaterfallMessage.Panned({ fraction: -event.movementX / scale.clientWidth }))
			}, { signal })
		}),
	))

interface Outline {
	readonly parents: ReadonlyArray<number>
	readonly ends: ReadonlyArray<number>
	readonly services: ReadonlyArray<string>
	readonly indexes: ReadonlyMap<string, number>
}
const outlines = new WeakMap<ReadonlyArray<TraceSpanItem>, Outline>()

/** What follows from the spans alone. It is kept, because the view runs for every key and every step of the wheel. */
export const outlineOf = (spans: ReadonlyArray<TraceSpanItem>): Outline => {
	const known = outlines.get(spans)
	if (known) return known
	const outline = {
		...Tree.treeOf(spans),
		services: Tree.servicesOf(spans),
		indexes: new Map(spans.map(({ spanId }, index) => [spanId, index])),
	}
	outlines.set(spans, outline)
	return outline
}

const SERVICE_COLORS = ["service-0", "service-1", "service-2", "service-3", "service-4", "service-5"]

/** The color variable of a service. All after the sixth share one, so no two that differ look alike by accident. */
export const serviceColor = (services: ReadonlyArray<string>, name: string) => `var(--color-${SERVICE_COLORS[services.indexOf(name)] ?? "service-more"})`

const WaterfallProps = Schema.Struct({
	spans: Schema.Array(TraceSpanItem),
	startedAt: Schema.Number,
	durationMs: Schema.Number,
	selected: Schema.NullOr(Schema.String),
	/** How many logs each span has. */
	logCounts: Schema.Record(Schema.String, Schema.Number),
	/** How many errors of a Sentry SDK each span has. */
	errorCounts: Schema.Record(Schema.String, Schema.Number),
})

/** A trace shorter than its clock's resolution still needs a scale. */
const lengthOf = (props: typeof WaterfallProps.Type) => Math.max(props.durationMs, 1)

export const Waterfall = Html.component({
	name: "Waterfall",
	props: WaterfallProps,
	model: Schema.Struct({
		collapsed: Schema.ReadonlySet(Schema.String),
		/** Null shows the whole trace, also while it grows. */
		view: Schema.NullOr(Schema.Struct({ start: Schema.Number, end: Schema.Number })),
		width: Schema.Number,
		scrollTo: Schema.NullOr(VirtualListScrollTo),
	}),
	message: WaterfallMessage,
	events: WaterfallEvents,
}).make({
	init: ($) => {
		const index = $.props.selected === null ? undefined : outlineOf($.props.spans).indexes.get($.props.selected)
		return {
			collapsed: new Set<string>(),
			view: null,
			width: 600,
			scrollTo: index === undefined ? null : { target: VirtualListScrollTarget.Index({ index }), align: "center" as const, id: 0 },
		}
	},
	update: ($, message) => {
		const { spans, selected } = $.props
		const duration = lengthOf($.props)
		const view = $.model.view ?? { start: 0, end: duration }
		const show = (next: Tree.View) => $.evolve({ view: next.end - next.start >= duration ? null : next })
		const toggle = (spanId: string) =>
			$.evolve({ collapsed: (all) => (all.has(spanId) ? new Set([...all].filter((id) => id !== spanId)) : new Set([...all, spanId])) })

		const pressed = (key: string) => {
			if (key === "+" || key === "=") return show(Tree.zoom(view, duration, 0.5, 1 / 1.5))
			if (key === "-") return show(Tree.zoom(view, duration, 0.5, 1.5))
			if (key === "0") return $.evolve({ view: null })

			const { ends, parents, indexes } = outlineOf(spans)
			const rows = Tree.visibleRows(spans, ends, $.model.collapsed)
			if (rows.length === 0) return $.model
			const index = selected === null ? -1 : (indexes.get(selected) ?? -1)
			// The ancestor that hides the selected span stands in for it.
			const row = rows.findLastIndex((visible) => visible <= index)
			const goTo = (target: number) => {
				const to = Math.max(0, Math.min(rows.length - 1, target))
				return $.evolve({
					scrollTo: (last) => ({ target: VirtualListScrollTarget.Index({ index: to }), align: "nearest" as const, id: Number(last?.id ?? 0) + 1 }),
				}).emit(WaterfallEvents.Selected({ spanId: spans[rows[to]!]!.spanId }))
			}
			switch (key) {
				case "ArrowDown":
				case "j":
					return goTo(row + 1)
				case "ArrowUp":
				case "k":
					return goTo(row - 1)
				case "PageDown":
					return goTo(row + PAGE)
				case "PageUp":
					return goTo(row - PAGE)
				case "Home":
					return goTo(0)
				case "End":
					return goTo(rows.length - 1)
			}
			if (row < 0) return goTo(0)
			const at = rows[row]!
			const { spanId } = spans[at]!
			const isParent = ends[at]! > at + 1
			const isCollapsed = $.model.collapsed.has(spanId)
			if (key === "ArrowRight") return !isParent ? $.model : isCollapsed ? toggle(spanId) : goTo(row + 1)
			if (isParent && !isCollapsed) return toggle(spanId)
			const parent = parents[at]!
			return parent < 0 ? $.model : goTo(rows.indexOf(parent))
		}

		return WaterfallMessage.match(message, {
			ClickedRow: ({ spanId }) => $.emit(WaterfallEvents.Selected({ spanId })),
			ClickedToggle: ({ spanId }) => toggle(spanId),
			PressedKey: ({ key }) => pressed(key),
			Zoomed: ({ anchor, factor }) => show(Tree.zoom(view, duration, anchor, factor)),
			Panned: ({ fraction }) => show(Tree.pan(view, duration, fraction)),
			ClickedReset: () => $.evolve({ view: null }),
			ResizedTimeline: ({ width }) => $.evolve({ width }),
		})
	},
	view: (h, model) => {
		const { spans, startedAt, selected, logCounts, errorCounts } = h.props
		const duration = lengthOf(h.props)
		const view = model.view ?? { start: 0, end: duration }
		const length = view.end - view.start
		const { ends, parents, services, indexes } = outlineOf(spans)
		const rows = Tree.visibleRows(spans, ends, model.collapsed)
		const marks = Tree.ticks(view, Math.max(2, Math.min(8, Math.floor(model.width / 100))))
		const selectedIndex = selected === null ? undefined : indexes.get(selected)
		// Where the keys go on from: the selected row, or the collapsed one that hides it.
		const activeRow = selectedIndex === undefined ? -1 : rows.findLastIndex((index) => index <= selectedIndex)

		const bar = (span: TraceSpanItem) => {
			const start = span.startTime.getTime() - startedAt
			const from = (start - view.start) / length
			const to = (start + span.durationMs - view.start) / length
			if (to < 0 || from > 1) {
				return h.span.class("absolute inset-y-0 flex items-center text-ink-3", to < 0 ? "left-1" : "right-1").children(to < 0 ? "‹" : "›")
			}
			const left = Math.max(0, from)
			const color = span.status === "error" ? "var(--color-error)" : serviceColor(services, span.serviceName)
			return h.span
				.class("absolute top-2 h-3 min-w-[3px]", span.isRunning ? "border-y-2 border-l-2" : "rounded-xs")
				.attr("data-bar", span.isRunning ? "running" : "done")
				.style({
					// The last pixels of the timeline stay free for the shortest bars.
					left: `min(${(left * 100).toFixed(3)}%, 100% - 3px)`,
					width: `${((Math.min(1, to) - left) * 100).toFixed(3)}%`,
					borderColor: span.isRunning && color,
					backgroundColor: !span.isRunning && color,
				})
		}

		const row = (index: number) => {
			const span = spans[index]!
			const parent = parents[index]!
			const hidden = ends[index]! - index - 1
			const isCollapsed = model.collapsed.has(span.spanId)
			const logs = logCounts[span.spanId] ?? 0
			const errors = errorCounts[span.spanId] ?? 0
			const isSelected = span.spanId === selected
			const label = [
				span.status === "error" && "error",
				clip(span.operationName),
				clip(span.serviceName),
				formatDuration(span.durationMs),
				span.isRunning && "running",
				errors > 0 && plural(errors, "error"),
				logs > 0 && plural(logs, "log"),
			]
			return h.div
				.key(span.spanId)
				.id(`span-${index}`)
				.class("waterfall-row relative cursor-pointer border-b border-line/50", isSelected ? "bg-raised" : "hover:bg-raised/50")
				.attrs({
					role: "row",
					"aria-label": label.filter((part) => part !== false).join(", "),
					"aria-level": `${span.depth + 1}`,
					"aria-expanded": hidden > 0 ? `${!isCollapsed}` : undefined,
					"aria-selected": `${isSelected}`,
				})
				.on("click", WaterfallMessage.ClickedRow({ spanId: span.spanId }))
				.children(
					h.div.attr("role", "gridcell").class("flex min-w-0 items-center gap-1.5 pr-2 pl-2").children(
						isSelected && h.span.attr("aria-hidden", "true").class("absolute inset-y-0 left-0 w-[3px] bg-teal"),
						h.span.attr("aria-hidden", "true").class("levels shrink-0 self-stretch").style({ width: `min(${span.depth * INDENT}px, 50%)` }),
						hidden > 0
							? h.button
								.attrs({
									type: "button",
									// The arrow keys do the same.
									tabindex: "-1",
									"aria-label": `${isCollapsed ? "Expand" : "Collapse"} ${plural(hidden, "span")} below`,
								})
								.class("h-6 flex min-w-6 shrink-0 items-center justify-center gap-1 rounded-sm border px-1 text-xs text-ink-2 tabular-nums hover:border-line hover:bg-panel hover:text-ink", isCollapsed ? "border-line bg-panel" : "border-transparent")
								.on("click", WaterfallMessage.ClickedToggle({ spanId: span.spanId }))
								.children(Chevron(h, !isCollapsed), isCollapsed && `${hidden}`)
							: h.span.class("w-6 shrink-0"),
						span.status === "error" && ErrorSign(h),
						h.span.class("truncate", isSelected && "font-medium").attr("title", clip(span.operationName)).children(clip(span.operationName)),
						(parent < 0 || spans[parent]!.serviceName !== span.serviceName) &&
							h.span.class("hidden max-w-40 min-w-0 shrink-[4] truncate text-ink-3 md:inline").children(clip(span.serviceName)),
						span.isRunning && RunningSign(h),
						(errors > 0 || logs > 0) && h.span.class("ml-auto flex shrink-0 gap-2 text-xs text-ink-3 tabular-nums").children(
							errors > 0 && h.span.key("errors").class("text-error").children(plural(errors, "error")),
							logs > 0 && h.span.key("logs").children(plural(logs, "log")),
						),
					),
					h.div.attr("role", "gridcell").class("flex items-center justify-end pr-3 text-ink-2 tabular-nums").children(formatDuration(span.durationMs)),
					h.div.attrs({ role: "gridcell", "aria-hidden": "true" }).class("relative mr-3").children(bar(span)),
				)
		}

		const zoomButton = (label: string, sign: string, factor: number) =>
			h.button
				.attrs({ type: "button", "aria-label": label, title: label })
				.class("size-6 rounded-sm text-ink-2 hover:bg-raised hover:text-ink")
				.on("click", WaterfallMessage.Zoomed({ anchor: 0.5, factor }))
				.children(sign)

		return h.section.attr("aria-label", "Waterfall").class("flex min-h-0 min-w-0 flex-1 flex-col").onMount(TrackTimeline()).children(
			// The same gutter as the list below, so that the columns line up.
			h.div.class("overflow-hidden border-b border-line bg-panel [scrollbar-gutter:stable]").children(
				h.div.class("waterfall-row").children(
					h.div.class("flex items-center gap-1 pl-2").children(
						h.span.class("hidden text-ink-3 sm:inline").children("Zoom"),
						zoomButton("Zoom out", "−", 1.5),
						zoomButton("Zoom in", "+", 1 / 1.5),
						model.view !== null &&
							h.button.attr("type", "button").class("h-6 rounded-sm px-1.5 text-teal hover:bg-raised")
								.on("click", WaterfallMessage.ClickedReset())
								.children(`Reset ${(duration / length).toFixed(1)}×`),
					),
					h.div.class("flex items-center justify-end pr-3 text-ink-3").children("Duration"),
					h.div.attrs({ "aria-hidden": "true", "data-scale": "" })
						.class("relative mr-3 touch-none select-none", model.view !== null && "cursor-grab active:cursor-grabbing")
						.children(
							marks.map((mark) =>
								h.span.key(mark.at.toFixed(5)).class("absolute bottom-0 border-l", mark.label !== null ? "h-2.5 border-ink-2" : mark.half ? "h-1.5 border-ink-3" : "h-1 border-ink-3")
									.style({ left: `${mark.at * 100}%` })
									.children(
										mark.label !== null &&
											h.span.class("absolute bottom-2.5 text-xs whitespace-nowrap text-ink-3 tabular-nums", mark.at < 0.05 ? "left-0" : mark.at > 0.95 ? "right-0" : "-translate-x-1/2").children(mark.label),
									)
							),
						),
				),
			),
			VirtualList(h, {
				props: {
					count: rows.length,
					itemSize: ROW_HEIGHT,
					measure: false,
					overscan: 10,
					initialCount: 40,
					scrollContainer: "nearest",
					...(model.scrollTo === null ? {} : { scrollTo: model.scrollTo }),
				},
				view: (virtualList) =>
					virtualList.table(h.div)
						.id(WATERFALL_ID)
						.attrs({
							role: "treegrid",
							tabindex: "0",
							"aria-label": "Spans. Up and down move, left and right collapse and expand, plus and minus zoom",
							// Only the rows in view are drawn.
							"aria-activedescendant": virtualList.items.includes(activeRow) ? `span-${rows[activeRow]}` : undefined,
						})
						.class("min-h-0 flex-1 overflow-y-scroll [scrollbar-gutter:stable] focus-visible:-outline-offset-2")
						.on("keydown", ({ key, ctrl, meta, alt }) => (!ctrl && !meta && !alt && KEYS.has(key) ? WaterfallMessage.PressedKey({ key }) : undefined), { preventDefault: true })
						.children(
							virtualList.list(h.div).attr("role", "rowgroup").children(
								virtualList.items.map((item) => virtualList.item({ element: row(rows[item]!), index: item })),
							),
						),
			}),
		)
	},
})

const KEYS = new Set(["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "j", "k", "+", "=", "-", "0", "Home", "End", "PageDown", "PageUp"])

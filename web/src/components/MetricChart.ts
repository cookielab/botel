import { Effect, Queue, Schema, Stream } from "effect"
import { Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { MetricSeriesItem } from "../domain.ts"
import { formatClock, formatDay, formatTimestamp, plural } from "../format.ts"
import { assignSlots, draw, type Drawing, filterText, formatStep, formatValue, type Line, pathsOf, SIZE, timeTicks, xOf, yOf } from "../metrics.ts"
import { AppRoute } from "../routes.ts"
import { clip, isPlain, TextButton } from "./shared.ts"

/** Lines with a color and a number of their own. All others are grey, so no two that differ look alike by accident. */
const SLOTS = 6
const NO_SLOTS: ReadonlyArray<string | null> = Array(SLOTS).fill(null)
const colorOf = (slot: number) => `var(--color-service-${slot < 0 ? "more" : slot})`

const MetricChartMessage = UiSchema.TaggedEnum({
	/** Fractions of the width and the height of the plot. */
	Pointed: { x: Schema.Number, y: Schema.Number },
	Left: {},
	PressedKey: { key: Schema.String },
	ClickedLine: { key: Schema.String },
	ToggledTable: {},
	ChangedLines: { isOtherView: Schema.Boolean },
	ClickedOnly: { group: Schema.String },
})

/** The page adds a filter for this group. */
export const MetricChartEvents = UiSchema.TaggedEnum({ ChoseGroup: { group: Schema.String } })

/** Follows the pointer. Its events say where it is in the window, and only the page knows where the plot is. */
const TrackPointer = Mount.makeStream("TrackPointer", {}, (node: HTMLElement) =>
	Stream.callback<typeof MetricChartMessage.Type>(
		Effect.fnUntraced(function* (queue) {
			const listening = new AbortController()
			yield* Effect.addFinalizer(() => Effect.sync(() => listening.abort()))
			const { signal } = listening
			const point = ({ clientX, clientY }: PointerEvent) => {
				const { left, top, width, height } = node.getBoundingClientRect()
				if (width > 0) Queue.offerUnsafe(queue, MetricChartMessage.Pointed({ x: (clientX - left) / width, y: (clientY - top) / height }))
			}
			node.addEventListener("pointermove", point, { signal })
			node.addEventListener("pointerdown", point, { signal })
			// A finger leaves with every tap, and what it chose should stay.
			node.addEventListener("pointerleave", ({ pointerType }) => pointerType === "mouse" && Queue.offerUnsafe(queue, MetricChartMessage.Left()), { signal })
		}),
	))

const MetricChartProps = Schema.Struct({
	metric: MetricSeriesItem,
	meta: Schema.Struct({ from: Schema.String, to: Schema.String, step: Schema.Number }),
	route: AppRoute.subset(["Metrics"]),
})
type Props = typeof MetricChartProps.Type

const drawings = new WeakMap<MetricSeriesItem, { readonly by: string | undefined; readonly show: string | undefined; readonly drawing: Drawing; readonly paths: ReadonlyArray<ReturnType<typeof pathsOf>> }>()

/** What follows from the numbers alone. It is kept, because the view runs for every move of the pointer. */
const drawingOf = ({ metric, meta, route: { search: { by, show } } }: Props) => {
	const known = drawings.get(metric)
	if (known !== undefined && known.by === by && known.show === show) return known
	const drawing = draw(metric, meta, by, show)
	const drawn = { by, show, drawing, paths: drawing.lines.map((line) => pathsOf(drawing, line)) }
	drawings.set(metric, drawn)
	return drawn
}

const timeOf = ({ from, stepMs }: Drawing, step: number) => {
	const [start, end] = [new Date(from + step * stepMs), new Date(from + (step + 1) * stepMs)]
	const format = stepMs % 60_000 === 0 ? formatClock : (date: Date) => formatTimestamp(date).slice(0, 8)
	return `${stepMs >= 3_600_000 ? `${formatDay(start)}, ` : ""}${format(start)} to ${format(end)}`
}

/** Those with a color first, in the order of the colors, and then the others by their totals. */
const inOrder = (lines: ReadonlyArray<Line>, slots: ReadonlyArray<string | null>) => [
	...slots.flatMap((key) => lines.filter((line) => line.key === key)),
	...lines.filter(({ key }) => !slots.includes(key)),
]

/** The value of a line in a step, as text. */
const valueOf = (props: Props, { view }: Drawing, line: Line, step: number) => {
	const value = line.values[step]
	return value === undefined ? undefined : `${line.atLeast[step] ? "≥ " : ""}${formatValue(value, view.id === "count" ? null : props.metric.unit, view.id === "rate")}`
}

/** All numbers of a chart. By itself, because it can have thousands, and the chart is drawn for every move of the pointer. */
const MetricValues = Html.component({
	name: "MetricValues",
	props: Schema.Struct({ ...MetricChartProps.fields, slots: Schema.Array(Schema.NullOr(Schema.String)) }),
	model: Schema.Struct({}),
	message: UiSchema.TaggedEnum({ Nothing: {} }),
}).make({
	init: () => ({}),
	update: ($) => $.model,
	view: (h) => {
		const { drawing } = drawingOf(h.props)
		const { steps, pending } = drawing
		const lines = inOrder(drawing.lines, h.props.slots)
		const head = "sticky top-0 bg-panel border-b border-line px-3 py-1.5 font-normal text-ink-3"
		const shown = Array.from({ length: steps }, (_, index) => steps - 1 - index).filter((step) => lines.some(({ values }) => values[step] !== undefined))
		return h.div.attrs({ tabindex: "0", role: "region", "aria-label": "All values" }).class("mt-2 max-h-96 overflow-auto border border-line bg-panel").children(
			h.table.class("border-separate border-spacing-0 tabular-nums").children(
				h.caption.class("sr-only").children(`${drawing.view.label} of ${clip(h.props.metric.name)}, newest first`),
				h.thead(h.tr(
					h.th.attr("scope", "col").class(head, "text-left").children("Time"),
					lines.map(({ key, name }) => h.th.key(key).attr("scope", "col").class(head, "max-w-48 truncate text-right").children(clip(name))),
				)),
				h.tbody(shown.map((step) =>
					h.tr.key(`${step}`).children(
						h.th.attr("scope", "row").class("px-3 py-1 text-left font-normal whitespace-nowrap text-ink-2").children(timeOf(drawing, step), step >= pending && " (can still change)"),
						lines.map((line) => h.td.key(line.key).class("px-3 py-1 text-right whitespace-nowrap").children(valueOf(h.props, drawing, line, step) ?? "–")),
					)
				)),
			),
		)
	},
})

const RANKS: Record<string, string> = { rate: "rate", increase: "increase", last: "last value", average: "average", min: "minimum", max: "maximum", count: "count" }

const KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", "Escape"])

/** One metric over time. All groups share one scale. */
export const MetricChart = Html.component({
	name: "MetricChart",
	props: MetricChartProps,
	model: Schema.Struct({
		/** The step that is read, or null for the newest complete one. As a time, because the steps move with each answer. */
		at: Schema.NullOr(Schema.Number),
		/** The line that stands out. */
		line: Schema.NullOr(Schema.String),
		/** Whose line has which color. */
		slots: Schema.Array(Schema.NullOr(Schema.String)),
		hasTable: Schema.Boolean,
	}),
	message: MetricChartMessage,
	events: MetricChartEvents,
}).make({
	init: ($) => ({ at: null, line: null, slots: assignSlots(NO_SLOTS, drawingOf($.props).drawing.lines.map(({ key }) => key)), hasTable: false }),
	onPropsChange: (props, previous) => MetricChartMessage.ChangedLines({ isOtherView: props.route.search.show !== previous.route.search.show }),
	update: ($, message) => {
		const { drawing } = drawingOf($.props)
		const { lines, from, stepMs, steps, newest, axis } = drawing
		const current = $.model.at === null ? newest : stepAt(drawing, $.model.at)
		const goTo = (step: number) => $.evolve({ at: from + Math.max(0, Math.min(steps - 1, step)) * stepMs })
		return MetricChartMessage.match(message, {
			Pointed: ({ x, y }) => {
				const step = Math.max(0, Math.min(steps - 1, Math.floor(x * steps)))
				const distance = ({ values }: Line) => (values[step] === undefined ? Infinity : Math.abs(yOf(axis, values[step]) - y * SIZE))
				const nearest = lines.reduce<Line | undefined>((best, line) => (distance(line) < (best === undefined ? Infinity : distance(best)) ? line : best), undefined)
				return $.evolve({ at: from + step * stepMs, line: nearest?.key ?? null })
			},
			Left: () => $.evolve({ at: null, line: null }),
			PressedKey: ({ key }) => {
				const index = lines.findIndex((line) => line.key === $.model.line)
				const choose = (index: number) => $.evolve({ line: lines[Math.max(0, Math.min(lines.length - 1, index))]?.key ?? null })
				switch (key) {
					case "ArrowLeft":
						return goTo(current - 1)
					case "ArrowRight":
						return goTo(current + 1)
					case "PageDown":
						return goTo(current - 10)
					case "PageUp":
						return goTo(current + 10)
					case "Home":
						return goTo(0)
					case "End":
						return goTo(steps - 1)
					case "ArrowUp":
						return choose(index - 1)
					case "ArrowDown":
						return choose(index + 1)
				}
				return $.evolve({ at: null, line: null })
			},
			ClickedLine: ({ key }) => $.evolve({ line: (line) => (line === key ? null : key) }),
			ToggledTable: () => $.evolve({ hasTable: (shown) => !shown }),
			ClickedOnly: ({ group }) => $.emit(MetricChartEvents.ChoseGroup({ group })),
			// Other groups can be the highest in another view, and they should have the colors.
			ChangedLines: ({ isOtherView }) => $.evolve({ slots: (slots) => assignSlots(isOtherView ? NO_SLOTS : slots, lines.map(({ key }) => key)) }),
		})
	},
	view: (h, model) => {
		const { metric, route } = h.props
		const { by } = route.search
		const { drawing, paths } = drawingOf(h.props)
		const { lines, from, stepMs, steps, pending, newest, axis, scale, view, rank, serverRank, cut } = drawing
		const step = model.at === null ? newest : stepAt(drawing, model.at)
		const strong = lines.find(({ key }) => key === model.line)
		const slotOf = ({ key }: Line) => model.slots.indexOf(key)
		const left = (step: number) => `${xOf(drawing, step) / 10}%`
		const top = (value: number) => `${yOf(axis, value) / 10}%`
		const unit = view.id === "count" ? null : metric.unit
		const { ticks, isDays } = timeTicks(from, from + steps * stepMs)

		// Those with a color lie above the grey ones, and the one that stands out above all.
		const layers = lines.map((line, index) => ({ line, paths: paths[index]!, slot: slotOf(line) }))
			.sort((a, b) => Number(a.line === strong) - Number(b.line === strong) || Number(a.slot >= 0) - Number(b.slot >= 0) || b.slot - a.slot)
		const reading = (line: Line) => `${clip(line.name)} ${valueOf(h.props, drawing, line, step) ?? "no value"}`
		const read = strong !== undefined ? [strong] : lines.length <= SLOTS ? lines : lines.slice(0, 1)

		const badge = (slot: number) =>
			h.span.attr("aria-hidden", "true").class("flex size-4 shrink-0 items-center justify-center rounded-full border-2 bg-page text-[0.6875rem] leading-none font-medium text-ink tabular-nums").style({ borderColor: colorOf(slot) }).children(`${slot + 1}`)

		const mark = (line: Line) => {
			const slot = slotOf(line)
			if (slot < 0 || lines.length === 1) return false
			// Each a bit further to the left, so that lines with the same values don't have them in one place.
			const end = line.values.findLastIndex((value, step) => value !== undefined && step < line.pending)
			const wanted = Math.round(end - (slot + 0.5) * 0.06 * steps)
			const at = line.values.findLastIndex((value, step) => value !== undefined && step <= wanted)
			const place = at >= 0 ? at : line.values.findIndex((value) => value !== undefined)
			return place >= 0 && h.span.key(line.key).class("absolute -translate-1/2").style({ left: left(place), top: top(line.values[place]!) }).children(badge(slot))
		}

		const plot = h.div
			.attrs({
				role: "slider",
				tabindex: "0",
				"aria-label": `Time in the chart of ${clip(metric.name)}. Left and right move in time, up and down choose a line`,
				"aria-valuemin": "0",
				"aria-valuemax": `${steps - 1}`,
				"aria-valuenow": `${step}`,
				"aria-valuetext": `${timeOf(drawing, step)}${read.some(({ pending }) => step >= pending) ? ", can still change" : ""}: ${read.map(reading).join(", ")}`,
			})
			.class("relative cursor-crosshair touch-pan-y")
			.onMount(TrackPointer())
			.on("keydown", ({ key, ctrl, meta, alt }) => (!ctrl && !meta && !alt && KEYS.has(key) ? MetricChartMessage.PressedKey({ key }) : undefined), { preventDefault: true })
			.children(
				axis.ticks.map(({ value }) => h.span.key(`${value}`).class("absolute inset-x-0 border-t", value === 0 ? "border-ink-3" : "border-line").style({ top: top(value) })),
				h.svg.class("absolute inset-0 size-full overflow-visible").attrs({ viewBox: `0 0 ${SIZE} ${SIZE}`, preserveAspectRatio: "none", "aria-hidden": "true" }).children(
					layers.map(({ line, paths: { done, pending, dots }, slot }) =>
						h.g.key(line.key).attr("data-line", line.key).style({ stroke: line === strong && slot < 0 ? "var(--color-ink)" : colorOf(slot), strokeWidth: slot < 0 && line !== strong ? "1.25" : "2", opacity: strong !== undefined && line !== strong ? "0.35" : "1" }).children(
							h.path.class("metric-line").attr("d", done),
							pending !== "" && h.path.class("metric-line").attrs({ d: pending, "stroke-dasharray": "2 5", "data-pending": "" }),
							dots !== "" && h.path.class("metric-line").attr("d", dots).style({ strokeWidth: "5" }),
						)
					),
				),
				lines.map(mark),
				model.at !== null && h.span.class("pointer-events-none absolute inset-y-0 border-l border-ink-2").style({ left: left(step) }),
				model.at !== null && read.map((line) =>
					line.values[step] !== undefined &&
					h.span.key(`at ${line.key}`).class("pointer-events-none absolute size-2.5 -translate-1/2 rounded-full border-2 border-page").style({ left: left(step), top: top(line.values[step]!), backgroundColor: line === strong && slotOf(line) < 0 ? "var(--color-ink)" : colorOf(slotOf(line)) })
				),
			)

		const chart = h.div.class("metric-chart").children(
			h.div.attr("aria-hidden", "true").class("gauge relative text-xs text-ink-3 tabular-nums").style({ "--marks": `${(axis.ticks.length - 1) * 10}` }).children(
				axis.ticks.map(({ value, label }) => h.span.key(`${value}`).class("absolute right-2 -translate-y-1/2").style({ top: top(value) }).children(label)),
			),
			plot,
			h.div,
			h.div.attr("aria-hidden", "true").class("relative text-xs text-ink-3 tabular-nums").children(
				ticks.map((time, index) =>
					h.span.key(`${time.getTime()}`).class("absolute top-0 h-1.5 border-l border-ink-3", index % 2 === 1 && ticks.length > 4 && "max-sm:hidden").style({ left: `${((time.getTime() - from) / (steps * stepMs)) * 100}%` }).children(
						h.span.class("absolute top-2 -translate-x-1/2 whitespace-nowrap").children(isDays ? formatDay(time) : formatClock(time)),
					)
				),
			),
		)

		const hasGaps = lines.some(({ group }) => (group.inGaps ?? 0) !== 0)
		const hasTotal = lines.some(({ total }) => total !== undefined) && view.id !== "last"
		const legend = () => {
			const head = "border-b border-line px-2 py-1.5 font-normal whitespace-nowrap text-ink-3"
			const cell = "border-b border-line/50 px-2 py-1 whitespace-nowrap tabular-nums"
			const canFilter = by !== undefined && lines.length > 1
			return h.table.class("mt-1 w-full max-w-2xl border-separate border-spacing-0").children(
				h.caption.class("sr-only").children("The lines of the chart with their values at one time"),
				h.thead(h.tr(
					h.th.attr("scope", "col").class(head, "w-full max-w-0 truncate pl-0 text-left align-bottom").attr("title", clip(by ?? "")).children(clip(by ?? "Line")),
					h.th.attr("scope", "col").class(head, "text-right align-bottom", model.at !== null && "text-ink").children(timeOf(drawing, step), step >= pending && h.span.class("block text-xs").children("can still change")),
					hasTotal && h.th.attr("scope", "col").class(head, "text-right align-bottom max-sm:hidden").children(!["rate", "increase", "count"].includes(view.id) ? "Whole time" : metric.type === "sum" && metric.isMonotonic !== true ? "Change" : "Total"),
					hasGaps && h.th.attr("scope", "col").class(head, "text-right align-bottom max-sm:hidden").children("In gaps"),
					canFilter && h.th.attr("scope", "col").class(head, "pr-0").children(h.span.class("sr-only").children("Filter")),
				)),
				h.tbody(inOrder(lines, model.slots).map((line) => {
					const slot = slotOf(line)
					const { group } = line.group
					const isStrong = line === strong
					return h.tr.key(line.key).class(isStrong && "bg-raised").children(
						h.th.attr("scope", "row").class(cell, "max-w-0 pl-0 text-left font-normal").children(
							h.button.attrs({ type: "button", "aria-pressed": `${isStrong}`, title: clip(line.name) }).class("flex max-w-full items-center gap-2 rounded-sm hover:underline").on("click", MetricChartMessage.ClickedLine({ key: line.key })).children(
								slot >= 0 && lines.length > 1 ? badge(slot) : h.span.attr("aria-hidden", "true").class("w-4 shrink-0 border-t-2").style({ borderColor: isStrong && slot < 0 ? "var(--color-ink)" : colorOf(slot) }),
								h.span.class("truncate", isStrong && "font-medium").children(clip(line.name)),
							),
						),
						h.td.class(cell, "text-right font-medium").children(valueOf(h.props, drawing, line, step) ?? h.span.attr("aria-label", "no value").class("font-normal text-ink-3").children("–")),
						hasTotal && h.td.class(cell, "text-right text-ink-2 max-sm:hidden").children(line.total === undefined ? "–" : `${line.totalAtLeast ? "≥ " : ""}${formatValue(line.total, unit, false)}`),
						hasGaps && h.td.class(cell, "text-right text-ink-2 max-sm:hidden").children(amountInGaps(metric, line.group.inGaps ?? 0)),
						canFilter && h.td.class(cell, "pr-0 text-right").children(
							// The server cuts longer values, and only a whole one matches.
							group !== null && group.length < 500 &&
								h.a.attrs({ href: AppRoute.Metrics.href({ search: { ...route.search, by: undefined, attr: [...(route.search.attr ?? []), filterText(by, group)] } }), "aria-label": `Only this: ${clip(line.name)}` }).class("text-teal hover:underline").on("click", (press) => (isPlain(press) ? MetricChartMessage.ClickedOnly({ group }) : undefined), { preventDefault: true }).children("Only this"),
						),
					)
				})),
			)
		}

		const drawn = [...new Set(lines.map(({ group }) => group))]
		const inGaps = drawn.reduce((sum, { inGaps = 0 }) => sum + inGaps, 0)
		const gaps = amountInGaps(metric, inGaps)
		const notes = [
			cut > 0 && `${plural(cut, "more group")} ${cut === 1 ? "is" : "are"} not shown. These are the ${lines.length} with the highest ${RANKS[rank] ?? rank} over the whole time. A filter leaves fewer.`,
			metric.leftOut > 0 && rank !== serverRank && `The server chose them by their ${RANKS[serverRank]} from ${plural(metric.groups.length + metric.leftOut, "group")}, so one with a higher ${RANKS[rank] ?? rank} can be missing.`,
			lines.some(({ values, pending }) => values.some((value, step) => value !== undefined && step >= pending)) && "The dotted end can still change: its time isn't over, or not every process has reported yet.",
			hasGaps && (metric.type === "sum" && metric.isMonotonic !== true
				? `While nothing arrived, ${Math.abs(inGaps) < 1e-9 ? "some groups went up and others down by as much" : `the sum changed by ${gaps} in all`}. Nobody knows when, so no point of the chart has that.`
				: `${gaps} ${metric.type === "sum" ? "of the increase was" : "of the values were"} counted in gaps, while nothing arrived. Nobody knows when, so no point of the chart has them.`),
			metric.skippedPoints > 0 && `${plural(metric.skippedPoints, "point")} had no finite number as the value and ${metric.skippedPoints === 1 ? "is" : "are"} left out.`,
			/^(p\d|percentiles)/.test(view.id) && drawn.some(({ isEstimate }) => isEstimate) && "Percentiles are estimates from the buckets of the histogram.",
			lines.some(({ atLeast, totalAtLeast }) => totalAtLeast || atLeast.includes(true)) && "Values with ≥ are in the last bucket, which has no upper bound. The real ones can be higher.",
			metric.type === "summary" && drawn.some(({ seriesCount }) => seriesCount > 1) && "The percentiles of several series can't be combined. Group or filter by an attribute to see them.",
			axis.low > 0 && `The scale starts at ${formatValue(axis.low, unit, false)}, not at 0.`,
		].filter((note) => note !== false)

		return h.div(
			h.p.class("mb-3 flex gap-4 text-ink-2").children(
				h.span.children(view.label, scale.suffix.trim() !== "" && `, in ${scale.suffix.trim().replace(/^\/s$/, "1/s")}`),
				h.span.class("text-ink-3").children(`One point for ${formatStep(stepMs / 1000)}`),
			),
			chart,
			legend(),
			notes.length > 0 && h.ul.class("mt-3 max-w-prose space-y-1 text-ink-2").children(notes.map((note) => h.li.key(note.replace(/\d/g, "")).children(note))),
			h.div.class("mt-3").children(
				TextButton(h).attr("aria-expanded", `${model.hasTable}`).on("click", MetricChartMessage.ToggledTable()).children(model.hasTable ? "Hide the values" : "Show all values"),
				model.hasTable && MetricValues(h, { props: { ...h.props, slots: model.slots } }),
			),
		)
	},
})

/** The step with this time, or the closest one that is still in the chart. */
const stepAt = ({ from, stepMs, steps }: Drawing, time: number) => Math.max(0, Math.min(steps - 1, Math.floor((time - from) / stepMs)))

const amountInGaps = ({ type, unit }: MetricSeriesItem, amount: number) => formatValue(amount, type === "sum" ? unit : null, false)

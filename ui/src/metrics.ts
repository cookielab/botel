import type { MetricGroup, MetricItem, MetricSeriesItem, MetricStats } from "./domain.ts"

// What a chart of a metric shows: which numbers, in which unit, and where. The chart itself is components/MetricChart.ts.

/** The times to choose from. The longer one is, the more the server reads, so it is asked less often. */
export const RANGES = {
	"5m": { label: "5 minutes", step: "5s", refresh: "5 seconds" },
	"15m": { label: "15 minutes", step: "15s", refresh: "5 seconds" },
	"1h": { label: "1 hour", step: "1m", refresh: "10 seconds" },
	"6h": { label: "6 hours", step: "5m", refresh: "30 seconds" },
	"1d": { label: "24 hours", step: "15m", refresh: "1 minute" },
	"7d": { label: "7 days", step: "2h", refresh: "5 minutes" },
} as const
type Range = keyof typeof RANGES
export const DEFAULT_RANGE: Range = "1h"
export const RANGE_NAMES = Object.keys(RANGES) as ReadonlyArray<Range>

// The address has a filter as `key=value`, so an equals sign in the key is escaped.
export const filterText = (key: string, value: string) => `${key.replaceAll("%", "%25").replaceAll("=", "%3D")}=${value}`
export const parseFilters = (texts: ReadonlyArray<string>) =>
	texts.flatMap((text) => {
		const end = text.indexOf("=")
		return end < 1 ? [] : [{ text, key: text.slice(0, end).replaceAll("%3D", "=").replaceAll("%25", "%"), value: text.slice(end + 1) }]
	})

const TYPES = { gauge: "Gauge", histogram: "Histogram", summary: "Summary" }
export const typeOf = ({ type, isMonotonic }: MetricItem) => (type === "sum" ? (isMonotonic === true ? "Counter" : "Up-down counter") : TYPES[type])

/** What tells a metric apart from others with its name. */
export const identityOf = ({ serviceName, name, type, unit, temporality, isMonotonic }: MetricItem) => JSON.stringify([serviceName, name, type, unit, temporality, isMonotonic])

/** One way to look at a metric. `percentiles` has a line for each, all others a line for each group. */
export interface View {
	readonly id: string
	readonly label: string
}

const percentileName = (quantile: number) => `p${Number((quantile * 100).toFixed(4))}`
const quantileNamesOf = (metric: MetricSeriesItem) => {
	const names = new Map<number, string>()
	for (const { points } of metric.groups) {
		for (const { quantiles } of points) {
			if (!quantiles) continue
			for (const { quantile } of quantiles) {
				if (!names.has(quantile)) names.set(quantile, percentileName(quantile))
			}
		}
	}
	return names
}

const viewsFor = (metric: MetricSeriesItem, isGrouped: boolean, percentiles: ReadonlyArray<string>): ReadonlyArray<View> => {
	if (metric.type === "gauge") return [{ id: "last", label: "Last value" }, { id: "average", label: "Average" }, { id: "min", label: "Minimum" }, { id: "max", label: "Maximum" }]
	if (metric.type === "sum") {
		const isCounter = metric.isMonotonic === true
		const changes = [{ id: "rate", label: isCounter ? "Rate" : "Change per second" }, { id: "increase", label: isCounter ? "Increase per step" : "Change per step" }]
		return isCounter || metric.temporality === "delta" ? changes : [{ id: "last", label: "Last value" }, ...changes]
	}
	// A group has one line, and the 95th percentile shows best what is slow.
	const first = percentiles.includes("p95") ? "p95" : percentiles.at(-1)
	const single = isGrouped ? [...percentiles.filter((name) => name === first), ...percentiles.filter((name) => name !== first)] : percentiles
	return [
		...(isGrouped || percentiles.length < 2 ? [] : [{ id: "percentiles", label: "Percentiles" }]),
		...single.map((name) => ({ id: name, label: name })),
		{ id: "average", label: "Average" },
		{ id: "count", label: "Count per step" },
	]
}

const optionsOf = (metric: MetricSeriesItem, isGrouped: boolean, wanted?: string) => {
	const quantileNames = metric.type === "summary" ? quantileNamesOf(metric) : undefined
	const percentiles = quantileNames
		? [...quantileNames.keys()].sort((a, b) => a - b).map((quantile) => quantileNames.get(quantile)!)
		: metric.type === "histogram" && metric.groups.some(({ total }) => total.p50 !== undefined) ? ["p50", "p95", "p99"] : []
	const views = viewsFor(metric, isGrouped, percentiles)
	const view = views.find(({ id }) => id === wanted) ?? views[0]!
	return { quantileNames, percentiles, views, view }
}

/** The views of a metric. The first one says most about its type. */
export const viewsOf = (metric: MetricSeriesItem, isGrouped: boolean) => optionsOf(metric, isGrouped).views

/** The view with this name, or the first one if the metric doesn't have it. */
export const viewOf = (metric: MetricSeriesItem, isGrouped: boolean, wanted: string | undefined) => optionsOf(metric, isGrouped, wanted).view

const readStat = (stats: MetricStats, stat: string, quantiles?: ReadonlyMap<string, number>): number | undefined => {
	switch (stat) {
		case "rate":
		case "increase":
		case "last":
		case "count":
		case "average":
		case "min":
		case "max":
			return stats[stat]
		case "p50":
		case "p95":
		case "p99":
			if (stats[stat] !== undefined) return stats[stat]
	}
	if (quantiles) return quantiles.get(stat)
	return stats.quantiles?.find(({ quantile }) => percentileName(quantile) === stat)?.value
}

/** What the server sorts groups by before it cuts them. */
const serverRankOf = ({ type, isMonotonic, temporality }: MetricSeriesItem) => (type === "gauge" || (type === "sum" && isMonotonic !== true && temporality === "cumulative") ? "last" : type === "sum" ? "increase" : "count")

/** The most groups in one chart. */
const MAX_GROUPS = 20

/** A line of a chart. All arrays have one entry for each step. */
export interface Line {
	readonly key: string
	readonly name: string
	readonly group: MetricGroup
	readonly values: ReadonlyArray<number | undefined>
	/** Whether the real value is that or higher. */
	readonly atLeast: ReadonlyArray<boolean>
	/** Over the whole time. For a rate it is the amount, because the time before the application started would lower the rate. */
	readonly total: number | undefined
	readonly totalAtLeast: boolean
	/** The first step that can still change. */
	readonly pending: number
	/** Whether a step that has other numbers but not this one breaks the line. */
	readonly breaks: ReadonlyArray<boolean>
}

export interface Meta {
	readonly from: string
	readonly to: string
	/** In seconds. */
	readonly step: number
}

export interface Drawing {
	readonly view: View
	/** Those with the highest totals of what is shown, highest first. */
	readonly lines: ReadonlyArray<Line>
	/** What the lines are sorted by, and what the server sorted them by before. */
	readonly rank: string
	readonly serverRank: string
	/** How many groups have no line, here and in the answer. */
	readonly cut: number
	readonly from: number
	readonly stepMs: number
	readonly steps: number
	/** The first step that can still change in one of the lines. */
	readonly pending: number
	/** The newest step with a value before `pending`, or else the newest one with a value. */
	readonly newest: number
	readonly scale: Scale
	readonly axis: Axis
}

const nameOf = (group: string | null, by: string) => (group === null ? `without ${by}` : group === "" ? "empty" : group)

export const draw = (metric: MetricSeriesItem, meta: Meta, by: string | undefined, wanted: string | undefined): Drawing => {
	const { quantileNames, percentiles, view } = optionsOf(metric, by !== undefined, wanted)
	const from = Date.parse(meta.from)
	const stepMs = meta.step * 1000
	const steps = Math.max(1, Math.ceil((Date.parse(meta.to) - from) / stepMs))

	const allPercentiles = view.id === "percentiles"
	const stats = allPercentiles ? percentiles : [view.id]
	const linesOf = (group: MetricGroup): ReadonlyArray<Line> => {
		const complete = Math.floor((Date.parse(group.completeUntil) - from) / stepMs)
		const pending = Math.max(0, Math.min(steps, complete))
		const lines = stats.map((stat) => {
			const key = allPercentiles ? stat : group.group === null ? "" : `=${group.group}`
			const name = allPercentiles ? stat : by === undefined ? view.label : nameOf(group.group, by)
			const values = Array<number | undefined>(steps).fill(undefined)
			const atLeast = Array<boolean>(steps).fill(false)
			const breaks = Array<boolean>(steps).fill(true)
			const total = readStat(group.total, stat === "rate" ? "increase" : stat)
			const totalAtLeast = group.total.atLeast?.some((name) => name === stat) ?? false
			return { key, name, group, values, atLeast, breaks, total, totalAtLeast, pending }
		})
		// The quantiles of a summary are those of its last minutes, so they go on over a step in which it sent nothing.
		const goesOn = metric.type === "summary" && group.seriesCount === 1 && view.id !== "average" && view.id !== "count"
		for (const point of group.points) {
			const step = Math.round((Date.parse(point.time) - from) / stepMs)
			if (!(step >= 0 && step < steps)) continue
			// Look up all lines in one pass over this point. The first quantile with a given rounded name wins.
			let quantiles: Map<string, number> | undefined
			if (allPercentiles && quantileNames && point.quantiles) {
				quantiles = new Map()
				for (const { quantile, value } of point.quantiles) {
					const name = quantileNames.get(quantile)!
					if (!quantiles.has(name)) quantiles.set(name, value)
				}
			}
			for (const line of lines) {
				const stat = allPercentiles ? line.key : view.id
				line.values[step] = readStat(point, stat, quantiles)
				line.atLeast[step] = point.atLeast?.some((name) => name === stat) ?? false
				line.breaks[step] = !goesOn
			}
		}
		return lines
	}
	const serverRank = serverRankOf(metric)
	// The totals of a summary have no percentiles.
	const isRanked = metric.groups.some(({ total }) => readStat(total, view.id) !== undefined)
	const totalOf = ({ total }: MetricGroup) => readStat(total, view.id) ?? -Infinity
	// Two that have none are neither above nor below each other.
	const groups = (isRanked ? metric.groups.toSorted((a, b) => (totalOf(a) === totalOf(b) ? 0 : totalOf(b) - totalOf(a))) : metric.groups).slice(0, MAX_GROUPS)
	const lines = (allPercentiles ? metric.groups.slice(0, 1) : groups).flatMap(linesOf)

	const pending = Math.min(steps, ...lines.map(({ pending }) => pending))
	let newest = -1
	let latest = 0
	let low = Infinity
	let high = -Infinity
	for (const { values } of lines) {
		values.forEach((value, step) => {
			if (value === undefined) return
			low = Math.min(low, value)
			high = Math.max(high, value)
			latest = Math.max(latest, step)
			if (step < pending) newest = Math.max(newest, step)
		})
	}
	if (low > high) low = high = 0
	// Only a level can be far from 0 and still say something, such as the memory of a process.
	const isLevel = metric.type === "gauge" || view.id === "last"
	const isFar = isLevel && low > high / 2 && high - low > high / 100
	const scale = scaleOf(view.id === "count" ? null : metric.unit, view.id === "rate", Math.max(Math.abs(low), Math.abs(high)))
	return { view, lines, rank: isRanked ? view.id : serverRank, serverRank, cut: metric.groups.length - groups.length + metric.leftOut, pending, from, stepMs, steps, newest: newest < 0 ? latest : newest, scale, axis: axisOf(isFar ? low : Math.min(0, low), Math.max(0, high), scale.size) }
}

// --- Units

interface Scale {
	readonly size: number
	readonly suffix: string
}

const SECONDS: ReadonlyArray<Scale> = [{ size: 1e-9, suffix: " ns" }, { size: 1e-6, suffix: " µs" }, { size: 1e-3, suffix: " ms" }, { size: 1, suffix: " s" }, { size: 60, suffix: " min" }, { size: 3600, suffix: " h" }, { size: 86_400, suffix: " d" }]
const BYTES: ReadonlyArray<Scale> = [{ size: 1, suffix: " B" }, { size: 1e3, suffix: " kB" }, { size: 1e6, suffix: " MB" }, { size: 1e9, suffix: " GB" }, { size: 1e12, suffix: " TB" }, { size: 1e15, suffix: " PB" }]
const NUMBERS: ReadonlyArray<Scale> = [{ size: 1, suffix: "" }, { size: 1e3, suffix: "k" }, { size: 1e6, suffix: "M" }, { size: 1e9, suffix: "G" }, { size: 1e12, suffix: "T" }]

/** The units of OpenTelemetry, which are those of UCUM, and what applications send instead. `size` is how many seconds or bytes one has. */
const UNITS = new Map<string, { readonly scales: ReadonlyArray<Scale>; readonly size: number }>([
	...([["ns", 1e-9], ["us", 1e-6], ["µs", 1e-6], ["ms", 1e-3], ["milliseconds", 1e-3], ["s", 1], ["seconds", 1], ["min", 60], ["h", 3600], ["d", 86_400]] as const).map(([name, size]) => [name, { scales: SECONDS, size }] as const),
	...([["By", 1], ["bytes", 1], ["kBy", 1e3], ["MBy", 1e6], ["GBy", 1e9], ["KiBy", 1024], ["MiBy", 1024 ** 2], ["GiBy", 1024 ** 3]] as const).map(([name, size]) => [name, { scales: BYTES, size }] as const),
])

/** How to show a value with this unit: what to divide it by, and what comes behind it. */
export const scaleOf = (unit: string | null, isRate: boolean, magnitude: number): Scale => {
	const perSecond = isRate ? "/s" : ""
	const known = unit === null ? undefined : UNITS.get(unit)
	if (known !== undefined) {
		const { size, suffix } = known.scales.findLast(({ size }) => magnitude * known.size >= size) ?? known.scales[magnitude === 0 ? known.scales.findIndex(({ size }) => size === 1) : 0]!
		return { size: size / known.size, suffix: `${suffix}${perSecond}` }
	}
	const { size, suffix } = (magnitude < 10_000 ? undefined : NUMBERS.findLast(({ size }) => magnitude >= size)) ?? NUMBERS[0]!
	// What stands in braces only says what is counted. A long one is written out above the chart.
	const name = unit === null || unit === "1" || unit.startsWith("{") ? "" : unit === "%" ? "%" : ` ${unit.length <= 16 ? unit : `${unit.slice(0, 15)}…`}`
	return { size, suffix: `${suffix}${name}${perSecond}` }
}

const grouped = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 })
const short = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 })
const formatNumber = (value: number) => {
	const size = Math.abs(value)
	if (size !== 0 && (size < 0.001 || size >= 1e9)) return value.toExponential(2)
	return size >= 1000 ? grouped.format(value) : short.format(value)
}

/** The value with three digits or more, and its unit. */
export const formatValue = (value: number, unit: string | null, isRate: boolean) => {
	const { size, suffix } = scaleOf(unit, isRate, Math.abs(value))
	return `${formatNumber(value / size)}${suffix}`
}

/** Such as 15 seconds, 5 minutes or 2 hours. */
export const formatStep = (seconds: number) => {
	const [size, noun] = seconds % 3600 === 0 ? [3600, "hour"] : seconds % 60 === 0 ? [60, "minute"] : [1, "second"]
	const count = seconds / size
	return `${count} ${noun}${count === 1 ? "" : "s"}`
}

// --- Axes

interface Axis {
	readonly low: number
	readonly high: number
	/** From bottom to top, evenly spaced. The first is `low` and the last `high`. */
	readonly ticks: ReadonlyArray<{ readonly value: number; readonly label: string }>
}

/** Three to seven round numbers around `low` and `high`, in units of `size`. */
export const axisOf = (low: number, high: number, size: number): Axis => {
	// What was sent can be close to the largest and the smallest number there is, which leaves no room to calculate.
	const [from, to] = [Math.max(low, -1e290) / size, Math.min(high, 1e290) / size]
	const span = to - from > 1e-300 ? to - from : 1
	const power = 10 ** Math.floor(Math.log10(span / 4))
	const step = [1, 2, 5, 10].map((factor) => factor * power).find((step) => span / step <= 5)!
	const first = Math.floor(from / step + 1e-9)
	const last = Math.ceil((from + span) / step - 1e-9)
	const digits = Math.min(100, Math.max(0, -Math.floor(Math.log10(step) + 1e-9)))
	const isOdd = Math.max(Math.abs(first), Math.abs(last)) * step >= 1e9 || digits > 6
	const ticks = Array.from({ length: last - first + 1 }, (_, index) => {
		const value = (first + index) * step
		return { value: value * size, label: value === 0 ? "0" : isOdd ? value.toExponential(2) : value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }) }
	})
	return { low: ticks[0]!.value, high: ticks.at(-1)!.value, ticks }
}

const MINUTES = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440]

/** At most seven round times of the clock that the reader has. */
export const timeTicks = (from: number, to: number) => {
	const minutes = MINUTES.find((minutes) => (to - from) / (minutes * 60_000) <= 7) ?? 1440
	const time = new Date(from)
	time.setHours(0, 0, 0, 0)
	const ticks: Array<Date> = []
	// Through the parts of the date, because a day can have 23 or 25 hours.
	for (; time.getTime() < to; time.setMinutes(time.getMinutes() + minutes)) if (time.getTime() >= from) ticks.push(new Date(time))
	return { ticks, isDays: minutes === 1440 }
}

// --- Lines

/** The chart is this wide and high, whatever its size on the screen. */
export const SIZE = 1000
export const xOf = ({ steps }: Pick<Drawing, "steps">, step: number) => ((step + 0.5) / steps) * SIZE
/** Within the chart, also for a number that the axis has no room for. */
export const yOf = ({ low, high }: Axis, value: number) => Math.max(0, Math.min(1, (high - value) / (high - low))) * SIZE

/** What is certain, what can still change, and values without a neighbor, which no line would show. */
export const pathsOf = (drawing: Drawing, line: Line) => {
	const paths = { done: "", pending: "", dots: "" }
	const { values, pending, breaks } = line
	let previous = -1
	let isJoined = true
	const place = (step: number) => `${xOf(drawing, step).toFixed(1)} ${yOf(drawing.axis, values[step]!).toFixed(1)}`
	const end = () => {
		if (previous >= 0 && !isJoined) paths.dots += `M${place(previous)}h0`
		previous = -1
	}
	for (let step = 0; step < values.length; step++) {
		if (values[step] === undefined) {
			if (breaks[step]) end()
			continue
		}
		const part = step >= pending ? "pending" : "done"
		const isStart = previous < 0
		// The first that can change hangs on the last certain one.
		paths[part] += isStart ? `M${place(step)}` : part === "pending" && previous < pending ? `M${place(previous)}L${place(step)}` : `L${place(step)}`
		isJoined = !isStart
		previous = step
	}
	end()
	return paths
}

/** Keeps the place of each key that is still there, so no line changes its color, and gives free places to the others. */
export const assignSlots = (slots: ReadonlyArray<string | null>, keys: ReadonlyArray<string>) => {
	const wanted = new Set(keys)
	const kept = slots.map((key) => (key !== null && wanted.has(key) ? key : null))
	const rest = keys.filter((key) => !kept.includes(key))
	return kept.map((key) => key ?? rest.shift() ?? null)
}

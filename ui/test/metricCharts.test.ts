import { expect, test } from "vitest"
import type { MetricGroup, MetricSeriesItem } from "../src/domain.ts"
import { assignSlots, axisOf, draw, filterText, formatValue, parseFilters, pathsOf, viewsOf } from "../src/metrics.ts"

const FROM = Date.parse("2026-01-01T00:00:00Z")
const at = (minute: number) => new Date(FROM + minute * 60_000).toISOString()
/** `points` by their minute. Everything up to `complete` is certain. */
const group = (points: Record<number, object>, complete = 10, fields: Partial<MetricGroup> = {}): MetricGroup => ({
	group: null, seriesCount: 1, total: {}, completeUntil: at(complete), points: Object.entries(points).map(([minute, stats]) => ({ time: at(Number(minute)), ...stats })), ...fields,
})
const metric = (fields: Partial<MetricSeriesItem>): MetricSeriesItem => ({
	name: "m", serviceName: "shop", type: "gauge", unit: null, description: null, temporality: null, isMonotonic: null, seriesCount: 1, lastPointAt: at(5), groups: [], leftOut: 0, skippedPoints: 0, ...fields,
})
const counter = (...groups: ReadonlyArray<MetricGroup>) => metric({ type: "sum", temporality: "cumulative", isMonotonic: true, groups })
/** A chart of ten minutes with a step for each. */
const chart = (of: MetricSeriesItem, by?: string, show?: string) => draw(of, { from: at(0), to: at(10), step: 60 }, by, show)
const pathOf = (of: MetricSeriesItem) => {
	const drawing = chart(of)
	return pathsOf(drawing, drawing.lines[0]!)
}

test("each type starts with the view that says most about it", () => {
	const percentiles = group({ 0: { p50: 1, p95: 2, p99: 3 } }, 10, { total: { p50: 1, p95: 2, p99: 3 } })
	const quantiles = group({ 0: { quantiles: [{ quantile: 0.5, value: 1 }, { quantile: 0.999, value: 2 }] } })
	const shown = (of: MetricSeriesItem, by?: string) => [chart(of, by).view.id, ...chart(of, by).lines.map(({ name }) => name)]
	expect(shown(counter(group({})))).toEqual(["rate", "Rate"])
	expect(shown(metric({ groups: [group({})] }))).toEqual(["last", "Last value"])
	expect(shown(metric({ type: "sum", isMonotonic: false, temporality: "cumulative", groups: [group({})] }))).toEqual(["last", "Last value"])
	// Nobody knows where a delta sum that isn't monotonic began.
	expect(shown(metric({ type: "sum", isMonotonic: false, temporality: "delta", groups: [group({})] }))).toEqual(["rate", "Change per second"])
	expect(shown(metric({ type: "histogram", groups: [percentiles] }))).toEqual(["percentiles", "p50", "p95", "p99"])
	expect(shown(metric({ type: "summary", groups: [quantiles] }))).toEqual(["percentiles", "p50", "p99.9"])
	expect(shown(metric({ type: "histogram", groups: [{ ...percentiles, group: "/cart" }, { ...percentiles, group: "" }, percentiles] }), "route")).toEqual(["p95", "/cart", "empty", "without route"])
	expect(chart(metric({ type: "summary", groups: [quantiles] })).lines[1]!.values[0]).toBe(2)
	// Without buckets there are none.
	expect(viewsOf(metric({ type: "histogram", groups: [group({ 0: { count: 1, average: 2 } })] }), false).map(({ id }) => id)).toEqual(["average", "count"])
})

test("summary lines use the first value with each rounded name in that step, after explicit percentiles", () => {
	const summary = metric({ type: "summary", groups: [group({
		0: { quantiles: [{ quantile: 0.99, value: 9 }, { quantile: 0.5000001, value: 0 }, { quantile: 0.5, value: 5 }] },
		1: { quantiles: [{ quantile: 0.95, value: 8 }] },
		2: { count: 0 },
		4: { p50: 1, p95: 2, p99: 3, quantiles: [{ quantile: 0.5, value: 5 }, { quantile: 0.95, value: 8 }, { quantile: 0.99, value: 9 }] },
	})] })
	const { lines } = chart(summary)
	expect(lines.map(({ name, values }) => [name, ...values.slice(0, 5)])).toEqual([
		["p50", 0, undefined, undefined, undefined, 1],
		["p50", 0, undefined, undefined, undefined, 1],
		["p95", undefined, 8, undefined, undefined, 2],
		["p99", 9, undefined, undefined, undefined, 3],
	])
	expect(lines[0]!.breaks.slice(0, 5)).toEqual([false, false, false, true, false])
})

test("a step without a value ends the line, and a value without neighbors is a dot", () => {
	const x = (step: number) => step * 100 + 50
	expect(pathOf(counter(group({ 0: { rate: 0 }, 1: { rate: 10 }, 4: { rate: 5 }, 6: { rate: 10 }, 7: { rate: 10 } })))).toEqual({
		done: `M${x(0)}.0 1000.0L${x(1)}.0 0.0M${x(4)}.0 500.0M${x(6)}.0 0.0L${x(7)}.0 0.0`,
		pending: "",
		dots: `M${x(4)}.0 500.0h0`,
	})
	// A minute in which nothing was recorded has no percentile, so nothing leads over it either.
	const histogram = metric({ type: "histogram", groups: [group({ 0: { count: 1, p50: 1 }, 1: { count: 0 }, 2: { count: 1, p50: 1 } }, 10, { total: { p50: 1 } })] })
	expect(pathOf(histogram).dots.match(/M/g)).toHaveLength(2)
	// The quantiles of a summary are those of its last minutes, so they go on over a step without a point, but not over a gap.
	const quantiles = [{ quantile: 0.5, value: 1 }]
	expect(pathOf(metric({ type: "summary", groups: [group({ 0: { count: 1, quantiles }, 1: { count: 1 }, 2: { count: 1, quantiles }, 4: { count: 1, quantiles }, 5: { count: 1, quantiles } })] })).done.match(/M/g)).toHaveLength(2)
})

test("steps that can still change are a path of their own and aren't what the chart reads out", () => {
	const drawing = chart(counter(group({ 0: { rate: 10 }, 1: { rate: 10 }, 2: { rate: 5 }, 3: { rate: 0 } }, 2.5)))
	expect(pathsOf(drawing, drawing.lines[0]!)).toEqual({ done: "M50.0 0.0L150.0 0.0", pending: "M150.0 0.0L250.0 500.0L350.0 1000.0", dots: "" })
	expect(drawing.newest).toBe(1)
	// If nothing is certain yet, the newest value has to do.
	expect(chart(counter(group({ 0: { rate: 1 }, 1: { rate: 2 } }, 0.5))).newest).toBe(1)
})

test("the chart reads out a step that is complete for all lines, not only for the fastest process", () => {
	expect(chart(counter(group({ 0: { rate: 20 }, 1: { rate: 20 }, 2: { rate: 10 }, 3: { rate: 10 } }, 2, { group: "/cart" }), group({ 0: { rate: 1 }, 1: { rate: 1 }, 2: { rate: 1 }, 3: { rate: 1 } }, 4, { group: "/admin" })), "route").newest).toBe(1)
})

test("the groups with the highest values of what is shown are drawn first, and the others are counted", () => {
	const route = (index: number) => group({ 0: { count: 100 - index, p95: index } }, 10, { group: `/${index}`, total: { count: 100 - index, p50: 1, p95: index, p99: index } })
	const histogram = metric({ type: "histogram", groups: Array.from({ length: 30 }, (_, index) => route(index)), leftOut: 5 })
	const names = (show?: string) => chart(histogram, "route", show).lines.map(({ name }) => name)
	expect(names()).toHaveLength(20)
	expect(names().slice(0, 2)).toEqual(["/29", "/28"])
	expect(names("count").slice(0, 2)).toEqual(["/0", "/1"])
	expect(chart(histogram, "route").cut).toBe(15)
	// The totals of a summary have no percentiles, so those keep the order of the server.
	const quantiles = [{ quantile: 0.5, value: 1 }]
	expect(chart(metric({ type: "summary", groups: [group({ 0: { quantiles } }, 10, { group: "b" }), group({ 0: { quantiles } }, 10, { group: "a" })] }), "route").lines.map(({ name }) => name)).toEqual(["b", "a"])
})

test("rates and counts start at 0, and only a level that is far from it does not", () => {
	const ends = (of: MetricSeriesItem, show?: string) => {
		const { axis: { low, high } } = chart(of, undefined, show)
		return [low, high]
	}
	expect(ends(counter(group({ 0: { rate: 100 }, 1: { rate: 101 } })))).toEqual([0, 150])
	expect(ends(metric({ type: "histogram", groups: [group({ 0: { count: 90, average: 90 }, 1: { count: 91, average: 91 } })] }), "count")).toEqual([0, 100])
	expect(ends(metric({ groups: [group({ 0: { last: 500 }, 1: { last: 520 } })] }))).toEqual([500, 520])
	expect(ends(metric({ groups: [group({ 0: { last: 5 }, 1: { last: 20 } })] }))).toEqual([0, 20])
	// Noise doesn't fill the chart.
	expect(ends(metric({ groups: [group({ 0: { last: 500 }, 1: { last: 501 } })] }))).toEqual([0, 600])
	expect(ends(metric({ groups: [group({ 0: { last: -3 }, 1: { last: 2 } })] }))).toEqual([-3, 2])
	expect(ends(counter(group({ 0: { rate: 0 } })))[0]).toBe(0)
})

test("the largest and the smallest numbers make a chart too", () => {
	for (const [low, high] of [[-1.79e308, 1.79e308], [0, 5e-324], [5e-324, 1.79e308], [1e15, 1e15 + 1], [0, 0]] as const) {
		for (const unit of [null, "s", "GiBy", "ns"]) {
			const drawing = chart(metric({ unit, groups: [group({ 0: { last: low }, 1: { last: high } })] }))
			expect(drawing.axis.ticks.length).toBeGreaterThan(1)
			expect(drawing.axis.ticks.length).toBeLessThan(9)
			expect(pathsOf(drawing, drawing.lines[0]!).done).toMatch(/^M50\.0 \d+\.\dL150\.0 \d+\.\d$/)
		}
	}
})

test("values have a unit that fits their size", () => {
	expect([
		formatValue(0.0123, "s", false), formatValue(90_000, "ms", false), formatValue(0, "ms", false), formatValue(1536, "By", false), formatValue(2, "MiBy", false),
		formatValue(2_500_000, "By", true), formatValue(12.345, "1", true), formatValue(3, "{request}", false), formatValue(1234, null, false), formatValue(1_234_567, null, false),
		formatValue(45.678, "%", false), formatValue(21.5, "Cel", false), formatValue(2, "furlongs per fortnight", false), formatValue(-0.5, "s", false),
	]).toEqual(["12.3 ms", "1.5 min", "0 s", "1.54 kB", "2.1 MB", "2.5 MB/s", "12.3/s", "3", "1,234", "1.23M", "45.7%", "21.5 Cel", "2 furlongs per fo…", "-500 ms"])
	expect(axisOf(0, 0.42, 1e-3).ticks.map(({ label }) => label)).toEqual(["0", "100", "200", "300", "400", "500"])
})

test("filters come back from the address as they were", () => {
	for (const [key, value] of [["http.route", "/a=b&c"], ["a=b", ""], ["100%", "%3D"], ["%3D=", "="]] as const) {
		expect(parseFilters([filterText(key, value)])).toEqual([{ text: filterText(key, value), key, value }])
	}
	expect(parseFilters(["nothing", "=x"])).toEqual([])
})

test("a line keeps its color when others come, go or change places", () => {
	const first = assignSlots([null, null, null], ["a", "b"])
	expect(first).toEqual(["a", "b", null])
	expect(assignSlots(first, ["b", "c", "a", "d"])).toEqual(["a", "b", "c"])
	expect(assignSlots(first, ["b", "d"])).toEqual(["d", "b", null])
})

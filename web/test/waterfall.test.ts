import { Effect } from "effect"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { expect, test } from "vitest"
import { TrackTimeline, Waterfall, WaterfallEvents, WaterfallMessage } from "../src/components/Waterfall.ts"
import type { TraceSpanItem } from "../src/domain.ts"
import { pan, ticks, treeOf, visibleRows, zoom } from "../src/waterfall.ts"
import { namesOf, runPlay } from "./play.ts"
import { span, START } from "./spans.ts"

/** What the server sends for a request with three calls, one of which has a call of its own. */
const nested = [
	span("request", 0, 0, { durationMs: 1000 }),
	span("query", 1, 100, { serviceName: "database" }),
	span("render", 1, 300, { durationMs: 600 }),
	span("template", 2, 400),
	span("respond", 1, 900),
]

const mount = (spans: ReadonlyArray<TraceSpanItem>, selected: string | null = null) =>
	HtmlPlay.make(Waterfall, { spans, startedAt: START, durationMs: 1000, selected, logCounts: { render: 2 } })

const grid = HtmlLocator.role("treegrid")
const row = (name: string) => HtmlLocator.role("row", { name: new RegExp(`\\b${name}\\b`) })
const bar = (name: string) => Locator.inside(row(name), Locator.attr("data-bar"))
const selected = (spanId: string | null) => WaterfallEvents.Selected({ spanId })

test("spans are nested, with their service, duration and logs", () =>
	runPlay(Effect.gen(function* () {
		const play = yield* mount(nested)
		expect(namesOf(play, "row")).toEqual([
			"request, shop, 1.00s",
			"query, database, 100ms",
			"render, shop, 600ms, 2 logs",
			"template, shop, 100ms",
			"respond, shop, 100ms",
		])
		for (const [name, level] of [["request", "1"], ["render", "2"], ["template", "3"]] as const) {
			yield* play.expect(row(name)).toHaveAttribute("aria-level", level)
		}
		yield* play.expect(bar("render")).toHaveStyle({ left: "min(30.000%, 100% - 3px)", width: "60.000%" })
	})))

test("a collapsed span hides what is below it and nothing else", () =>
	runPlay(Effect.gen(function* () {
		const play = yield* mount(nested)
		yield* play.click(HtmlLocator.role("button", { name: "Collapse 1 span below" }))
		yield* play.expect(row("template")).toBeAbsent()
		yield* play.expect(row("respond")).toExist()
		yield* play.expect(row("render")).toHaveAttribute("aria-expanded", "false")
		yield* play.click(HtmlLocator.role("button", { name: "Expand 1 span below" }))
		yield* play.expect(row("template")).toExist()
		// The button does not select its row.
		expect(play.root.emitted).toEqual([])
	})))

test("the arrow keys move, collapse, expand and go to the parent", () =>
	runPlay(Effect.gen(function* () {
		const play = yield* mount(nested, "template")
		yield* play.keydown(grid, "ArrowDown")
		yield* play.keydown(grid, "k")
		yield* play.keydown(grid, "ArrowLeft")
		yield* play.keydown(grid, "Escape")
		expect(play.root.emitted).toEqual([selected("respond"), selected("render"), selected("render"), selected(null)])
		// Ctrl and minus is the zoom of the browser.
		yield* play.keydown(grid, "-", { ctrl: true })
		yield* play.expectIgnored()
	})))

test("a span hidden by a collapsed one is left through that one", () =>
	runPlay(Effect.gen(function* () {
		const play = yield* mount(nested, "template")
		yield* play.click(HtmlLocator.role("button", { name: "Collapse 1 span below" }))
		yield* play.keydown(grid, "ArrowDown")
		expect(play.root.emitted).toEqual([selected("respond")])
	})))

test("the active row for screen readers is one that is drawn", () =>
	runPlay(Effect.gen(function* () {
		const play = yield* mount(nested, "template")
		yield* play.expect(grid).toHaveAttribute("aria-activedescendant", "span-3")
		yield* play.click(HtmlLocator.role("button", { name: "Collapse 1 span below" }))
		yield* play.expect(row("render")).toHaveAttribute("id", "span-2")
		yield* play.expect(grid).toHaveAttribute("aria-activedescendant", "span-2")
	})))

test("zoom keeps its anchor, clips the bars and can be moved and reset", () =>
	runPlay(Effect.gen(function* () {
		const play = yield* mount(nested)
		// Half of the trace, around its middle: 250 ms to 750 ms.
		yield* play.mounted(TrackTimeline, WaterfallMessage.Zoomed({ anchor: 0.5, factor: 0.5 }))
		yield* play.expect(bar("request")).toHaveStyle({ left: "min(0.000%, 100% - 3px)", width: "100.000%" })
		yield* play.expect(bar("render")).toHaveStyle({ left: "min(10.000%, 100% - 3px)", width: "90.000%" })
		yield* play.expect(bar("query")).toBeAbsent()
		yield* play.mounted(TrackTimeline, WaterfallMessage.Panned({ fraction: -5 }))
		yield* play.expect(bar("query")).toHaveStyle({ left: "min(20.000%, 100% - 3px)", width: "20.000%" })
		yield* play.click(HtmlLocator.role("button", { name: "Reset 2.0×" }))
		yield* play.expect(bar("query")).toHaveStyle({ width: "10.000%" })
		yield* play.keydown(grid, "+")
		yield* play.expect(HtmlLocator.role("button", { name: "Reset 1.5×" })).toExist()
	})))

test("a missing parent holds its children and says that it is an error", () =>
	runPlay(Effect.gen(function* () {
		const play = yield* mount([span("[missing parent 0a1b]", 0, 0, { spanId: "0a1b", status: "error", warnings: ["missing span"] }), span("orphan", 1, 0, { parentSpanId: "0a1b" })])
		expect(namesOf(play, "row")).toEqual(["error, [missing parent 0a1b], shop, 100ms", "orphan, shop, 100ms"])
	})))

test("a running span says so and has an open bar", () =>
	runPlay(Effect.gen(function* () {
		const play = yield* mount([span("import", 0, 0, { isRunning: true, durationMs: 1000 }), span("download", 1, 0)])
		expect(namesOf(play, "row")[0]).toBe("import, shop, 1.00s, running")
		yield* play.expect(bar("import")).toHaveAttribute("data-bar", "running")
		yield* play.expect(bar("download")).toHaveAttribute("data-bar", "done")
	})))

test("spans whose parents form a circle can be collapsed", () => {
	const circle = [span("a", 0, 0, { parentSpanId: "b" }), span("b", 1, 0, { parentSpanId: "a" }), span("other", 0, 0)]
	const { ends, parents } = treeOf(circle)
	expect([ends, parents]).toEqual([[2, 2, 3], [-1, 0, -1]])
	expect(visibleRows(circle, ends, new Set(["a"]))).toEqual([0, 2])
})

test("the view stays inside the trace", () => {
	expect(zoom({ start: 0, end: 100 }, 1000, 1, 100)).toEqual({ start: 0, end: 1000 })
	expect(pan({ start: 800, end: 900 }, 1000, 5)).toEqual({ start: 900, end: 1000 })
	const deepest = zoom({ start: 500, end: 500.2 }, 1000, 0.5, 0.0001)
	expect(deepest.end - deepest.start).toBeCloseTo(0.1)
})

test.for([
	[{ start: 0, end: 840 }, ["0ms", "200ms", "400ms", "600ms", "800ms"]],
	[{ start: 1200, end: 1202 }, ["1.2000s", "1.2005s", "1.2010s", "1.2015s", "1.2020s"]],
	[{ start: 0, end: 150_000 }, ["0m 00s", "0m 30s", "1m 00s", "1m 30s", "2m 00s", "2m 30s"]],
	[{ start: 0, end: 1 }, ["0.0ms", "0.2ms", "0.4ms", "0.6ms", "0.8ms", "1.0ms"]],
] as const)("the scale of %o has round labels", ([view, labels]) => {
	const marks = ticks(view, 5)
	expect(marks.flatMap(({ label }) => label ?? [])).toEqual(labels)
	expect(marks.filter(({ half }) => half).length).toBeGreaterThanOrEqual(labels.length - 1)
})

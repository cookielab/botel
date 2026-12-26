import type { TraceSpanItem } from "./domain.ts"

/** The part of a trace that the timeline shows, in milliseconds from its start. */
export interface View {
	readonly start: number
	readonly end: number
}

/** At most this many times the whole trace. */
const MAX_ZOOM = 10_000

/** The view after zooming at `anchor`, a fraction of the view that stays in place. A `factor` below 1 zooms in. */
export const zoom = (view: View, duration: number, anchor: number, factor: number): View => {
	const length = view.end - view.start
	const next = Math.min(duration, Math.max(duration / MAX_ZOOM, length * factor))
	return at(view.start + anchor * (length - next), next, duration)
}

/** The view after moving it by a fraction of its length. */
export const pan = (view: View, duration: number, fraction: number): View => {
	const length = view.end - view.start
	return at(view.start + fraction * length, length, duration)
}

const at = (start: number, length: number, duration: number): View => {
	const inside = Math.max(0, Math.min(start, duration - length))
	return { start: inside, end: inside + length }
}

/**
 * For each span the index of its parent, or -1, and the index after its last descendant. The server sends the spans in
 * tree order with their depth, so the descendants are the deeper ones that follow. Unlike parent IDs, that holds for
 * missing parents and for circles.
 */
export const treeOf = (spans: ReadonlyArray<TraceSpanItem>) => {
	const ends = new Array<number>(spans.length).fill(spans.length)
	const open: Array<number> = []
	const parents = spans.map(({ depth }, index) => {
		while (open.length > 0 && spans[open.at(-1)!]!.depth >= depth) ends[open.pop()!] = index
		const parent = open.at(-1) ?? -1
		open.push(index)
		return parent
	})
	return { ends, parents }
}

/** Map between visible rows and span indices. A collapsed ancestor stands in for any span it hides. */
export const visibleRows = (spans: ReadonlyArray<TraceSpanItem>, ends: ReadonlyArray<number>, collapsed: ReadonlySet<string>) => {
	if (collapsed.size === 0) {
		return { length: spans.length, spanAt: (row: number) => row, rowOf: (index: number) => index }
	}
	const rows: Array<number> = []
	for (let index = 0; index < spans.length; index = collapsed.has(spans[index]!.spanId) ? ends[index]! : index + 1) rows.push(index)
	return {
		length: rows.length,
		spanAt: (row: number) => rows[row]!,
		rowOf: (index: number) => rows.findLastIndex((visible) => visible <= index),
	}
}

/** The services of a trace in the order in which they start, so each keeps its color while the trace grows. */
export const servicesOf = (spans: ReadonlyArray<TraceSpanItem>): ReadonlyArray<string> => {
	const first = new Map<string, number>()
	for (const { serviceName, startTime } of spans) {
		first.set(serviceName, Math.min(first.get(serviceName) ?? Infinity, startTime.getTime()))
	}
	return [...first].sort(([a, x], [b, y]) => x - y || (a < b ? -1 : 1)).map(([name]) => name)
}

const LONG_STEPS = [10, 30, 60, 120, 300, 600, 1800, 3600, 7200, 21_600, 43_200, 86_400].map((seconds) => seconds * 1000)

/** A round distance between two labels on the scale, so that about `count` of them fit. */
const stepFor = (length: number, count: number) => {
	const rough = length / count
	if (rough > 5000) return LONG_STEPS.find((step) => step >= rough) ?? 86_400_000 * Math.ceil(rough / 86_400_000)
	const power = 10 ** Math.floor(Math.log10(rough))
	return power * ([1, 2, 5].find((step) => step * power >= rough) ?? 10)
}

const formatTick = (ms: number, step: number, end: number) => {
	if (end >= 60_000 && step >= 1000) {
		const seconds = Math.round(ms / 1000)
		return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
	}
	const [unit, size] = end >= 1000 ? ["s", 1000] : ["ms", 1]
	return `${(ms / size).toFixed(Math.max(0, -Math.floor(Math.log10(step / size) + 1e-9)))}${unit}`
}

interface Tick {
	/** Where it is in the view, from 0 to 1. */
	readonly at: number
	/** Only one mark in ten has one. */
	readonly label: string | null
	/** Halfway between two labels. */
	readonly half: boolean
}

/** The marks of the scale above the timeline: ten to a step. */
export const ticks = (view: View, count: number): ReadonlyArray<Tick> => {
	const length = view.end - view.start
	const step = stepFor(length, count)
	const marks: Array<Tick> = []
	for (let mark = Math.ceil((view.start / step) * 10 - 1e-6); ; mark++) {
		const ms = (mark * step) / 10
		const at = (ms - view.start) / length
		if (at > 1 + 1e-9) return marks
		marks.push({ at, label: mark % 10 === 0 ? formatTick(ms, step, view.end) : null, half: mark % 10 === 5 })
	}
}

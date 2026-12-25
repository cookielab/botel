import { expect, test } from "vitest"
import { breadcrumbsOf, entriesOf, exceptionsOf, flatEntriesOf, otherFieldsOf } from "../src/errors.ts"

const frame = (fn: string, lineno: number, more: Record<string, unknown> = {}) => ({ filename: "/a.js", function: fn, lineno, colno: 3, in_app: true, ...more })
const library = (fn: string) => frame(fn, 1, { filename: "/node_modules/x.js", in_app: false })
const thrown = (type: string, frames: ReadonlyArray<unknown>, mechanism?: unknown) => ({ type, value: `${type}!`, mechanism, stacktrace: { frames } })
/** Runs of frames as their names, with those of libraries in brackets. */
const runsOf = (event: Record<string, unknown>) =>
	exceptionsOf(event).items.map(({ type, value, relation, runs }) => [type, value, relation && `${relation.kind} ${relation.type}`, runs.map(({ isApp, frames }) => (isApp ? frames.map(({ name }) => name) : [frames.map(({ name }) => name)])).flat()])

test("exceptions begin with the one that was reported and with the frame that threw, and libraries are apart", () => {
	const cause = thrown("KeyError", [frame("load", 1)], { source: "__cause__", exception_id: 1, parent_id: 0 })
	const outer = thrown("PriceError", [library("run"), library("emit"), frame("main", 1), library("map"), frame("total", 2)], { exception_id: 0 })
	const expected = [["PriceError", "PriceError!", null, ["total", ["map"], "main", ["emit", "run"]]], ["KeyError", "KeyError!", "Cause of PriceError", ["load"]]]
	expect(runsOf({ exception: { values: [cause, outer] } })).toEqual(expected)
	// Without an object around the list, and without IDs.
	expect(runsOf({ exception: [{ ...cause, mechanism: null }, { ...outer, mechanism: null }] })).toEqual(expected)
})

test("the exceptions of a group belong to it, wherever they are in the list", () => {
	const one = (type: string, id: number, parent: number, source: string) => thrown(type, [], { exception_id: id, parent_id: parent, source })
	const event = { exception: { values: [one("OSError", 3, 2, "__cause__"), one("ValueError", 2, 0, "exceptions[1]"), one("TypeError", 1, 0, "exceptions[0]"), thrown("ExceptionGroup", [], { exception_id: 0, is_exception_group: true })] } }
	expect(runsOf(event).map(([type, , relation]) => [type, relation])).toEqual([["ExceptionGroup", null], ["TypeError", "Part of ExceptionGroup"], ["ValueError", "Part of ExceptionGroup"], ["OSError", "Cause of ValueError"]])
})

test("frames of the application are those that say so, or else those that say nothing", () => {
	const of = (frames: ReadonlyArray<unknown>) => runsOf({ exception: { values: [thrown("E", frames)] } })[0]![3]
	expect(of([frame("a", 1, { in_app: undefined }), frame("b", 1)])).toEqual(["b", ["a"]])
	expect(of([frame("a", 1, { in_app: undefined }), library("b")])).toEqual([["b"], "a"])
	expect(of([frame("a", 1, { filename: "http://x/node_modules/a.js" }), frame("b", 1)])).toEqual(["b", ["a"]])
})

test("a message has the stack of its thread, and a crash that of the thread that crashed", () => {
	const threads = { values: [{ id: 1, stacktrace: { frames: [frame("other", 1)] } }, { current: true, stacktrace: { frames: [frame("now", 1)] } }] }
	expect(runsOf({ message: "the queue is long", threads })).toEqual([[null, "the queue is long", null, ["now"]]])
	expect(runsOf({ logentry: { message: "%s is long", formatted: "it is long" }, threads: { values: [...threads.values, { crashed: true, stacktrace: { frames: [frame("bad", 1)] } }] } })).toEqual([[null, "it is long", null, ["bad"]]])
	expect(runsOf({})).toEqual([[null, null, null, []]])
	const [crash] = exceptionsOf({ exception: { values: [thrown("SIGSEGV", [{ instruction_addr: "0x1f", package: "/usr/lib/libc.so" }])] } }).items
	expect(crash!.runs[0]!.frames[0]).toMatchObject({ name: "0x1f", place: "/usr/lib/libc.so" })
})

test("the line that failed has its number and the name at the column, also in minified code", () => {
	const sourceOf = (more: Record<string, unknown>) => exceptionsOf({ exception: { values: [thrown("E", [frame("f", 42, more)])] } }).items[0]!.runs[0]!.frames[0]!
	const read = sourceOf({ colno: 8, pre_context: ["a", "b"], context_line: "return row.price", post_context: ["c"] })
	expect(read.source).toEqual([{ number: 40, text: "a" }, { number: 41, text: "b" }, { number: 42, text: "return ", failed: ["row", ".price"] }, { number: 43, text: "c" }])
	expect([read.failedLine, read.place]).toEqual([2, "/a.js:42:8"])
	// Python sends no column.
	expect(sourceOf({ colno: undefined, context_line: "x" })).toMatchObject({ place: "/a.js:42", source: [{ number: 42, text: "x" }] })
	const line = `${"x;".repeat(5000)}t.price;${"y;".repeat(5000)}`
	const { source: [cut] } = sourceOf({ colno: 10_001, context_line: line })
	expect([cut!.failed![0], cut!.text.length + cut!.failed!.join("").length < 310, cut!.text.startsWith("…"), cut!.failed![1].startsWith(".price;y;")]).toEqual(["t", true, true, true])
})

test("what the SDKs send in several forms is read in each, and nothing disappears", () => {
	const crumbs = [{ timestamp: 1_800_000_000.5, type: "http", data: { status_code: 500 } }, { timestamp: "2027-01-15T08:00:01.000Z", category: "cart", level: "info", message: "added" }]
	for (const breadcrumbs of [crumbs, { values: crumbs }]) {
		expect(breadcrumbsOf({ breadcrumbs }).items.map(({ time, category, message, data }) => [time?.toISOString(), category, message, data.items])).toEqual([
			["2027-01-15T08:00:00.500Z", "http", null, [["status_code", "500"]]],
			["2027-01-15T08:00:01.000Z", "cart", "added", []],
		])
	}
	expect(entriesOf([["a", "1"], ["b", 2]], "tags").items).toEqual([["a", "1"], ["b", "2"]])
	expect(entriesOf("odd", "tags").items).toEqual([["tags", "odd"]])
	expect(flatEntriesOf({ url: "/x", headers: { accept: "*/*" }, cookies: [["sid", "1"]], data: ["a"] }, "request").items).toEqual([["url", "/x"], ["headers.accept", "*/*"], ["cookies.sid", "1"], ["data", "[\n  \"a\"\n]"]])
	expect(otherFieldsOf({ event_id: "1", tags: {}, sdk: { name: "x" }, odd: 1 }).items).toEqual([["tags", "{}"], ["sdk", "{\n  \"name\": \"x\"\n}"], ["odd", "1"]])
	// A message beside an exception isn't in the heading.
	expect(otherFieldsOf({ message: "while paying", exception: { values: [thrown("E", [])] } }).items).toEqual([["message", "while paying"]])
	expect(otherFieldsOf({ message: "hi", exception: { values: [{ value: "hi" }] } }).items).toEqual([])
})

test("what is missing is counted, and an empty object keeps its name", () => {
	const entries = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, key) => [`k${key}`, 1]))
	const { items, missing } = flatEntriesOf({ a: entries(600), b: entries(600), c: entries(5000), d: 1 }, "x")
	expect([items.length, missing]).toEqual([1000, 5201])
	expect(flatEntriesOf({ url: "/x", headers: {}, cookies: [] }, "request").items).toEqual([["url", "/x"], ["headers", "{}"], ["cookies", "[]"]])
	expect(otherFieldsOf({ tags: {}, request: null, user: { id: 1 } }).items).toEqual([["tags", "{}"], ["request", "null"]])
})

test("a number that JavaScript rounds says so, wherever it is", () => {
	const user = JSON.parse(`{"id":1234567890123456789,"small":-9007199254740991,"part":0.5,"huge":1e999,"list":[{"id":1234567890123456789}]}`)
	const rounded = "1234567890123456800 (rounded, the JSON has the exact number)"
	expect(flatEntriesOf(user, "user").items).toEqual([["id", rounded], ["small", "-9007199254740991"], ["part", "0.5"], ["huge", "Infinity (rounded, the JSON has the exact number)"], ["list", `[\n  {\n    "id": "${rounded}"\n  }\n]`]])
})

test("fields of any type and lists of any length are read without failing", () => {
	for (const odd of [1, "x", [], {}, [1], [null], [[1]], { values: 1 }, { values: [1, "a", { stacktrace: { frames: [1, null, {}] } }, { stacktrace: 1, mechanism: 2 }] }, null]) {
		const event = { exception: odd, breadcrumbs: odd, threads: odd, stacktrace: odd, message: odd, logentry: odd, request: odd, odd }
		expect(exceptionsOf(event).items.length).toBeGreaterThan(0)
		breadcrumbsOf(event)
		flatEntriesOf(odd, "x")
		otherFieldsOf(event)
	}
	const [deep] = exceptionsOf({ exception: { values: [thrown("E", Array.from({ length: 5000 }, (_, at) => frame(`f${at}`, 1)))] } }).items
	expect([deep!.runs[0]!.frames.length, deep!.runs[0]!.frames[0]!.name, deep!.missing]).toEqual([1000, "f4999", 4000])
	expect(flatEntriesOf(Object.fromEntries(Array.from({ length: 30 }, (_, at) => [`c${at}`, Object.fromEntries(Array.from({ length: 100 }, (_, key) => [`k${key}`, 1]))])), "x")).toMatchObject({ items: { length: 1000 } })
})

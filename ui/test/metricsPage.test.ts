import { Deferred, Effect } from "effect"
import { TestClock } from "effect/testing"
import { HtmlLocator } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { expect, test, vi } from "vitest"
import { draw } from "../src/metrics.ts"
import { fakeServer, filtersOf, follow, heading, list, open, text } from "./fakeServer.ts"
import { namesOf } from "./play.ts"
import { START } from "./spans.ts"

vi.mock("../src/metrics.ts", { spy: true })

const at = (minute: number) => new Date(START + minute * 60_000).toISOString()
const item = (fields: Record<string, unknown> = {}) => ({
	name: "requests", serviceName: "shop", type: "sum", unit: "{request}", description: null, temporality: "cumulative", isMonotonic: true, seriesCount: 3, lastPointAt: at(0), ...fields,
})
/** A group with a rate for each minute, of which the last one can still change. */
const group = (name: string | null, rates: ReadonlyArray<number>, fields: Record<string, unknown> = {}) => ({
	group: name, seriesCount: 1, total: { increase: 60, rate: 1 }, completeUntil: at(rates.length - 1), points: rates.map((rate, minute) => ({ time: at(minute), rate, increase: rate * 60 })), ...fields,
})
const answer = (metrics: ReadonlyArray<unknown>, meta: Record<string, unknown> = {}) => Response.json({ data: metrics, meta: { from: at(0), to: at(4), step: 60, truncated: false, ...meta } })
const series = (groups: ReadonlyArray<unknown>, fields: Record<string, unknown> = {}) => ({ ...item(), groups, leftOut: 0, skippedPoints: 0, ...fields })
const attributes = () => Response.json(list([{ key: "route", valueCount: 2, values: [{ value: "/cart", count: 1 }, { value: "/pay=x", count: 1 }] }, { key: "service.name", valueCount: 1, values: [{ value: "shop", count: 2 }] }]))

const PATH = "/api/metrics/series"
const asked = (server: ReturnType<typeof fakeServer>) => server.asked.filter(({ pathname }) => pathname === PATH)
const slider = HtmlLocator.role("slider")
const select = (name: string) => HtmlLocator.role("combobox", text(name))

test("the list has the metrics of a service, and each leads to its chart", () => {
	const server = fakeServer({
		"/api/metrics": ({ searchParams }) => Response.json(list(searchParams.get("service") === "mail" ? [] : [item(), item({ name: "latency", type: "histogram", unit: "ms", description: "How long it took" })])),
		[PATH]: () => answer([series([group(null, [1, 2, 3, 4])])]),
	})
	return open("/metrics", server, (play, address) =>
		Effect.gen(function* () {
			expect(namesOf(play, "row", /requests|latency/)).toEqual([expect.stringMatching(/requests.*shop.*Counter.*\{request\}/), expect.stringMatching(/latency.*How long it took.*Histogram.*ms/)])
			expect(play.root.head().title).toBe("Metrics - Botel")
			yield* follow(play, "mail")
			yield* play.expect(heading("No metrics of mail")).toExist()
			yield* follow(play, "Show all metrics")
			yield* follow(play, "requests")
			expect(address()).toBe("/metrics?service=shop&name=requests")
			yield* play.expect(heading("requests")).toExist()
			expect(play.root.head().title).toBe("requests of shop - Botel")
		}))
})

test("the catalog clock waits for a changing label, follows a refresh and catches up when visible", () => {
	let point = -7_200_000
	const server = fakeServer({ "/api/metrics": () => Response.json(list([item({ lastPointAt: new Date(point).toISOString() })])) })
	return open("/metrics", server, (play) =>
		Effect.gen(function* () {
			const ticks = () => play.root.log().filter((entry) => entry._tag === "Update" && entry.source._tag === "Subscription" && entry.source.name === "clock").length
			const age = (label: string) => play.expect(HtmlLocator.role("cell", text(label))).toExist()
			const initial = ticks()
			yield* TestClock.adjust("4 seconds")
			yield* age("2h ago")
			expect(ticks()).toBe(initial)

			point = 5000
			yield* play.click(HtmlLocator.role("button", text("Refresh")))
			yield* age("just now")
			yield* TestClock.adjust("1 second")
			yield* age("just now")
			yield* TestClock.adjust("1 second")
			yield* age("1s ago")
			const visibility = (yield* TestHost.TestHost).visibility
			const subscribe = visibility.subscribe
			const removed = vi.fn()
			vi.spyOn(visibility, "subscribe").mockImplementation((listener) => {
				const stop = subscribe(listener)
				return () => {
					removed()
					stop()
				}
			})
			yield* TestHost.setVisible(false)
			const hidden = ticks()
			yield* TestClock.adjust("58 seconds")
			expect(ticks()).toBe(hidden)
			yield* TestHost.setVisible(true)
			yield* age("59s ago")
			expect(removed).toHaveBeenCalledOnce()
			yield* TestClock.adjust("1 second")
			yield* age("1m ago")
		}))
})

test("staggered last points keep aging across hour and day boundaries after a failed refresh", () => {
	const rows = [
		item({ lastPointAt: new Date(1250 - 3_600_000).toISOString() }),
		item({ name: "latency", lastPointAt: new Date(1500 - 86_400_000).toISOString() }),
	]
	let failed = false
	const server = fakeServer({ "/api/metrics": () => (failed ? new Response("", { status: 400 }) : Response.json(list(rows))) })
	return open("/metrics", server, (play) =>
		Effect.gen(function* () {
			failed = true
			yield* play.click(HtmlLocator.role("button", text("Refresh")))
			yield* play.expect(Locator.text("This is the last answer")).toExist()
			yield* play.expect(HtmlLocator.role("cell", text("59m ago"))).toExist()
			yield* play.expect(HtmlLocator.role("cell", text("23h ago"))).toExist()
			yield* TestClock.adjust("1250 millis")
			yield* play.expect(HtmlLocator.role("cell", text("1h ago"))).toExist()
			yield* TestClock.adjust("1 second")
			yield* play.expect(HtmlLocator.role("cell", text("1d ago"))).toExist()
		}))
})

test("time, group, filters and view go into the address, and all but the view to the server", () => {
	const server = fakeServer({ [PATH]: () => answer([series([group("/cart", [1, 2, 3, 4]), group("/pay=x", [1, 1, 1, 1])])]), "/api/metrics/attributes": attributes })
	return open("/metrics?service=shop&name=requests", server, (play, address) =>
		Effect.gen(function* () {
			yield* play.change(select("Group by"), "route")
			expect(asked(server).at(-1)!.search).toBe("?name=requests&service=shop&groupBy=attr.route&lookback=1h&step=1m&limit=100")
			yield* play.change(select("Filter by"), "route")
			yield* play.change(select("is"), "=/pay=x")
			expect(address()).toBe("/metrics?service=shop&name=requests&attr=route%3D%2Fpay%3Dx&by=route")
			expect(asked(server).at(-1)!.searchParams.get("attr.route")).toBe("/pay=x")
			yield* follow(play, "24 hours")
			expect([asked(server).at(-1)!.searchParams.get("lookback"), asked(server).at(-1)!.searchParams.get("step")]).toEqual(["1d", "15m"])
			const before = asked(server).length
			yield* play.change(select("Show"), "increase")
			expect(address()).toContain("show=increase")
			expect(asked(server)).toHaveLength(before)
			yield* follow(play, "Remove the filter route = /pay=x")
			yield* follow(play, "Only this: /cart")
			// The one that is left has no groups.
			expect(address()).toBe("/metrics?service=shop&name=requests&attr=route%3D%2Fcart&show=increase&range=1d")
		}))
})

test("the chart is read with the keys: the time, the value and the line", () => {
	vi.mocked(draw).mockClear()
	const server = fakeServer({ [PATH]: () => answer([series([group("/cart", [1, 2, 3, 0]), group("/pay", [10, 20, 30, 0])])]) })
	return open("/metrics?name=requests&by=route", server, (play) =>
		Effect.gen(function* () {
			const reads = (value: RegExp) => play.expect(slider).toHaveAttribute("aria-valuetext", value)
			// The newest step isn't complete, so it isn't what the page starts with.
			yield* reads(/: \/cart 3\/s, \/pay 30\/s$/)
			yield* play.keydown(slider, "ArrowLeft")
			yield* reads(/: \/cart 2\/s, \/pay 20\/s$/)
			yield* play.expect(HtmlLocator.role("row", text(/\/pay/))).toHaveText(/20\/s/)
			yield* play.keydown(slider, "ArrowDown")
			yield* play.keydown(slider, "ArrowDown")
			yield* reads(/: \/pay 20\/s$/)
			yield* play.keydown(slider, "End")
			yield* reads(/, can still change: \/pay 0\/s$/)
			yield* play.expect(HtmlLocator.role("columnheader", text(/ to /))).toHaveText(/can still change/)
			yield* play.keydown(slider, "ArrowRight")
			yield* reads(/: \/pay 0\/s$/)
			yield* play.keydown(slider, "Escape")
			yield* reads(/: \/cart 3\/s, \/pay 30\/s$/)

			// The view runs for each key and each move of the pointer. Drawing thousands of points again would make that slow.
			expect(vi.mocked(draw)).toHaveBeenCalledTimes(1)

			yield* play.click(HtmlLocator.role("button", text("Show all values")))
			expect(namesOf(play, "row", /to \d/).slice(-4)).toEqual([expect.stringMatching(/\(can still change\) 0\/s 0\/s/), expect.stringMatching(/ 3\/s 30\/s/), expect.stringMatching(/ 2\/s 20\/s/), expect.stringMatching(/ 1\/s 10\/s/)])
		}))
})

test("a rate has the amount beside it, because the time before the application started would lower a rate for the whole time", () => {
	const metric = series([group(null, [0, 0, 7, 7], { total: { increase: 840, rate: 3.5 } })])
	return open("/metrics?name=requests", fakeServer({ [PATH]: () => answer([metric]) }), (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("columnheader", text("Total"))).toExist()
			yield* play.expect(HtmlLocator.role("row", text(/^Rate/))).toHaveText(/7\/s840$/)
		}))
})

test("a sum that isn't monotonic has a change beside it, because a total would read like its value", () => {
	const metric = series([group(null, [0, 0, 0.05, 0], { total: { last: 53, increase: 3, rate: 0.01 } })], { isMonotonic: false })
	return open("/metrics?name=requests&show=rate", fakeServer({ [PATH]: () => answer([metric]) }), (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("columnheader", text("Change"))).toExist()
			yield* play.expect(HtmlLocator.role("row", text(/^Change per second/))).toHaveText(/\/s3$/)
		}))
})

test("what the answer leaves out is said", () => {
	const metric = series([group("/cart", [1, 2, 3, 4], { inGaps: 12 })], { leftOut: 30, skippedPoints: 1 })
	return open("/metrics?name=requests&by=route", fakeServer({ [PATH]: () => answer([metric], { truncated: true, step: 300 }) }), (play) =>
		Effect.gen(function* () {
			for (const note of ["30 more groups are not shown", "The server chose them by their increase", "12 of the increase was counted in gaps", "1 point had no finite number", "The dotted end can still change", "There are more metrics with this name", "One point for 5 minutes"]) {
				yield* play.expect(Locator.text(note)).toExist()
			}
		}))
})

test("what counted down in a gap is said, and so are points without a number", () => {
	const metrics = [
		series([group("/cart", [1, 2, 3, 4], { inGaps: -46.7, total: { last: 1, increase: 1, rate: 1 } })], { isMonotonic: false }),
		series([], { serviceName: "mail", type: "gauge", skippedPoints: 55 }),
	]
	return open("/metrics?name=requests&by=route", fakeServer({ [PATH]: () => answer(metrics) }), (play) =>
		Effect.gen(function* () {
			yield* play.expect(Locator.text("While nothing arrived, the sum changed by -46.7 in all")).toExist()
			yield* play.expect(HtmlLocator.role("columnheader", text("In gaps"))).toExist()
			yield* play.expect(HtmlLocator.role("region", text(/^mail/))).toHaveText(/55 points arrived in this time, but none had a finite number/)
		}))
})

test("percentiles say that they are estimates, and which ones can be higher", () => {
	const stats = { count: 5, average: 3, p50: 2, p95: 10, p99: 10, atLeast: ["p95", "p99"] }
	const metric = series([{ group: null, seriesCount: 1, isEstimate: true, total: stats, completeUntil: at(4), points: [{ time: at(0), ...stats }] }], { type: "histogram", unit: "s", isMonotonic: null })
	return open("/metrics?name=requests", fakeServer({ [PATH]: () => answer([metric]) }), (play) =>
		Effect.gen(function* () {
			yield* play.expect(slider).toHaveAttribute("aria-valuetext", /: p50 2 s, p95 ≥ 10 s, p99 ≥ 10 s$/)
			yield* play.expect(Locator.text("Percentiles are estimates")).toExist()
			yield* play.expect(Locator.text("Values with ≥ are in the last bucket")).toExist()
		}))
})

test("metrics with one name have a chart each", () => {
	const metrics = [series([group(null, [1, 2, 3, 4])]), series([group(null, [1, 2, 3, 4])], { serviceName: "mail", unit: "By" })]
	return open("/metrics?name=requests", fakeServer({ [PATH]: () => answer(metrics) }), (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("region", text("shop, Counter, {request}, cumulative"))).toExist()
			yield* play.expect(HtmlLocator.role("region", text("mail, Counter, By, cumulative"))).toExist()
			expect(HtmlLocator.queryAllByRole(play.root.container, "slider")).toHaveLength(2)
		}))
})

test("metrics with one name share the select, and their temporality tells them apart", () => {
	const stats = { count: 5, average: 3, p50: 2, p95: 10, p99: 10 }
	const metrics = [
		series([{ group: null, seriesCount: 1, total: { last: 1 }, completeUntil: at(4), points: [{ time: at(0), last: 1 }] }], { type: "gauge", temporality: null }),
		series([{ group: null, seriesCount: 1, total: stats, completeUntil: at(4), points: [{ time: at(0), ...stats }] }], { type: "histogram", temporality: "delta" }),
	]
	return open("/metrics?name=requests&show=p95", fakeServer({ [PATH]: () => answer(metrics) }), (play, address) =>
		Effect.gen(function* () {
			yield* play.expect(select("Show")).toHaveValue("p95")
			yield* play.expect(HtmlLocator.role("region", text("shop, Histogram, {request}, delta"))).toHaveText(/Temporality\s*delta/)
			// Each has a first view of its own.
			yield* play.change(select("Show"), "")
			expect(address()).toBe("/metrics?name=requests")
			yield* play.expect(select("Show")).toHaveValue("")
		}))
})

test("a refresh brings new numbers, and each group keeps its color", () => {
	let round = 0
	const server = fakeServer({ [PATH]: () => answer([series(round++ === 0 ? [group("/cart", [1, 2, 3, 4]), group("/pay", [1, 1, 1, 1])] : [group("/new", [9, 9, 9, 9]), group("/pay", [5, 5, 5, 5]), group("/cart", [1, 2, 3, 4])])]) })
	return open("/metrics?name=requests&by=route", server, (play) =>
		Effect.gen(function* () {
			// The numbers go with the colors.
			const numbers = () => HtmlLocator.queryAllByRole(play.root.container, "button", { name: /^\// }).map((button) => Locator.textOf(button))
			expect(numbers()).toEqual(["1/cart", "2/pay"])
			yield* TestClock.adjust("10 seconds")
			yield* play.expect(slider).toHaveAttribute("aria-valuetext", /\/pay 5\/s/)
			expect(numbers()).toEqual(["1/cart", "2/pay", "3/new"])
			expect(server.refreshed.filter((path) => path === PATH)).toHaveLength(1)
			yield* play.click(HtmlLocator.role("button", text("Show all values")))
			expect(namesOf(play, "row", /^Time/)).toEqual(["Time /cart /pay /new"])
		}))
})

test("another view gives the colors anew, to its highest groups", () => {
	const groups = [group("/cart", [9, 9, 9, 9], { total: { increase: 1, rate: 9 } }), group("/pay", [1, 1, 1, 1], { total: { increase: 60, rate: 1 } })]
	return open("/metrics?name=requests&by=route", fakeServer({ [PATH]: () => answer([series(groups)]) }), (play) =>
		Effect.gen(function* () {
			const numbers = () => HtmlLocator.queryAllByRole(play.root.container, "button", { name: /^\// }).map((button) => Locator.textOf(button))
			expect(numbers()).toEqual(["1/cart", "2/pay"])
			yield* play.change(select("Show"), "increase")
			expect(numbers()).toEqual(["1/pay", "2/cart"])
		}))
})

test("attributes that come later are offered, and those that can't be read are not asked for again", () => {
	let state: "none" | "all" | "refused" = "none"
	const paths = "/api/metrics/attributes"
	const server = fakeServer({
		[PATH]: () => answer([series([group(null, [1, 2, 3, 4])])]),
		[paths]: () => (state === "none" ? Response.json(list([])) : state === "all" ? attributes() : Response.json({ error: "There are too many." }, { status: 422 })),
	})
	return open("/metrics?name=requests", server, (play) =>
		Effect.gen(function* () {
			state = "all"
			yield* TestClock.adjust("10 seconds")
			yield* play.change(select("Group by"), "route")
			state = "refused"
			yield* play.change(select("Filter by"), "route")
			yield* play.expect(Locator.text("Can't read the attributes. There are too many.")).toExist()
			const values = () => server.asked.filter(({ pathname, searchParams }) => pathname === paths && searchParams.has("key"))
			expect(values()).toHaveLength(1)
			yield* TestClock.adjust("5 minutes")
			yield* TestHost.setVisible(false)
			yield* TestClock.adjust("5 minutes")
			yield* TestHost.setVisible(true)
			yield* play.expect(Locator.text("Can't read the attributes. There are too many.")).toExist()
			expect(values()).toHaveLength(1)
		}))
})

test("a query that is refused is not repeated by itself, only on request", () => {
	let isRefused = true
	const server = fakeServer({
		[PATH]: () => (isRefused ? Response.json({ error: "Reading this takes over 8 s. Ask for less time." }, { status: 422 }) : answer([series([group(null, [1, 2, 3, 4])])])),
	})
	return open("/metrics?name=requests&range=1d", server, (play) =>
		Effect.gen(function* () {
			yield* play.expect(heading("This is too much to read at once")).toExist()
			yield* play.expect(HtmlLocator.role("alert")).toHaveText(/Reading this takes over 8 s/)
			yield* play.expect(HtmlLocator.role("link", text("Show 6 hours"))).toHaveAttribute("href", "/metrics?name=requests&range=6h")
			yield* TestClock.adjust("10 minutes")
			yield* TestHost.setVisible(false)
			yield* TestClock.adjust("1 minute")
			yield* TestHost.setVisible(true)
			expect(asked(server)).toHaveLength(1)
			isRefused = false
			yield* play.click(HtmlLocator.role("button", text("Try again")))
			yield* play.expect(slider).toExist()
			// Nothing is left of the refusal.
			yield* TestHost.setVisible(false)
			yield* TestClock.adjust("1 minute")
			yield* TestHost.setVisible(true)
			yield* play.expect(slider).toExist()
			expect(asked(server)).toHaveLength(3)
			yield* play.expect(Locator.text("This is the last answer")).toBeAbsent()

			// Refused later on, the chart stays and says that it is old.
			isRefused = true
			yield* TestClock.adjust("1 minute")
			yield* play.expect(Locator.text("This is the last answer")).toExist()
			yield* play.expect(slider).toExist()
			const before = asked(server).length
			yield* TestClock.adjust("10 minutes")
			expect(asked(server)).toHaveLength(before)
		}))
})

test("loading, failed and unknown metrics say so", () => {
	const gate = Deferred.makeUnsafe<Response>()
	let isFirst = true
	const server = fakeServer({
		[PATH]: () => {
			if (!isFirst) return answer([])
			isFirst = false
			return Deferred.await(gate)
		},
		"/api/metrics/attributes": () => Response.json(list([])),
	})
	return open("/metrics?service=shop&name=nope&attr=a%3Db", server, (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("status")).toHaveText("Loading the metric…")
			yield* Deferred.succeed(gate, new Response("", { status: 400 }))
			yield* play.expect(HtmlLocator.role("alert")).toHaveText(/Can't load the metric/)
			yield* play.click(HtmlLocator.role("button", text("Try again")))
			yield* play.expect(heading("No points in this time")).toExist()
			yield* play.expect(Locator.text("shop has not sent this metric with these attributes in the last hour.")).toExist()
			yield* follow(play, "Show the metrics of the service")
			expect(filtersOf(server, "/api/metrics")).toEqual(["shop"])
		}))
})

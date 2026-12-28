import { Deferred, Effect, Schema } from "effect"
import { TestClock } from "effect/testing"
import { Router } from "effect/ui"
import { HtmlLocator } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { expect, test } from "vitest"
import { TraceItem, type TraceSpanItem } from "../src/domain.ts"
import { type Answer, busy, fakeServer as emptyServer, follow, heading, list, open, text } from "./fakeServer.ts"
import { namesOf } from "./play.ts"
import { span, START } from "./spans.ts"

const summary = (traceId: string, serviceName: string, rootOperationName: string) => ({
	traceId, serviceName, rootOperationName, startedAt: new Date(START).toISOString(), isRunning: false, durationMs: 100, spanCount: 1, errorCount: 0, warnings: [],
})

const trace = (spans: ReadonlyArray<TraceSpanItem>, isRunning = false) => ({
	data: Schema.encodeSync(TraceItem)({
		traceId: "t1", serviceName: "shop", rootOperationName: "GET /cart", startedAt: new Date(START), isRunning, durationMs: 1000, spanCount: spans.length, errorCount: 0, warnings: [], spans,
	}),
})
const cart = [span("GET /cart", 0, 0, { spanId: "a" }), span("SELECT", 1, 0, { spanId: "b", tags: { "db.system": "postgresql" } })]
const log = { id: "1", timestamp: new Date(START).toISOString(), serviceName: "shop", severityText: "WARN", body: "slow query", traceId: "t1", spanId: "b", scopeName: null, attributes: {} }

const fakeServer = (routes: Record<string, (url: URL) => Answer> = {}) =>
	emptyServer({
		"/api/traces": ({ searchParams }) =>
			Response.json(list([summary("t1", "shop", "GET /cart"), summary("t2", "mail", "send")].filter(({ serviceName }) => [null, serviceName].includes(searchParams.get("service"))))),
		"/api/traces/t1": () => Response.json(trace(cart)),
		"/api/traces/t1/logs": () => Response.json(list([log])),
		...routes,
	})

test("choosing a service filters the list and changes the address, and all services bring it back", () =>
	open("/", fakeServer(), (play, address) =>
		Effect.gen(function* () {
			expect(namesOf(play, "link", /cart|send/)).toEqual(["GET /cart", "send"])
			yield* follow(play, "mail")
			expect(address()).toBe("/traces?service=mail")
			expect(namesOf(play, "link", /cart|send/)).toEqual(["send"])
			expect(play.root.head().title).toBe("Traces of mail - Botel")
			yield* follow(play, "All services")
			expect(address()).toBe("/traces")
			expect(namesOf(play, "link", /cart|send/)).toEqual(["GET /cart", "send"])
		})))

test("the address alone brings back the service", () =>
	open("/traces?service=mail", fakeServer(), (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("link", text("mail"))).toHaveAttribute("aria-current", "true")
			expect(namesOf(play, "link", /cart|send/)).toEqual(["send"])
		})))

test("a trace ticks past a minute and shows its final duration before the next minute", () => {
	const running = { ...summary("t1", "shop", "GET /cart"), startedAt: new Date(-58_000).toISOString(), isRunning: true }
	let item = running
	return open("/traces", fakeServer({ "/api/traces": () => Response.json(list([item])) }), (play) =>
		Effect.gen(function* () {
			const row = play.expect(HtmlLocator.role("row", text(/GET \/cart/)))
			yield* TestClock.adjust("1 second")
			yield* row.toHaveText(/running.*59s ago/s)
			yield* TestClock.adjust("1 second")
			yield* row.toHaveText(/running.*1m ago/s)
			item = { ...running, isRunning: false, durationMs: 1500 }
			yield* TestClock.adjust("3 seconds")
			yield* row.toHaveText(/1\.50s.*1m ago/s)
			yield* play.expect(Locator.text("running")).toBeAbsent()
		}))
})

test("a hidden trace keeps its age until the tab returns, even if the refresh fails", () => {
	const item = { ...summary("t1", "shop", "GET /cart"), startedAt: new Date(-10_000).toISOString() }
	let failed = false
	const server = fakeServer({ "/api/traces": () => (failed ? new Response("", { status: 400 }) : Response.json(list([item]))) })
	return open("/traces", server, (play) =>
		Effect.gen(function* () {
			const row = play.expect(HtmlLocator.role("row", text(/GET \/cart/)))
			yield* TestClock.adjust("1 second")
			yield* row.toHaveText(/11s ago/)
			yield* TestHost.setVisible(false)
			yield* TestClock.adjust("6 seconds")
			yield* row.toHaveText(/11s ago/)

			failed = true
			yield* TestHost.setVisible(true)
			yield* play.expect(Locator.text("This is the last answer")).toExist()
			yield* row.toHaveText(/17s ago/)
			yield* TestClock.adjust("1 second")
			yield* row.toHaveText(/18s ago/)
		}))
})

const errorOf = (eventId: string, spanId: string | null) => ({ eventId, groupId: "g", serviceName: "shop", type: "TypeError", value: `failed in ${eventId}`, culprit: null, level: "error", timestamp: new Date(START).toISOString(), handled: false, environment: null, release: null, traceId: "t1", spanId, pageOrigin: null })

test("a trace and its spans lead to their errors, also to one whose span nobody sent", () => {
	const server = fakeServer({ "/api/errors/events": () => Response.json(list([errorOf("e1", "b"), errorOf("e2", "b"), errorOf("e3", null)])) })
	return open("/trace/t1?span=b", server, (play, address) =>
		Effect.gen(function* () {
			expect(namesOf(play, "row", /SELECT/)).toEqual(["SELECT, shop, 100ms, 2 errors, 1 log"])
			expect(namesOf(play, "link", /failed in/)).toEqual(["TypeError: failed in e1", "TypeError: failed in e2"])
			yield* play.click(HtmlLocator.role("tab", text("Errors (3)")))
			expect(address()).toBe("/trace/t1?span=b&view=errors")
			expect(HtmlLocator.queryAllByRole(play.root.container, "link", { name: "TypeError: failed in e3" })[0]!.attrs!.href).toBe("/errors/g?event=e3")
			// The span alone has no index.
			expect(server.asked.filter(({ pathname }) => pathname === "/api/errors/events").map(({ searchParams }) => searchParams.get("traceId"))).toEqual(["t1"])
		}))
})

test("a trace says that the span of an error was not sent, and where its errors come from", () => {
	const page = "http://localhost:5173"
	const server = fakeServer({ "/api/errors/events": () => Response.json(list([{ ...errorOf("e1", "lost"), pageOrigin: page }, { ...errorOf("e2", "b"), pageOrigin: page }])) })
	return open("/trace/t1?span=lost", server, (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("status")).toHaveText(/span of this error was not sent.*TypeError: failed in e1/)
			yield* follow(play, "TypeError: failed in e1")
			yield* Effect.flatMap(Router.Router, (router) => router.navigate("/trace/t1?span=b&view=errors"))
			yield* play.expect(HtmlLocator.role("status")).toBeAbsent()
			yield* play.expect(HtmlLocator.role("complementary", text("Selected span"))).toHaveText(new RegExp(`failed in e2.*From a page of ${page}`))
			yield* play.expect(HtmlLocator.role("region", text("Errors of the trace"))).toHaveText(new RegExp(`failed in e1.*From a page of ${page}.*Its span was not sent.*failed in e2`))
		}))
})

test("a trace without errors has no tab for them, and one whose errors can't be read says so", () => {
	let answer = () => Response.json(list([]))
	return open("/trace/t1", fakeServer({ "/api/errors/events": () => answer() }), (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("tab", text(/Errors/))).toBeAbsent()
			answer = () => new Response("", { status: 400 })
			yield* play.click(HtmlLocator.role("button", text("Refresh")))
			yield* play.click(HtmlLocator.role("tab", text(/Errors/)))
			yield* play.expect(Locator.text("Botel sent an answer that this page cannot use")).toExist()
		}))
})

test("the selected span and the tab are in the address", () =>
	open("/traces", fakeServer(), (play, address) =>
		Effect.gen(function* () {
			yield* follow(play, "GET /cart")
			expect(address()).toBe("/trace/t1")
			yield* play.keydown(HtmlLocator.role("treegrid"), "End")
			expect(address()).toBe("/trace/t1?span=b")
			yield* play.expect(HtmlLocator.role("complementary", text("Selected span"))).toHaveText(/db\.system.*postgresql.*slow query/s)
			yield* play.click(HtmlLocator.role("tab", text("Logs (1)")))
			expect(address()).toBe("/trace/t1?span=b&view=logs")
			yield* play.click(HtmlLocator.role("button", text("Close the details")))
			expect(address()).toBe("/trace/t1?view=logs")
			// The other one is for narrow screens.
			yield* play.click(Locator.inside(HtmlLocator.role("cell", text("SELECT")), HtmlLocator.role("button")))
			expect(address()).toBe("/trace/t1?span=b&view=logs")
			yield* play.press("Escape")
			expect(address()).toBe("/trace/t1?view=logs")
		})))

test("loading, nothing found and a failure each say so, and trying again helps", () => {
	const gate = Deferred.makeUnsafe<Response>()
	let round = 0
	const server = fakeServer({ "/api/traces": () => [Deferred.await(gate), new Response("", { status: 500 }), Response.json(list([]))][round++]! })
	return open("/traces", server, (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("status")).toHaveText("Loading the traces…")
			yield* Deferred.succeed(gate, new Response("", { status: 400 }))
			yield* play.expect(HtmlLocator.role("alert")).toHaveText(/Can't load the traces/)
			round = 2
			yield* play.click(HtmlLocator.role("button", text("Try again")))
			yield* play.expect(heading("No traces yet")).toExist()
		}))
})

test("an unknown trace is not a failure, and appears when it arrives", () => {
	let arrived = false
	return open("/trace/t1", fakeServer({ "/api/traces/t1": () => (arrived ? Response.json(trace(cart)) : Response.json({ error: "Trace not found" }, { status: 404 })) }), (play) =>
		Effect.gen(function* () {
			yield* play.expect(heading("Botel does not have this trace")).toExist()
			arrived = true
			yield* play.click(HtmlLocator.role("button", text("Look again")))
			yield* play.expect(heading("GET /cart")).toExist()
		}))
})

test("a trace that is too large to open isn't called missing, and says what to do", () =>
	open("/trace/t1", fakeServer({ "/api/traces/t1": () => Response.json({ error: "The 35 spans have 700 MB. Read a few of them." }, { status: 422 }) }), (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("alert")).toHaveText(/Can't load the trace.*The 35 spans have 700 MB\. Read a few of them\./s)
		})))

test("a running trace grows without losing the selection or what is collapsed, until it ends", () => {
	let isRunning = true
	const server = fakeServer({ "/api/traces/t1": () => Response.json(trace([...cart, span(isRunning ? "early" : "late", 0, 0)], isRunning)) })
	return open("/trace/t1?span=a", server, (play) =>
		Effect.gen(function* () {
			yield* play.keydown(HtmlLocator.role("treegrid"), "ArrowLeft")
			expect(namesOf(play, "row")).toHaveLength(2)
			isRunning = false
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(HtmlLocator.role("row", text(/late/))).toExist()
			expect(namesOf(play, "row")).toHaveLength(2)
			yield* play.expect(HtmlLocator.role("row", text(/cart/))).toHaveAttributes({ "aria-selected": "true", "aria-expanded": "false" })
			const { "/api/traces/t1": traces, "/api/traces/t1/logs": logs } = server.requests
			expect([traces, logs]).toEqual([2, 2])
			yield* TestClock.adjust("1 minute")
			expect(server.requests["/api/traces/t1"]).toBe(2)
		}))
})

test("a running trace is asked for again after a failed read", () => {
	let state: "running" | "down" | "done" = "running"
	const server = fakeServer({
		"/api/traces/t1": () => (state === "down" ? new Response("", { status: 400 }) : Response.json(trace(state === "done" ? cart : [span("GET /cart", 0, 0)], state === "running"))),
	})
	return open("/trace/t1", server, (play) =>
		Effect.gen(function* () {
			state = "down"
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(HtmlLocator.role("status")).toHaveText(/last answer/)
			state = "done"
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(HtmlLocator.role("row", text(/SELECT/))).toExist()
		}))
})

test("a server that stays busy is asked five times, and a failed refresh keeps the list", () => {
	let isBusy = false
	const server = fakeServer({ "/api/traces": () => (isBusy ? busy() : Response.json(list([summary("t1", "shop", "GET /cart")]))) })
	return open("/traces", server, (play) =>
		Effect.gen(function* () {
			isBusy = true
			yield* TestClock.adjust("9 seconds")
			expect(server.requests["/api/traces"]).toBe(6)
			yield* play.expect(HtmlLocator.role("status")).toHaveText(/last answer.*The database is busy/)
			expect(namesOf(play, "link", /cart/)).toEqual(["GET /cart"])
		}))
})

test("a page marks what it asks for only to stay up to date, so that Botel doesn't record it", async () => {
	for (const [page, path] of [["/traces", "/api/traces"], ["/logs", "/api/logs"]] as const) {
		const server = fakeServer({ "/api/logs": () => Response.json(list([log])) })
		await open(page, server, (play) =>
			Effect.gen(function* () {
				yield* follow(play, "shop")
				expect([server.requests[path], server.refreshed]).toEqual([2, []])
				yield* TestClock.adjust("5 seconds")
				expect([server.requests[path], server.refreshed]).toEqual([3, [path]])
			}))
	}
})

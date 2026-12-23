import { Deferred, Effect, Fiber, Layer, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { TestClock } from "effect/testing"
import { Query, type Renderer, Router } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { expect, test } from "vitest"
import { App } from "../src/App.ts"
import { BotelClient, ListTraces } from "../src/client.ts"
import { TraceItem, type TraceSpanItem } from "../src/domain.ts"
import { AppRoute } from "../src/routes.ts"
import { namesOf } from "./play.ts"
import { span, START } from "./spans.ts"

const summary = (traceId: string, serviceName: string, rootOperationName: string) => ({
	traceId, serviceName, rootOperationName, startedAt: new Date(START).toISOString(), isRunning: false, durationMs: 100, spanCount: 1, errorCount: 0, warnings: [],
})
const list = (data: ReadonlyArray<unknown>) => ({ data, meta: { limit: 100, lookback: "1d", returned: data.length, truncated: false, nextCursor: null } })

const trace = (spans: ReadonlyArray<TraceSpanItem>, isRunning = false) => ({
	data: Schema.encodeSync(TraceItem)({
		traceId: "t1", serviceName: "shop", rootOperationName: "GET /cart", startedAt: new Date(START), isRunning, durationMs: 1000, spanCount: spans.length, errorCount: 0, warnings: [], spans,
	}),
})
const cart = [span("GET /cart", 0, 0, { spanId: "a" }), span("SELECT", 1, 0, { spanId: "b", tags: { "db.system": "postgresql" } })]
const log = { id: "1", timestamp: new Date(START).toISOString(), serviceName: "shop", severityText: "WARN", body: "slow query", traceId: "t1", spanId: "b", scopeName: null, attributes: {} }

type Answer = Response | Effect.Effect<Response>
/** Answers like the server, unless `routes` has something else for the path. Counts the requests by path. */
const fakeServer = (routes: Record<string, (url: URL) => Answer> = {}) => {
	const requests: Record<string, number> = {}
	const answers: Record<string, (url: URL) => Answer> = {
		"/api/services": () => Response.json({ data: ["mail", "shop"] }),
		"/api/traces": ({ searchParams }) =>
			Response.json(list([summary("t1", "shop", "GET /cart"), summary("t2", "mail", "send")].filter(({ serviceName }) => [null, serviceName].includes(searchParams.get("service"))))),
		"/api/traces/t1": () => Response.json(trace(cart)),
		"/api/traces/t1/logs": () => Response.json(list([log])),
		...routes,
	}
	const client = HttpClient.make((request, url) =>
		Effect.suspend(() => {
			requests[url.pathname] = (requests[url.pathname] ?? 0) + 1
			const answer = answers[url.pathname]?.(url) ?? Response.json({ error: "Trace not found" }, { status: 404 })
			return Effect.map(Effect.isEffect(answer) ? answer : Effect.succeed(answer), (response) => HttpClientResponse.fromWeb(request, response))
		})
	).pipe(HttpClient.mapRequestInput(HttpClientRequest.prependUrl("http://botel.test")))
	return { requests, layer: Layer.succeed(HttpClient.HttpClient, client) }
}

/** Opens the app at `url` and runs `steps`. `address` is what the address bar shows. */
const open = <E>(
	url: string,
	server: ReturnType<typeof fakeServer>,
	steps: (play: Effect.Success<ReturnType<typeof mount>>, address: () => string) => Effect.Effect<void, E, Router.Router | TestHost.TestHost | Renderer.Renderer>,
) => {
	const history = Router.memoryHistory(url)
	return mount().pipe(
		Effect.flatMap((play) => steps(play, () => history.current().url)),
		Effect.scoped,
		Effect.provide(Layer.merge(Router.memory({ routes: AppRoute, history }), server.layer).pipe(Layer.provideMerge(TestHost.layer()), Layer.provideMerge(TestClock.layer()))),
		Effect.runPromise,
	)
}
const mount = () => HtmlPlay.make(App, Router.props(AppRoute))

const text = (value: string | RegExp) => ({ name: value })
/** Goes where a link leads. The browser's router follows the click itself, which `browser.test.ts` checks. */
const follow = (play: Effect.Success<ReturnType<typeof mount>>, name: string) =>
	Effect.flatMap(Router.Router, (router) => router.navigate(HtmlLocator.getByRole(play.root.container, "link", { name }).attrs!.href!)).pipe(Effect.andThen(TestHost.settle))
const heading = (name: string) => HtmlLocator.role("heading", text(name))
const busy = () => Response.json({ error: "the database is busy" }, { status: 503 })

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

test("the address alone brings back the span and the tab", () =>
	open("/trace/t1?span=b&view=logs", fakeServer(), (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("tab", text("Logs (1)"))).toHaveAttribute("aria-selected", "true")
			yield* play.expect(heading("SELECT")).toExist()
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

test("a read that gets 503 is tried again", () => {
	let round = 0
	return open("/trace/t1", fakeServer({ "/api/traces/t1": () => (round++ < 3 ? busy() : Response.json(trace(cart))) }), (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("status")).toHaveText("Loading the trace…")
			yield* TestClock.adjust("2 seconds")
			yield* play.expect(heading("GET /cart")).toExist()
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

test("a third request waits until one of the first two is answered", async () => {
	const gate = Deferred.makeUnsafe<void>()
	const server = fakeServer({ "/api/traces": () => Effect.as(Deferred.await(gate), Response.json(list([]))) })
	const steps = Effect.gen(function* () {
		const answers = yield* Effect.all(["a", "b", "c"].map((service) => ListTraces.get({ service })), { concurrency: "unbounded" }).pipe(Effect.forkChild)
		yield* Effect.sleep("20 millis")
		expect(server.requests["/api/traces"]).toBe(2)
		yield* Deferred.succeed(gate, undefined)
		expect(yield* Fiber.join(answers)).toHaveLength(3)
		expect(server.requests["/api/traces"]).toBe(3)
	})
	await Effect.runPromise(steps.pipe(Effect.provide(Layer.merge(ListTraces.layer.pipe(Layer.provide(BotelClient.layer), Layer.provide(server.layer)), Query.layer()))))
})

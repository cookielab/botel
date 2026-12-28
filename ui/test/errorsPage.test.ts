import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { Router } from "effect/ui"
import { HtmlLocator } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { expect, test } from "vitest"
import { fakeServer, follow, heading, list, open, text } from "./fakeServer.ts"
import { START } from "./spans.ts"

const at = (seconds: number) => new Date(START - seconds * 1000).toISOString()
const group = (groupId: string, fields: Record<string, unknown> = {}) => ({
	groupId, serviceName: "shop", type: "TypeError", value: `no user in ${groupId}`, culprit: "load (/a.js:5)", level: "error", count: 3, unhandledCount: 0, firstSeenAt: at(100), lastSeenAt: at(1), lastEventId: `${groupId}3`, pageOrigin: null, ...fields,
})
const event = (eventId: string, fields: Record<string, unknown> = {}) => ({
	eventId, groupId: "g", serviceName: "shop", type: "TypeError", value: `no user in ${eventId}`, culprit: "load (/a.js:5)", level: "error", timestamp: at(1), handled: true, environment: null, release: null, traceId: null, spanId: null, pageOrigin: null, ...fields,
})
const detail = (eventId: string, fields: Record<string, unknown> = {}) => Response.json({ data: { ...event(eventId), newerEventId: null, olderEventId: null, isTraceStored: false, event: {}, ...fields } })
const missing = () => Response.json({ error: "Error not found" }, { status: 404 })
const shows = (name: string) => Locator.text(name)
const button = (name: string) => HtmlLocator.role("link", text(name))
/** Three errors of one group. */
const three = {
	"/api/errors": () => Response.json(list([group("g")])),
	"/api/errors/events": () => Response.json(list([event("g3"), event("g2"), event("g1")])),
	"/api/errors/events/g3": () => detail("g3", { olderEventId: "g2" }),
	"/api/errors/events/g2": () => detail("g2", { olderEventId: "g1", newerEventId: "g3" }),
	"/api/errors/events/g1": () => detail("g1", { newerEventId: "g2" }),
}

test("the list shows what, where, how often and by whom, and service and time go to the address and the server", () => {
	const server = fakeServer({
		"/api/errors/services": () => Response.json({ data: ["shop"] }),
		"/api/errors": () => Response.json(list([group("a", { unhandledCount: 2, pageOrigin: "http://localhost:5173" }), group("b", { type: null, value: "queue is long", culprit: null, level: "warning" }), group("c", { unhandledCount: 3 })])),
	})
	return open("/errors", server, (play, address) =>
		Effect.gen(function* () {
			const row = (name: string) => HtmlLocator.role("row", text(new RegExp(name)))
			yield* play.expect(row("no user in a")).toHaveText(/TypeError.*unhandled.*load \(\/a\.js:5\).*From a page of http:\/\/localhost:5173.*3.*2 unh/)
			yield* play.expect(row("queue is long")).toHaveText(/^warningqueue is long/)
			yield* play.expect(row("no user in c")).toHaveText(/unhandled/)
			expect(HtmlLocator.queryAllByRole(play.root.container, "link", { name: "TypeError" })[0]!.attrs!.href).toBe("/errors/a?event=a3")
			yield* follow(play, "shop")
			yield* follow(play, "7 days")
			expect(address()).toBe("/errors?service=shop&range=7d")
			expect(play.root.head().title).toBe("Errors of shop - Botel")
			yield* follow(play, "All")
			const asked = server.asked.filter(({ pathname }) => pathname === "/api/errors").map(({ searchParams }) => `${searchParams.get("service")} ${searchParams.get("lookback")}`)
			expect(asked).toEqual(["null 1d", "shop 1d", "shop 7d", "shop 36500d"])
			const services = server.asked.filter(({ pathname }) => pathname === "/api/errors/services")
			expect(services.map(({ searchParams }) => Object.fromEntries(searchParams))).toEqual([{ lookback: "7d", limit: "500" }, { lookback: "36500d", limit: "500" }])
		}))
})

test("first and last ages tick independently and a refresh can change the count and link without changing either age", () => {
	let current = group("g", { firstSeenAt: new Date(-3_597_000).toISOString(), lastSeenAt: new Date(-58_000).toISOString() })
	const server = fakeServer({ "/api/errors": () => Response.json(list([current])) })
	return open("/errors", server, (play) =>
		Effect.gen(function* () {
			const row = HtmlLocator.role("row", text(/no user in g/))
			yield* TestClock.adjust("1 second")
			yield* play.expect(row).toHaveText(/59s ago59m ago/)
			yield* TestClock.adjust("1 second")
			yield* play.expect(row).toHaveText(/1m ago59m ago/)
			yield* TestClock.adjust("1 second")
			yield* play.expect(row).toHaveText(/1m ago1h ago/)
			current = { ...current, count: 4, lastEventId: "g4" }
			yield* TestClock.adjust("2 seconds")
			yield* play.expect(HtmlLocator.role("cell", text("4"))).toExist()
			yield* play.expect(button("TypeError")).toHaveAttribute("href", "/errors/g?event=g4")
		}))
})

test("a list that is cut says what it ranks by, and an empty one what to do", () => {
	let groups = list([group("a"), group("b")], "")
	const server = fakeServer({ "/api/errors": () => Response.json({ ...groups, meta: { ...groups.meta, truncated: groups.data.length > 0, nextCursor: null } }) })
	return open("/errors?service=shop", server, (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("status")).toHaveText("The 2 groups with the latest errors")
			groups = list([])
			// The list asks again by itself.
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(heading("No errors of shop in the last 24 hours")).toExist()
			yield* follow(play, "Show errors of any age")
			yield* follow(play, "Show the errors of all services")
			yield* play.expect(heading("No errors yet")).toExist()
			yield* play.expect(shows("http://my_app@")).toExist()
		}))
})

test("one goes from error to error, and what is read stays while newer ones come", () => {
	let latest = "g3"
	let isDown = false
	const server = fakeServer({ ...three, "/api/errors": () => isDown ? new Response("", { status: 400 }) : Response.json(list([group("g", { lastEventId: latest, count: 4 })])) })
	return open("/errors/g?event=g3", server, (play, address) =>
		Effect.gen(function* () {
			yield* play.expect(button("Newer")).toHaveAttribute("aria-disabled", "true")
			yield* play.click(button("Older"))
			yield* play.expect(shows("no user in g2")).toExist()
			expect(address()).toBe("/errors/g?event=g2")
			yield* play.click(button("Older"))
			// It keeps the focus, so it stays.
			yield* play.expect(button("Older")).toHaveAttribute("aria-disabled", "true")
			yield* play.click(button("Older"))
			yield* play.expectIgnored()
			expect(address()).toBe("/errors/g?event=g1")
			latest = "g4"
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(button("Newest")).toHaveAttribute("href", "/errors/g?event=g4")
			expect(address()).toBe("/errors/g?event=g1")
			yield* play.click(button("Newer"))
			expect(address()).toBe("/errors/g?event=g2")
			isDown = true
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(shows("This is the last answer")).toExist()
			yield* play.expect(shows("no user in g2")).toExist()
			// The event is large, so only its group is asked for again.
			expect([server.requests["/api/errors/events/g1"], server.requests["/api/errors"]! > 1]).toEqual([1, true])
		}))
})

test("an error leads to its trace only if that is there", () =>
	open("/errors/g?event=g3", fakeServer({
		...three,
		"/api/errors/events/g3": () => detail("g3", { traceId: "t1", spanId: "b", isTraceStored: true, olderEventId: "g2" }),
		"/api/errors/events/g2": () => detail("g2", { traceId: "t2", spanId: "b", olderEventId: "g1" }),
	}), (play) =>
		Effect.gen(function* () {
			yield* play.expect(button("Show in the trace")).toHaveAttribute("href", "/trace/t1?span=b")
			yield* play.click(button("Older"))
			yield* play.expect(button("Show in the trace")).toBeAbsent()
			yield* play.click(button("Older"))
			yield* play.expect(shows("It belongs to no trace")).toExist()
		})))

test("the parts of an event have their places, and characters that a terminal obeys are shown by their number", () =>
	open("/errors/g?event=g3", fakeServer({
		...three,
		"/api/errors/events/g3": () =>
			detail("g3", {
				value: "bad \u001b[201~\rrm", handled: false, environment: "dev", event: {
					transaction: "GET /cart", tags: { tenant: "acme" }, request: { headers: { Accept: "*/*" } }, contexts: { cart: { id: 42 } }, sdk: { name: "x" }, server_name: "\u202eexe",
					exception: { values: [{ type: "E", value: "bad \u001b[201~\rrm", stacktrace: { frames: [{ filename: "/lib.js", function: "run", in_app: false }, { filename: "/a.js", function: "load", lineno: 5, in_app: true, context_line: "throw it", vars: { id: "7" } }] } }] },
					breadcrumbs: Array.from({ length: 25 }, (_, index) => ({ category: "c", message: `crumb ${index}` })),
				},
			}),
	}), (play) =>
		Effect.gen(function* () {
			const part = (name: string | RegExp) => HtmlLocator.role("region", text(name))
			yield* play.expect(part("Stack trace")).toHaveText(/load.*\/a\.js:5.*throw it.*id7.*1 frame of libraries.*run/)
			yield* play.expect(part("Breadcrumbs (25)")).toHaveText(/^Breadcrumbs \(25\)5 earlier/)
			yield* play.expect(part("Request")).toHaveText(/headers\.Accept\*\/\*/)
			yield* play.expect(part("Contexts")).toHaveText(/cart\.id42/)
			yield* play.expect(part("Everything else")).toHaveText(/sdk.*server_name\[U\+202E\]exe.*Open the whole event as JSON/)
			yield* play.expect(HtmlLocator.role("complementary", text("Facts of the error"))).toHaveText(/Caughtno.*InGET \/cart.*Environmentdev.*botel error g3/)
			yield* play.expect(shows("bad [U+001B][201~[U+000D]rm")).toExist()
		})))

/** Fields that each have a text of their own. */
const said = (...names: ReadonlyArray<string>) => Object.fromEntries(names.map((name) => [name, `the ${name}`]))

test("nothing that was sent disappears without a word", () => {
	const frame = { ...said("filename", "abs_path", "module", "function", "package", "context_line", "symbol"), pre_context: ["the pre_context"], post_context: ["the post_context"], vars: said("variable") }
	const exception = { ...said("type", "value", "exception_module", "thread_id"), mechanism: { ...said("mechanism_type"), data: said("mechanism_data"), meta: { errno: said("errno") } }, stacktrace: { ...said("registers"), frames: [frame, { ...frame, in_app: false }] } }
	const crumb = { ...said("category", "crumb_type", "crumb_message", "event_id"), type: "the kind", level: "the crumb_level", timestamp: "the timestamp", data: said("crumb_data") }
	const parts = Object.fromEntries(["request", "user", "tags", "contexts", "extra", "sdk", "modules", "threads", "stacktrace"].map((name) => [name, { a: { b: `the ${name}` } }]))
	const long = `SELECT ${"x".repeat(400)} WHERE id = 7`
	const event = { logentry: { message: "the template", params: ["the params"] }, ...said("transaction", "platform", "server_name", "odd"), exception: { values: [exception, exception] }, breadcrumbs: [crumb, "the bare crumb", { message: long, data: Object.fromEntries(Array.from({ length: 1001 }, (_, index) => [`k${index}`, index])) }], ...parts }
	return open("/errors/g?event=g3", fakeServer({ ...three, "/api/errors/events/g3": () => detail("g3", { value: "the value", type: "the type", event }) }), (play) =>
		Effect.gen(function* () {
			for (const name of [
				"filename", "function", "context_line", "pre_context", "post_context", "variable", "type", "value", "exception_module", "thread_id", "mechanism_type", "mechanism_data", "errno", "registers", "category", "crumb_type", "kind", "crumb_level",
				"crumb_message", "event_id", "timestamp", "crumb_data", "template", "params", "transaction", "platform", "server_name", "odd", "bare crumb", ...Object.keys(parts),
			]) yield* play.expect(Locator.text(`the ${name}`)).toExist()
			// What every frame has only the JSON has.
			yield* play.expect(shows("Of the frames, abs_path, module, package, symbol are only in the JSON of the event.")).toExist()
			yield* play.expect(shows(long)).toExist()
			yield* play.expect(shows("1 more entries are only in the JSON of the event.")).toExist()
		}))
})

test("the JSON of an event is always one link away", () =>
	open("/errors/g?event=g3", fakeServer({ ...three, "/api/errors/events/g3": () => detail("g3", { event: { message: "no user in g3" } }) }), (play) =>
		play.expect(button("Open the whole event as JSON")).toHaveAttribute("href", "/api/errors/events/g3")))

test("what is around an error follows its group, and what is read stays", () => {
	let count = 1
	const all = () => Array.from({ length: count }, (_, index) => event(`g${count - index}`))
	const links = (id: string) => ({ newerEventId: id === `g${count}` ? null : `g${Number(id.slice(1)) + 1}`, olderEventId: id === "g1" ? null : `g${Number(id.slice(1)) - 1}` })
	const server = fakeServer({
		"/api/errors": () => Response.json(list([group("g", { count, lastEventId: `g${count}` })])),
		"/api/errors/events": () => Response.json(list(all())),
		"/api/errors/events/g1": () => detail("g1", { ...links("g1"), event: { tags: { note: "what is read" } } }),
		"/api/errors/events/g1/brief": () => Response.json({ data: { ...event("g1"), ...links("g1"), isTraceStored: false, transaction: null, message: null, exceptions: [], breadcrumbs: null, request: null, user: null, tags: null, contexts: null, extra: null, leftOut: [] } }),
	})
	return open("/errors/g?event=g1", server, (play) =>
		Effect.gen(function* () {
			const others = HtmlLocator.role("region", text(/^Errors of this group/))
			yield* play.expect(others).toHaveText(/\(1\).*no user in g1$/)
			// Nothing has changed, so nothing but the group is asked for.
			yield* TestClock.adjust("10 seconds")
			expect([server.requests["/api/errors/events"], server.requests["/api/errors/events/g1/brief"]]).toEqual([1, undefined])
			count = 3
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(others).toHaveText(/\(3\).*no user in g3.*no user in g2.*no user in g1$/)
			yield* play.expect(button("Newer")).toHaveAttribute("href", "/errors/g?event=g2")
			yield* play.expect(shows("what is read")).toExist()
			// It can have megabytes.
			expect(server.requests["/api/errors/events/g1"]).toBe(1)
			// The same after the group was left and opened again.
			yield* follow(play, "Traces")
			count = 4
			yield* TestClock.adjust("1 minute")
			yield* Effect.flatMap(Router.Router, (router) => router.navigate("/errors/g?event=g1"))
			yield* TestClock.adjust("1 second")
			yield* play.expect(others).toHaveText(/\(4\).*no user in g4.*no user in g1$/)
		}))
})

test("a trace that arrives after its error is linked without a refresh", () => {
	let isTraceStored = false
	const error = { ...event("g3"), timestamp: new Date(0).toISOString(), traceId: "t1", spanId: "b", newerEventId: null, olderEventId: "g2" }
	const server = fakeServer({
		...three,
		"/api/errors/events/g3": () => detail("g3", { ...error, isTraceStored }),
		"/api/errors/events/g3/brief": () => Response.json({ data: { ...error, isTraceStored, transaction: null, message: null, exceptions: [], breadcrumbs: null, request: null, user: null, tags: null, contexts: null, extra: null, leftOut: [] } }),
	})
	return open("/errors/g?event=g3", server, (play) =>
		Effect.gen(function* () {
			yield* play.expect(shows("Botel has no spans of its trace yet")).toExist()
			isTraceStored = true
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(button("Show in the trace")).toHaveAttribute("href", "/trace/t1?span=b")
			const asked = server.requests["/api/errors/events/g3/brief"]
			yield* TestClock.adjust("1 minute")
			expect(server.requests["/api/errors/events/g3/brief"]).toBe(asked)
		}))
})

test("services beside the list are those of the time that is shown", () => {
	const server = fakeServer({
		"/api/errors/services": () => Response.json({ data: ["shop", "cron"] }),
		"/api/errors": ({ searchParams }) => Response.json(list([group("a"), group("b", { serviceName: "cron" })].filter(({ serviceName }) => [null, serviceName].includes(searchParams.get("service"))))),
	})
	return open("/errors?service=shop", server, (play) =>
		Effect.gen(function* () {
			yield* play.expect(button("cron")).toBeAbsent()
			yield* follow(play, "7 days")
			yield* follow(play, "cron")
			yield* play.expect(HtmlLocator.role("row", text(/no user in b/))).toExist()
			yield* follow(play, "All services")
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(button("cron")).toExist()
			expect(server.requests["/api/errors/services"]).toBe(1)
		}))
})

test("loading, failed and unknown errors say so, and a group outlives its error", () => {
	let isDown = true
	const server = fakeServer({ ...three, "/api/errors": ({ searchParams }) => (isDown ? new Response("", { status: 400 }) : Response.json(list(searchParams.get("groupId") === "g" ? [group("g")] : []))), "/api/errors/events/gone": missing, "/api/errors/events/g2": () => new Response("", { status: 400 }) })
	return open("/errors/g?event=gone", server, (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("alert")).toHaveText(/Can't load the errors/)
			isDown = false
			yield* play.click(HtmlLocator.role("button", text("Try again")))
			yield* play.expect(heading("Botel does not have this error")).toExist()
			yield* follow(play, "Show the newest one of the group")
			yield* play.expect(shows("no user in g3")).toExist()
			// The next one fails, and the one before would pass for it.
			yield* play.click(button("Older"))
			yield* play.expect(heading("Can't load the error")).toExist()
			yield* play.expect(shows("no user in g3")).toBeAbsent()
		}))
})

test("a group that nobody knows says so", () =>
	open("/errors/none", fakeServer({ "/api/errors": () => Response.json(list([])) }), (play) =>
		Effect.gen(function* () {
			yield* play.expect(heading("Botel does not have this group of errors")).toExist()
			yield* follow(play, "Go to the errors")
			yield* play.expect(heading("No errors in the last 24 hours")).toExist()
		})))

test("a refusal because of the name of the host says what to do", () =>
	open("/errors", fakeServer({ "/api/errors": () => Response.json({ error: "no" }, { status: 403 }) }), (play) => play.expect(HtmlLocator.role("alert")).toHaveText(/BOTEL_TRUSTED_HOSTS/)))

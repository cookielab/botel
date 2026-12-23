import { Deferred, Effect } from "effect"
import { TestClock } from "effect/testing"
import { HtmlLocator } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { expect, test } from "vitest"
import { fakeServer, filtersOf, follow, heading, list, open, text } from "./fakeServer.ts"
import { namesOf } from "./play.ts"
import { START } from "./spans.ts"

const log = (id: number, fields: Record<string, unknown> = {}) => ({
	id: `${id}`, timestamp: new Date(START - id * 1000).toISOString(), serviceName: "shop", severityText: "WARN", body: `log ${id}`, traceId: "t1", spanId: "b", scopeName: null, attributes: { "db.system": `db ${id}` }, ...fields,
})
const logsOnly = (server: ReturnType<typeof fakeServer>) => filtersOf(server, "/api/logs")
const lastAnswer = Locator.text("This is the last answer")
const search = HtmlLocator.role("searchbox", text("Words in the message"))
const row = (id: number) => HtmlLocator.role("row", text(new RegExp(`log ${id}\\b`)))

test("service, level and text go into the address and to the server, and typing alone asks for nothing", () => {
	const server = fakeServer({ "/api/logs": () => Response.json(list([log(1)])) })
	return open("/logs", server, (play, address) =>
		Effect.gen(function* () {
			yield* follow(play, "shop")
			yield* follow(play, "WARN")
			yield* play.type(search, "slow query")
			expect(address()).toBe("/logs?service=shop&severity=WARN")
			yield* play.submit(HtmlLocator.role("search"))
			expect(address()).toBe("/logs?service=shop&severity=WARN&body=slow+query")
			expect(logsOnly(server)).toEqual(["", "shop", "shop WARN", "shop WARN slow query"])
			expect(play.root.head().title).toBe("Logs of shop - Botel")
			// Emptying the field is enough to see the others again.
			yield* play.type(search, "")
			expect(address()).toBe("/logs?service=shop&severity=WARN")
		}))
})

test("the address alone brings back the filters, also a level that has no link of its own", () => {
	const server = fakeServer({ "/api/logs": () => Response.json(list([])) })
	return open("/logs?service=mail&severity=notice&body=sent", server, (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("link", text("mail"))).toHaveAttribute("aria-current", "true")
			yield* play.expect(HtmlLocator.role("link", text("notice"))).toHaveAttribute("aria-current", "true")
			yield* play.expect(search).toHaveValue("sent")
			expect(logsOnly(server)).toEqual(["mail notice sent"])
			yield* play.expect(heading("No logs match")).toExist()
			yield* follow(play, "Show all logs")
			yield* play.expect(search).toHaveValue("")
			yield* play.expect(heading("No logs yet")).toExist()
		}))
})

test("older logs come with the cursor and stay in place until Refresh", () => {
	let fails = false
	const server = fakeServer({
		"/api/logs": ({ searchParams }) => (fails ? new Response("", { status: 400 }) : Response.json(searchParams.get("cursor") === null ? list([log(1), log(2)], "after-2") : list([log(3)]))),
	})
	return open("/logs?service=shop", server, (play) =>
		Effect.gen(function* () {
			const more = HtmlLocator.role("button", text("Load more"))
			yield* TestClock.adjust("5 seconds")
			expect(logsOnly(server)).toHaveLength(2)

			fails = true
			yield* play.click(more)
			yield* play.expect(HtmlLocator.role("alert")).toHaveText(/Can't load more logs/)
			yield* play.expect(row(2)).toExist()
			fails = false
			yield* play.click(more)
			expect(logsOnly(server).at(-1)).toBe("shop after-2")
			yield* play.expect(row(3)).toExist()
			yield* play.expect(row(1)).toExist()
			yield* play.expect(more).toBeAbsent()

			// The pause that had begun before ends with one more round.
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(row(3)).toExist()
			const asked = logsOnly(server).length
			yield* TestClock.adjust("1 minute")
			expect(logsOnly(server)).toHaveLength(asked)
			yield* play.click(HtmlLocator.role("button", text("Refresh")))
			yield* play.expect(row(3)).toBeAbsent()
			yield* TestClock.adjust("5 seconds")
			expect(logsOnly(server)).toHaveLength(asked + 2)
		}))
})

test("a log shows its attributes, only its own, and links to its span", () =>
	open("/logs", fakeServer({ "/api/logs": () => Response.json(list([log(1), log(2), log(3, { spanId: null }), log(4, { traceId: null, spanId: null })])) }), (play) =>
		Effect.gen(function* () {
			const buttons = HtmlLocator.queryAllByRole(play.root.container, "button", { name: /details/ })
			expect(buttons).toHaveLength(4)
			yield* play.click(HtmlLocator.role("button", text(/^\d\d:\d\d:58\.000, details/)))
			yield* play.expect(row(2)).toHaveText(/db 2/)
			expect(namesOf(play, "row", /db \d/)).toHaveLength(1)
			// One for wide screens and one for narrow ones.
			const links = HtmlLocator.queryAllByRole(play.root.container, "link", { name: "Trace" }).map((link) => link.attrs!.href)
			expect(links).toEqual(["/trace/t1?span=b", "/trace/t1?span=b", "/trace/t1?span=b", "/trace/t1?span=b", "/trace/t1", "/trace/t1"])
		})))

test("a failed read says so, keeps the logs and does not end refreshing", () => {
	let state: "down" | "up" = "down"
	const gate = Deferred.makeUnsafe<Response>()
	let isFirst = true
	const server = fakeServer({
		"/api/logs": () => {
			if (isFirst) {
				isFirst = false
				return Deferred.await(gate)
			}
			return state === "down" ? new Response("", { status: 400 }) : Response.json(list([log(1)]))
		},
	})
	return open("/logs", server, (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("status")).toHaveText("Loading the logs…")
			yield* Deferred.succeed(gate, new Response("", { status: 400 }))
			yield* play.expect(HtmlLocator.role("alert")).toHaveText(/Can't load the logs/)
			state = "up"
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(row(1)).toExist()
			state = "down"
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(lastAnswer).toExist()
			yield* play.expect(row(1)).toExist()
			state = "up"
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(lastAnswer).toBeAbsent()
		}))
})

test("choosing one slow filter after the other starts at most two searches, and never one that nobody waits for", () => {
	const gate = Deferred.makeUnsafe<void>()
	const server = fakeServer({ "/api/logs": ({ searchParams }) => Effect.as(Deferred.await(gate), Response.json(list([log(1, { body: `log 1 ${searchParams.get("severity")}` })]))) })
	return open("/logs", server, (play) =>
		Effect.gen(function* () {
			for (const level of ["ERROR", "WARN", "INFO", "DEBUG"]) yield* follow(play, level)
			expect(logsOnly(server)).toEqual(["", "ERROR"])
			yield* play.expect(Locator.text("Loading the logs…")).toExist()
			yield* Deferred.succeed(gate, undefined)
			yield* play.expect(row(1)).toHaveText(/DEBUG/)
			expect(logsOnly(server)).toEqual(["", "ERROR", "DEBUG"])
		}))
})

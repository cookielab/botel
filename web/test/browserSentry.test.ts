import { connect, createServer, type AddressInfo } from "node:net"
import { DatabaseSync } from "node:sqlite"
import { chromium } from "playwright"
import { expect, onTestFinished, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"
import { openPage } from "./browser.ts"
import { askFrom, bundle, dsn, envelope, errorOf, errorsOf, groupsOf, newId, startSite } from "./sentry.ts"

/** Throws the same error twice from one place and once from another, and one that nobody catches. */
const program = (url: string, service: string) => `
import * as Sentry from "sentry"
Sentry.init({ dsn: ${JSON.stringify(dsn(url, service))}, beforeSend: (event) => event.message === "refused" ? { ...event, event_id: "odd" } : event })
const users = new Map()
function load(id) { if (!users.has(id)) throw new TypeError("no user " + id); return users.get(id) }
function open(id) { try { document.title = load(id) } catch (error) { Sentry.captureException(error) } }
function save(id) { try { document.body.append(load(id)) } catch (error) { Sentry.captureException(error) } }
Sentry.captureMessage("refused")
for (const id of [1, 2]) open(id)
save(3)
setTimeout(() => { throw new RangeError("nobody caught it") }, 50)
`

test("pages of another origin report their errors with both versions of the SDK, minified or not", async () => {
	const botel = await startBotel(temporaryDatabase())
	const builds = [["v11", "@sentry/browser", false], ["v11min", "@sentry/browser", true], ["v10", "@sentry/browser-10", false], ["v10min", "@sentry/browser-10", true]] as const
	const messages: Record<string, ReadonlyArray<unknown>> = {}
	await Promise.all(builds.map(async ([service, sdk, minify]) => {
		const site = await startSite(await bundle(program(botel.url, service), sdk, minify))
		const { page, errors } = await openPage()
		const statuses: Array<number> = []
		page.on("response", (response) => response.url().includes("/envelope/") && statuses.push(response.status()))
		await page.goto(site)
		await expect.poll(async () => (await groupsOf(botel, service)).length).toBe(3)
		// The page can read every answer, also that for the refused one.
		expect(new Set(statuses)).toEqual(new Set([200]))
		await expect.poll(() => errors).toEqual(["nobody caught it"])
		messages[service] = (await groupsOf(botel, service)).map(({ type, value, count, unhandledCount }) => [type, value, count, unhandledCount])
		const { event, handled } = await errorOf(botel, (await groupsOf(botel, service))[0]!.lastEventId)
		expect(handled).toBe(false)
		expect(event).toMatchObject({ request: { url: `${site}/` }, exception: { values: [{ stacktrace: { frames: expect.arrayContaining([expect.objectContaining({ in_app: true, lineno: expect.any(Number) })]) } }] } })
		await page.close()
	}))
	// The same function throws all three. Two calls are two groups, also where the names are gone.
	const expected = [["RangeError", "nobody caught it", 1, 1], ["TypeError", "no user 3", 1, 0], ["TypeError", "no user 2", 2, 0]]
	expect(messages).toEqual({ v11: expected, v11min: expected, v10: expected, v10min: expected })
	expect(botel.output.stderr.match(/refused an error: it has no ID/g)?.length).toBe(4)
	// Names, files and lines differ between the builds, so nothing is in a group of another one.
	expect((await groupsOf(botel)).length).toBe(12)
})

/** A site under a name that later points to Botel, as with DNS rebinding: it serves one page, and Botel gets everything else. */
const startRebound = async (url: string) => {
	const server = createServer((socket) => {
		socket.on("error", () => {}).once("data", (head) => {
			if (head.toString("latin1").startsWith("GET /page ")) return socket.end("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 6\r\nConnection: close\r\n\r\n<body>")
			const botel = connect(Number(new URL(url).port), "127.0.0.1").on("error", () => {})
			botel.write(head)
			socket.pipe(botel).pipe(socket)
		})
	})
	await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening))
	onTestFinished(() => void server.close())
	return `http://evil.example:${(server.address() as AddressInfo).port}`
}

test("a page that somebody opens by accident reads nothing and stores nothing, also through DNS rebinding", async () => {
	const database = temporaryDatabase()
	const botel = await startBotel(database)
	const now = `${Date.now()}000000`
	const trace = JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: "ab".repeat(16), spanId: "cd".repeat(8), name: "op", startTimeUnixNano: now, endTimeUnixNano: now }] }] }] })
	const error = () => envelope({ event_id: newId() }, [{ type: "event" }, { message: "from a page" }])
	const envelopes = "/api/1/envelope/?sentry_key=shop"
	const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP evil.example 127.0.0.1"] })
	onTestFinished(() => browser.close())
	const site = await startSite()
	const reads = ["/api/services", "/api/traces", "/api/errors", "/api/errors/events", "/api/health", "/openapi.json", "/"]
	const page = await browser.newPage()

	// A name that isn't known, a page of this machine on another port, and a rebound name that the browser takes for the same origin.
	for (const [origin, kind] of [[site.replace("127.0.0.1", "evil.example"), "evil"], [site, "local"], [`${await startRebound(botel.url)}/page`, "rebound"]] as const) {
		await page.goto(origin)
		const target = kind === "rebound" ? new URL(origin).origin : botel.url
		const [readable, unreadable] = kind === "rebound" ? [403, 403] : ["failed", "opaque"]
		for (const path of reads) {
			expect([kind, path, await askFrom(page, `${target}${path}`)]).toEqual([kind, path, readable])
			expect([kind, path, await askFrom(page, `${target}${path}`, { mode: "no-cors" })]).toEqual([kind, path, unreadable])
		}
		for (const path of ["/v1/traces", "/v1/logs", "/v1/metrics"]) {
			// `text/plain` needs no preflight, and JSON does.
			expect(await askFrom(page, `${target}${path}`, { method: "POST", body: trace, mode: "no-cors" })).toBe(unreadable)
			expect(await askFrom(page, `${target}${path}`, { method: "POST", body: trace, headers: { "content-type": "application/json" } })).toBe(readable)
		}
		// Only the local page may report an error, with headers of its own too.
		const status = kind === "local" ? 200 : 403
		expect([kind, await askFrom(page, `${target}${envelopes}`, { method: "POST", body: error() })]).toEqual([kind, status])
		if (kind !== "rebound") expect([kind, await askFrom(page, `${target}${envelopes}`, { method: "POST", body: error(), headers: { "x-custom": "1", "content-type": "application/x-sentry-envelope" } })]).toEqual([kind, kind === "local" ? 200 : "failed"])
	}

	// A form and a new window need no permission either.
	for (const act of [`document.body.innerHTML = '<form method="post" enctype="text/plain" action="${botel.url}/v1/traces"><input name="a"></form>'; document.forms[0].submit()`, `location = "${botel.url}/api/errors"`]) {
		const other = await browser.newPage()
		await other.goto(site)
		const [answer] = await Promise.all([other.waitForResponse((response) => response.url().startsWith(botel.url)), other.evaluate(act)])
		expect(answer.status()).toBe(403)
	}
	// The web app itself works, and so does a link to it.
	await page.goto(site)
	await Promise.all([page.waitForResponse((response) => response.url().includes("/api/traces") && response.status() === 200), page.evaluate(`location = "${botel.url}/traces"`)])

	expect((await errorsOf(botel)).length).toBe(2)
	const probe = new DatabaseSync(database, { readOnly: true })
	expect(probe.prepare("SELECT (SELECT count(*) FROM spans) + (SELECT count(*) FROM logs) + (SELECT count(*) FROM metric_points) AS count").get()).toEqual({ count: 0 })
	probe.close()
})

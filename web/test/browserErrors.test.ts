import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { Page } from "playwright"
import { expect, onTestFinished, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"
import { longestPause, openPage, violations, watchPauses } from "./browser.ts"
import { bundle, dsn, envelope, errorsOf, newId, sendEnvelope, startService, startSite } from "./sentry.ts"

/** A service whose answer to every order is that it failed. It is a file, so that the SDK finds its source. */
const orders = (url: string) => {
	const directory = mkdtempSync(join(tmpdir(), "botel-orders-"))
	onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
	const file = join(directory, "orders.cjs")
	writeFileSync(file, `
const Sentry = require("node:module").createRequire(${JSON.stringify(resolve(import.meta.dirname, "../package.json"))})("@sentry/node")
Sentry.init({ dsn: ${JSON.stringify(dsn(url, "orders"))}, tracesSampleRate: 1, traceLifecycle: "static" })
const prices = new Map()
const priceOf = (sku) => {
	return prices.get(sku).amount
}
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "sentry-trace, baggage" }
require("node:http").createServer((request, response) => {
	if (request.method === "OPTIONS") return response.writeHead(204, cors).end()
	try {
		const price = priceOf("b-1")
		response.writeHead(200, cors).end(String(price))
	} catch (error) {
		Sentry.captureException(new Error("cannot price the order", { cause: error }))
		response.writeHead(500, cors).end()
	}
}).listen(0, "127.0.0.1", function () { console.log("http://127.0.0.1:" + this.address().port) })`)
	return startService(`import { createRequire } from "node:module"; createRequire(import.meta.url)(${JSON.stringify(file)})`)
}

const shop = (url: string, api: string) => `
import * as Sentry from "sentry"
Sentry.init({ dsn: ${JSON.stringify(dsn(url, "web_shop"))}, release: "shop@1", tracesSampleRate: 1, traceLifecycle: "static", tracePropagationTargets: ["${api}"], integrations: [Sentry.browserTracingIntegration({ idleTimeout: 300 })] })
document.body.innerHTML = "<button>Buy</button>"
document.querySelector("button").onclick = () => Sentry.startSpan({ name: "buy", op: "ui.action" }, async () => {
	const answer = await fetch("${api}/order", { method: "POST" })
	if (!answer.ok) throw new TypeError("no receipt for the order")
})`

test("somebody goes from the list to the error, to the line in the code, to the trace with the request that failed, and back", async () => {
	const botel = await startBotel(temporaryDatabase())
	const api = await orders(botel.url)
	const site = await startSite(await bundle(shop(botel.url, api), "@sentry/browser", false))
	const { page: tab } = await openPage()
	await tab.goto(site)
	await tab.click("button")
	await expect.poll(async () => (await errorsOf(botel)).length, { timeout: 20_000 }).toBe(2)
	await expect.poll(async () => (await (await fetch(`${botel.url}/api/spans/search?operation=buy`)).json()).data.length, { timeout: 20_000 }).toBe(1)
	await expect.poll(async () => (await (await fetch(`${botel.url}/api/spans/search?service=orders`)).json()).data.length, { timeout: 20_000 }).toBeGreaterThan(0)

	const { page, errors, asked } = await openPage()
	const stack = page.getByRole("region", { name: "Stack trace" })
	const details = page.getByRole("complementary", { name: "Selected span" })
	await page.goto(botel.url)
	await page.getByRole("link", { name: "Errors" }).click()
	const row = page.getByRole("row", { name: "no receipt for the order" })
	await row.getByText("unhandled", { exact: true }).waitFor()
	await row.getByText(`From a page of ${site}`).waitFor()
	await row.getByRole("link").click()
	await stack.getByText(new RegExp(`^${site}/app\\.js:\\d+:\\d+$`)).first().waitFor()
	await page.getByRole("region", { name: /^Breadcrumbs/ }).getByText(`${api}/order`).waitFor()
	const address = page.url()

	// The trace has the request, and below it what the service did.
	await page.getByRole("link", { name: "Show in the trace" }).click()
	await page.getByRole("tab", { name: "Errors (2)" }).waitFor()
	await page.getByRole("row", { name: /^error, POST .*\/order, web_shop/ }).waitFor()
	await details.getByRole("link", { name: "TypeError: no receipt for the order" }).click()
	await stack.waitFor()
	expect(page.url()).toBe(address)
	await page.goBack()
	await page.getByRole("tab", { name: "Errors (2)" }).click()
	await page.getByRole("link", { name: "Error: cannot price the order" }).click()

	// The cause is in the source of the service, with its place marked.
	await stack.getByText("Cause of Error").waitFor()
	const line = stack.getByRole("listitem").filter({ hasText: "return prices.get(sku).amount" }).last()
	expect([await line.getAttribute("aria-current"), await line.locator("mark").textContent()]).toEqual(["true", ".amount"])
	for (const _ of ["trace", "error", "list"]) await page.goBack()
	await row.waitFor()
	expect(errors).toEqual([])
	expect(asked.filter((one) => !one.startsWith(botel.url))).toEqual([])
})

const HOSTILE = `<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>\u001b[201~\u001b]0;x\u0007\rrm -rf ~\u202egnp\u009b31m`
const frame = (index: number, more: Record<string, unknown> = {}) => ({ filename: "/src/deep.js", function: `step${index}`, lineno: index + 1, colno: 1, in_app: true, ...more })
const thrown = (type: string, value: string, frames: ReadonlyArray<unknown>, more: Record<string, unknown> = {}) => ({ type, value, stacktrace: { frames }, ...more })
const report = async (url: string, event: Record<string, unknown>, key = "shop") => {
	const event_id = newId()
	expect((await sendEnvelope(url, envelope({ event_id }, [{ type: "event" }, { timestamp: Date.now() / 1000, ...event }]), {}, key))[0]).toBe(200)
	const { groupId } = (await (await fetch(`${url}/api/errors/events/${event_id}/brief`)).json()).data
	return `${url}/errors/${groupId}?event=${event_id}`
}
/** What the clipboard would get if all of the page was selected. */
const selected = (page: Page) => page.evaluate(() => (document.querySelectorAll("details").forEach((one) => (one.open = true)), getSelection()!.selectAllChildren(document.body), getSelection()!.toString()))

test("markup and control characters in every field stay text that is safe to paste", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const bad = { [HOSTILE]: HOSTILE }
	const address = await report(url, {
		level: HOSTILE, environment: HOSTILE, release: HOSTILE, transaction: HOSTILE, tags: bad, user: bad, request: bad, contexts: { [HOSTILE]: bad }, extra: bad, ...bad,
		breadcrumbs: [{ category: HOSTILE, message: HOSTILE, level: HOSTILE, data: bad }],
		exception: { values: [thrown(HOSTILE, HOSTILE, [frame(1)]), thrown(HOSTILE, HOSTILE, [frame(1, { function: HOSTILE, filename: HOSTILE, context_line: HOSTILE, pre_context: [HOSTILE], vars: bad }), frame(2, { in_app: false, module: HOSTILE })])] },
	})
	const { page, errors, asked } = await openPage()
	for (const one of [`${url}/errors`, address]) {
		await page.goto(one)
		await page.getByText("<script>window.pwned=1</script>").first().waitFor()
		const text = await selected(page)
		expect(text).toContain("[U+001B][201~")
		expect(text).not.toMatch(/[\0-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e]/)
		expect(await page.evaluate(() => [document.querySelectorAll("#app img, #app script").length, "pwned" in window])).toEqual([0, false])
		expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
	}
	expect(errors).toEqual([])
	expect(asked.filter((one) => !one.startsWith(url))).toEqual([])
})

test("a stack of 1,000 frames and a message of 1 MB open without a long pause", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const context = { context_line: "return next(depth + 1)", pre_context: ["a", "b", "c", "d", "e"], post_context: ["f", "g", "h", "i", "j"], vars: { depth: 1, name: "x" } }
	const deep = await report(url, { exception: { values: [thrown("RangeError", "too deep", Array.from({ length: 1000 }, (_, index) => frame(index, context)))] } })
	const long = await report(url, { exception: { values: [thrown("Error", "The river rose again. ".repeat(45_000), [frame(1)])] } })
	for (const [address, text] of [[deep, "step999"], [long, "(990,000 characters)"]] as const) {
		const { page } = await openPage()
		await watchPauses(page)
		await page.goto(address)
		await page.getByText(text).first().waitFor()
		expect(await longestPause(page)).toBeLessThan(1000)
		if (address === long) {
			await page.getByText(text).click()
			expect(await longestPause(page)).toBeLessThan(2000)
		}
		await page.close()
	}
})

test("a message is readable to its end on a phone", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const words = "The river rose again last night and we moved the gangway. ".repeat(4)
	const cases = [{ exception: { values: [thrown("Error", words.slice(0, 193), [frame(1)])] } }, { message: words.slice(0, 199) }, { exception: { values: [thrown("Error", words + words, [frame(1)])] } }, { message: words + words }]
	const { page } = await openPage()
	for (const width of [320, 390]) {
		await page.setViewportSize({ width, height: 800 })
		for (const event of cases) {
			const message = event.message ?? event.exception.values[0]!.value
			await page.goto(await report(url, event))
			const text = page.getByText(message.trim(), { exact: true }).filter({ visible: true })
			await text.first().waitFor()
			// One of the places that have the text shows all of it.
			const whole = await text.evaluateAll((all) => all.some((one) => one.scrollHeight <= one.clientHeight + 1 && one.scrollWidth <= one.clientWidth + 1))
			expect([width, message.length, whole]).toEqual([width, message.length, true])
		}
	}
})

test("errors are read and left with the keyboard alone, and the focus stays on what is pressed again", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const now = Date.now() / 1000
	for (let index = 0; index < 60; index++) await report(url, { timestamp: now - index, exception: { values: [thrown("Error", `number ${index}`, [frame(1)])] } })
	const { page } = await openPage()
	const focused = () => page.evaluate(() => document.activeElement?.textContent)
	await page.goto(`${url}/errors`)
	await page.getByRole("link", { name: "Error", exact: true }).press("Enter")
	const older = page.getByRole("link", { name: "Older" })
	await older.focus()
	for (const index of [1, 2, 3]) {
		await page.keyboard.press("Enter")
		await page.getByRole("banner").or(page.locator("header")).getByText(`number ${index}`, { exact: true }).waitFor()
		expect(await focused()).toBe("Older")
	}
	await page.goBack()
	await page.locator("header").getByText("number 2", { exact: true }).waitFor()
	// A link to a part takes the focus along.
	await page.getByRole("link", { name: "Errors of this group (60)" }).press("Enter")
	await page.keyboard.press("Tab")
	expect(await page.evaluate(() => document.activeElement?.closest("section")?.id)).toBe("group")
	await page.getByRole("button", { name: "Load more" }).press("Enter")
	await page.getByRole("region", { name: /^Errors of this group/ }).getByText("number 59").waitFor()
	await page.getByRole("region", { name: /^Errors of this group/ }).getByRole("link").last().press("Enter")
	await page.locator("header").getByText("number 59", { exact: true }).waitFor()
	expect(await page.getByRole("link", { name: "Older" }).getAttribute("aria-disabled")).toBe("true")
})

test.for([["light", 1440], ["dark", 320]] as const)("axe finds no problem on the pages of errors in %s, and %d px are enough", async ([colorScheme, width]) => {
	const { url } = await startBotel(temporaryDatabase())
	const traceId = newId()
	const time = `${Date.now()}000000`
	const span = { traceId, spanId: "1".padStart(16, "0"), name: "POST /order", startTimeUnixNano: time, endTimeUnixNano: time, status: { code: 2 } }
	expect((await fetch(`${url}/v1/traces`, { method: "POST", body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] }) })).status).toBe(200)
	const event = {
		contexts: { trace: { trace_id: traceId, span_id: span.spanId } }, environment: "long".repeat(90), tags: { ["key".repeat(80)]: "value".repeat(90) }, exception: { values: [thrown("KeyError", "k", [frame(1)]), thrown("Name".repeat(40), "https://a.example/" + "long".repeat(50), [frame(1, { in_app: false }), frame(2, { context_line: "x".repeat(400), vars: { a: "1" } })], { mechanism: { handled: false } })] },
		breadcrumbs: Array.from({ length: 30 }, (_, index) => ({ timestamp: Date.now() / 1000, category: "console.with.a.long.name", level: "warning", message: `crumb ${index}`, data: { url: "https://a.example/" + "long".repeat(50) } })),
	}
	await report(url, { message: "queue is long", level: "warning", timestamp: Date.now() / 1000 - 5 })
	const address = await report(url, event)
	const { page } = await openPage({ colorScheme, viewport: { width, height: 800 } })
	const check = async (what: string) => {
		expect([what, await violations(page)]).toEqual([what, []])
		expect([what, await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)]).toEqual([what, 0])
	}
	await page.goto(`${url}/errors`)
	await page.getByText("queue is long").waitFor()
	await check("list")
	await page.goto(address)
	await page.getByText("crumb 29").waitFor()
	await check("error")
	await page.evaluate(() => document.querySelectorAll("details").forEach((one) => (one.open = true)))
	await check("open")
	for (const view of ["", "&view=errors"]) {
		await page.goto(`${url}/trace/${traceId}?span=${span.spanId}${view}`)
		await page.getByRole("tab", { name: "Errors (1)" }).waitFor()
		await page.getByRole("complementary").getByText("Errors (1)").waitFor()
		await check(`trace${view}`)
	}
	for (const path of ["/errors?service=nothing", "/errors/unknown", `${new URL(address).pathname}?event=${newId()}`]) {
		await page.goto(`${url}${path}`)
		await page.getByRole("heading", { name: /^No errors of|does not have/ }).waitFor()
		await check(path)
	}
})

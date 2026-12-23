import { context, SpanStatusCode, trace } from "@opentelemetry/api"
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-proto"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs"
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace"
import axe from "axe-core"
import { type Browser, chromium, type Page } from "playwright"
import { afterAll, beforeAll, expect, test, vi } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"

// A browser on a busy CI runner is slow.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let browser: Browser
beforeAll(async () => {
	browser = await chromium.launch()
})
afterAll(() => browser?.close())

/** What an attacker would send, also with characters that the server refuses in an address unless they are escaped. */
const HOSTILE = `<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>{a|b}^`

/** What a real app does: a request that fails in a call to the database, with a log. */
const exportFailedRequest = async (url: string, serviceName: string, text: string) => {
	const resource = resourceFromAttributes({ "service.name": serviceName })
	const spans = new TracerProvider({ resource, spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${url}/v1/traces` }) })] })
	const logs = new LoggerProvider({ resource, processors: [new SimpleLogRecordProcessor({ exporter: new OTLPLogExporter({ url: `${url}/v1/logs` }) })] })
	const tracer = spans.getTracer("shop")
	const root = tracer.startSpan(`GET ${text}`)
	const child = tracer.startSpan(`SELECT ${text}`, { attributes: { [text]: text, "db.system": "postgresql" } }, trace.setSpan(context.active(), root))
	child.addEvent(text, { [text]: text })
	child.setStatus({ code: SpanStatusCode.ERROR })
	logs.getLogger("shop").emit({ severityText: "ERROR", body: `failed ${text}`, context: trace.setSpan(context.active(), child) })
	child.end()
	root.end()
	await Promise.all([spans.shutdown(), logs.shutdown()])
}

/** Opens a page, and collects its errors and every address that it asks for. */
const openPage = async (options: Parameters<Browser["newPage"]>[0] = {}) => {
	const page = await browser.newPage(options)
	const errors: Array<string> = []
	const asked: Array<string> = []
	page.on("pageerror", (error) => errors.push(error.message))
	page.on("console", (message) => message.type() === "error" && errors.push(message.text()))
	page.on("request", (request) => asked.push(request.url()))
	return { page, errors, asked }
}

test("a trace from an OpenTelemetry app opens in the app that the binary serves, and survives a reload", async () => {
	const { url } = await startBotel(temporaryDatabase())
	await exportFailedRequest(url, "shop", "/cart")
	const { page, errors, asked } = await openPage()

	await page.goto(url)
	await page.getByRole("link", { name: "GET /cart" }).click()
	await page.waitForURL(/\/trace\/[0-9a-f]{32}$/)
	await page.getByRole("row", { name: /^GET \/cart, shop, / }).waitFor()
	await page.getByRole("row", { name: /^error, SELECT \/cart, shop, .*, 1 log$/ }).waitFor()

	await page.getByRole("treegrid").press("End")
	const details = page.getByRole("complementary", { name: "Selected span" })
	await details.getByText("postgresql").waitFor()
	await details.getByText("failed /cart").waitFor()

	await page.reload()
	await details.getByText("postgresql").waitFor()
	await details.getByRole("button", { name: "Close the details" }).press("Enter")
	await details.waitFor({ state: "detached" })
	// The keys work at once, without a click into the waterfall.
	await page.keyboard.press("ArrowDown")
	await page.getByRole("heading", { name: "GET /cart", level: 2 }).waitFor()

	await page.getByRole("link", { name: "API reference" }).click()
	await page.getByRole("heading", { name: "List recent traces" }).waitFor()
	expect(errors).toEqual([])
	expect(asked.filter((address) => !address.startsWith(url))).toEqual([])
})

test("telemetry with markup in it is shown as text", async () => {
	const { url } = await startBotel(temporaryDatabase())
	await exportFailedRequest(url, HOSTILE, HOSTILE)
	const { page, errors } = await openPage()

	await page.goto(`${url}/traces`)
	await page.getByRole("link", { name: HOSTILE, exact: true }).click()
	await page.reload()
	await page.getByRole("heading", { name: HOSTILE, level: 1, exact: true }).waitFor()
	await page.getByRole("link", { name: `GET ${HOSTILE}` }).click()
	await page.getByRole("treegrid").press("End")
	await page.getByRole("complementary").getByText(HOSTILE, { exact: true }).nth(5).waitFor()
	await page.getByRole("tab", { name: "Logs (1)" }).click()
	await page.getByRole("cell", { name: `failed ${HOSTILE}` }).waitFor()
	expect(await page.evaluate(() => [document.querySelectorAll("#app img, #app script").length, "pwned" in window])).toEqual([0, false])
	expect(errors).toEqual([])
})

/** Sends spans and logs as they are. IDs are filled up with zeros. */
const send = async (url: string, spans: ReadonlyArray<Record<string, unknown>>, logs: ReadonlyArray<Record<string, unknown>> = []) => {
	const traceId = "1".padStart(32, "0")
	const time = (at: number) => `${BigInt(at) * 1_000_000n}`
	const resource = { attributes: [{ key: "service.name", value: { stringValue: "shop" } }] }
	const now = Date.now()
	const bodies = {
		traces: { resourceSpans: [{ resource, scopeSpans: [{ spans: spans.map(({ id, parent, at = now, ...span }) => ({ traceId, spanId: `${id}`.padStart(16, "0"), parentSpanId: parent === undefined ? "" : `${parent}`.padStart(16, "0"), startTimeUnixNano: time(at as number), endTimeUnixNano: time((at as number) + 100), ...span })) }] }] },
		logs: { resourceLogs: [{ resource, scopeLogs: [{ logRecords: logs.map(({ span, at = now, body }) => ({ traceId, spanId: `${span}`.padStart(16, "0"), timeUnixNano: time(at as number), severityText: "INFO", body: { stringValue: body } })) }] }] },
	}
	for (const [signal, body] of Object.entries(bodies)) {
		const response = await fetch(`${url}/v1/${signal}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
		expect(response.status).toBe(200)
	}
	return `${url}/trace/${traceId}`
}
const attribute = (key: string, stringValue: string) => ({ key, value: { stringValue } })

test("text of any length does not freeze the page", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const long = "SELECT column_name, ".repeat(5_000)
	await send(url, [{ id: 1, name: long, attributes: [attribute("prompt", long), attribute(long, "x")], events: [{ name: long, timeUnixNano: "1" }] }], [{ span: 1, body: long }])
	const { page } = await openPage()
	await page.addInitScript("window.tasks = [0]; new PerformanceObserver((list) => tasks.push(...list.getEntries().map((entry) => entry.duration))).observe({ type: 'longtask', buffered: true })")
	// In the bundled fonts, one of these texts takes more than two seconds on a fast computer.
	const longest = async () => {
		await page.waitForTimeout(100)
		return page.evaluate<number>("Math.max(...tasks)")
	}

	await page.goto(`${url}/traces`)
	await page.getByRole("link", { name: "SELECT column_name" }).click()
	await page.getByRole("treegrid").press("End")
	const details = page.getByRole("complementary")
	const folded = details.locator("summary")
	await folded.nth(4).waitFor()
	expect(await folded.count()).toBe(5)
	for (const summary of await folded.all()) await summary.click()
	await page.getByRole("tab", { name: "Logs (1)" }).click()
	await page.getByRole("table").locator("summary").click()
	expect(await longest()).toBeLessThan(1000)
})

test("a long name leaves the details within reach, and the next span starts folded and at the top", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const prompt = attribute("prompt", "word ".repeat(1000))
	const address = await send(url, [
		{ id: 1, name: "SELECT column_name, ".repeat(100), attributes: [prompt, attribute("db.system", "postgresql")] },
		{ id: 2, parent: 1, name: "second", attributes: [prompt] },
	])
	const { page } = await openPage({ viewport: { width: 1440, height: 700 } })
	await page.goto(address)
	await page.getByRole("treegrid").press("Home")
	const details = page.getByRole("complementary")
	// A trial checks that nothing covers it.
	await details.getByText("postgresql").click({ trial: true, timeout: 5000 })
	await details.locator("details").last().locator("summary").click()
	await details.evaluate((element) => element.scrollTo(0, 500))

	await page.getByRole("treegrid").press("End")
	await details.getByRole("heading", { name: "second" }).waitFor()
	expect(await details.locator("details[open]").count()).toBe(0)
	expect(await details.evaluate((element) => element.scrollTop)).toBe(0)
})

test("the logs of a trace from days ago are shown, also on a narrow screen, where they lead to their span", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const at = Date.now() - 3 * 86_400_000
	const address = await send(url, [{ id: 1, name: "GET /cart", at }], [{ span: 1, at, body: "from days ago" }])
	const { page } = await openPage({ viewport: { width: 390, height: 844 } })
	await page.goto(`${address}?view=logs`)
	await page.getByText("from days ago").waitFor({ timeout: 5000 })
	await page.getByRole("button", { name: "GET /cart" }).click()
	await page.getByRole("complementary", { name: "Selected span" }).waitFor()
	await page.keyboard.press("Escape")
	await page.getByRole("complementary", { name: "Selected span" }).waitFor({ state: "detached", timeout: 5000 })
})

test.for([320, 360])("a long span name fits a phone that is %d px wide, and can be read in full", async (width) => {
	const { url } = await startBotel(temporaryDatabase())
	const names = ["GET /api/v1/organizations/{organizationId}/projects/{projectId}/environments/{environmentId}/deploys", "W".repeat(60)]
	const address = await send(url, names.map((name, index) => ({ id: index + 1, name })), names.map((_, index) => ({ span: index + 1, body: "a message that is long enough to need more than one line" })))
	const { page } = await openPage({ viewport: { width, height: 740 } })
	await page.goto(`${address}?view=logs`)
	const logs = page.getByRole("region", { name: "Logs of the trace" })
	for (const name of names) {
		await logs.getByRole("button", { name }).click()
		await page.getByRole("complementary").locator("dd").getByText(name, { exact: true }).waitFor({ timeout: 5000 })
		expect(await logs.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0)
	}
})

test("closing the details gives the focus to the view, also if it has no logs", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const address = await send(url, [{ id: 1, name: "GET /cart" }])
	const { page } = await openPage()
	await page.goto(`${address}?span=${"1".padStart(16, "0")}&view=logs`)
	await page.getByRole("heading", { name: "No logs in this trace" }).waitFor()
	await page.getByRole("button", { name: "Close the details" }).press("Enter")
	await page.getByRole("complementary").waitFor({ state: "detached" })
	expect(await page.evaluate(() => document.activeElement?.id)).toBe("waterfall")
})

test("the first link skips to the content", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const address = await send(url, [{ id: 1, name: "GET /cart" }])
	const { page } = await openPage()
	for (const path of [`${url}/traces`, address, `${url}/docs`]) {
		await page.goto(path)
		await page.getByRole("heading", { level: 1 }).waitFor()
		await page.keyboard.press("Tab")
		await page.keyboard.press("Enter")
		expect(await page.evaluate(() => document.activeElement?.id)).toBe("main")
		await page.getByRole("heading", { level: 1 }).waitFor()
	}
})

const violations = (page: Page) =>
	page.evaluate(`${axe.source}; axe.run().then(({ violations }) => violations.map(({ id, nodes }) => id + ": " + nodes.map((node) => node.html).join(" ")))`)

test.for(["light", "dark"] as const)("axe finds no problem on any page in %s", async (colorScheme) => {
	const { url } = await startBotel(temporaryDatabase())
	await exportFailedRequest(url, "shop", "/cart")
	const { page } = await openPage({ colorScheme })

	await page.goto(url)
	await page.getByRole("link", { name: "GET /cart" }).waitFor()
	expect(await violations(page)).toEqual([])
	await page.getByRole("link", { name: "GET /cart" }).click()
	await page.getByRole("treegrid").press("End")
	await page.getByRole("complementary").getByText("failed /cart").waitFor()
	expect(await violations(page)).toEqual([])
	await page.getByRole("tab", { name: "Logs (1)" }).click()
	await page.getByRole("cell", { name: "failed /cart" }).waitFor()
	expect(await violations(page)).toEqual([])
	await page.goto(`${url}/docs`)
	await page.getByRole("heading", { name: "List recent traces" }).waitFor()
	expect(await violations(page)).toEqual([])
	await page.goto(`${url}/trace/unknown`)
	await page.getByRole("heading", { name: "Botel does not have this trace" }).waitFor()
	expect(await violations(page)).toEqual([])
})

test("axe finds no problem after the selected row was scrolled out of view", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const address = await send(url, [{ id: 1, name: "root" }, ...Array.from({ length: 200 }, (_, index) => ({ id: index + 2, parent: 1, name: `child ${index}` }))])
	const { page } = await openPage()
	await page.goto(address)
	const grid = page.getByRole("treegrid")
	await grid.press("Home")
	expect(await grid.getAttribute("aria-activedescendant")).toBe("span-0")
	await grid.evaluate((element) => element.scrollTo(0, element.scrollHeight))
	await page.getByRole("row", { name: "child 199" }).waitFor()
	expect(await violations(page)).toEqual([])
})

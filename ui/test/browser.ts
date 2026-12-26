import axe from "axe-core"
import { type Browser, chromium, type Page } from "playwright"
import { afterAll, beforeAll, expect, vi } from "vitest"

// A browser on a busy CI runner is slow.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let browser: Browser
beforeAll(async () => {
	browser = await chromium.launch()
})
afterAll(() => browser?.close())

/** Opens a page, and collects its errors and every address that it asks for. */
export const openPage = async (options: Parameters<Browser["newPage"]>[0] = {}) => {
	const page = await browser.newPage(options)
	page.setDefaultTimeout(10_000)
	const errors: Array<string> = []
	const asked: Array<string> = []
	page.on("pageerror", (error) => errors.push(error.message))
	page.on("console", (message) => message.type() === "error" && errors.push(message.text()))
	page.on("request", (request) => asked.push(request.url()))
	return { page, errors, asked }
}

/** Sends spans and logs as they are. IDs are filled up with zeros. */
export const send = async (url: string, spans: ReadonlyArray<Record<string, unknown>>, logs: ReadonlyArray<Record<string, unknown>> = []) => {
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
export const attribute = (key: string, stringValue: string) => ({ key, value: { stringValue } })

/** What axe finds on the page. */
export const violations = (page: Page) =>
	page.evaluate(`${axe.source}; axe.run().then(({ violations }) => violations.map(({ id, nodes }) => id + ": " + nodes.map((node) => node.html).join(" ")))`)

/** Makes the page note how long it is busy at a time. Call it before the page opens. */
export const watchPauses = (page: Page) =>
	page.addInitScript("window.tasks = [0]; new PerformanceObserver((list) => tasks.push(...list.getEntries().map((entry) => entry.duration))).observe({ type: 'longtask', buffered: true })")

/** The longest time in milliseconds that the page was busy so far. The browser reports one a moment after it ended. */
export const longestPause = (page: Page) => page.evaluate<number>("new Promise((done) => setTimeout(() => requestAnimationFrame(() => setTimeout(() => done(Math.max(...tasks)), 100)), 100))")

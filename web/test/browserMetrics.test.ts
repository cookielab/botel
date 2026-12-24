import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-proto"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics"
import type { Page } from "playwright"
import { expect, onTestFinished, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"
import { attribute, longestPause, openPage, violations, watchPauses } from "./browser.ts"

/** An application that counts and times its requests, and exports twice a second. */
const startShop = (url: string) => {
	const provider = new MeterProvider({
		resource: resourceFromAttributes({ "service.name": "shop", "service.instance.id": "a" }),
		readers: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter({ url: `${url}/v1/metrics` }), exportIntervalMillis: 500, exportTimeoutMillis: 500 })],
	})
	const requests = provider.getMeter("shop").createCounter("requests", { unit: "{request}" })
	const duration = provider.getMeter("shop").createHistogram("duration", { unit: "ms" })
	const load = { requests: 2, ms: 7 }
	const timer = setInterval(() => {
		requests.add(load.requests, { route: "/cart" })
		for (let i = 0; i < load.requests; i++) duration.record(load.ms, { route: "/cart" })
	}, 100)
	onTestFinished(async () => {
		clearInterval(timer)
		await provider.shutdown()
	})
	return load
}

/** What the chart says about its newest complete step. */
const reading = async (page: Page) => (await page.getByRole("slider").getAttribute("aria-valuetext"))!
const numberIn = async (page: Page, pattern: RegExp) => Number((await reading(page)).match(pattern)?.[1]?.replace(",", "") ?? Number.NaN)

test("the request rate and the p95 of an application with the real SDK follow its load, without a reload", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const load = startShop(url)
	const [rate, latency] = await Promise.all([openPage(), openPage()])
	// A service that sends only metrics is in the list of every page.
	await expect.poll(async () => (await (await fetch(`${url}/api/services`)).json()).data, { timeout: 20_000 }).toEqual(["shop"])
	await rate.page.goto(url)
	await rate.page.getByRole("link", { name: "Metrics" }).click()
	await rate.page.getByRole("link", { name: "shop" }).click()
	await rate.page.getByRole("link", { name: "requests" }).click()
	await rate.page.getByRole("link", { name: "5 minutes", exact: true }).click()
	await latency.page.goto(`${url}/metrics?service=shop&name=duration&range=5m`)

	const perSecond = () => numberIn(rate.page, /Rate ([\d.,]+)\/s$/)
	const p95 = () => numberIn(latency.page, /p95 ([\d.,]+) ms/)
	// 20 requests a second of 7 ms, or fewer on a busy machine. The bucket goes from 5 to 10.
	await expect.poll(perSecond, { timeout: 30_000 }).toBeGreaterThan(0)
	expect(await perSecond()).toBeLessThan(40)
	await expect.poll(p95, { timeout: 30_000 }).toBeGreaterThan(5)
	expect(await p95()).toBeLessThanOrEqual(10)

	load.requests = 50
	load.ms = 300
	await expect.poll(perSecond, { timeout: 30_000 }).toBeGreaterThan(100)
	await expect.poll(p95, { timeout: 30_000 }).toBeGreaterThan(250)
	expect([...rate.errors, ...latency.errors]).toEqual([])
	expect([...rate.asked, ...latency.asked].filter((one) => !one.startsWith(url))).toEqual([])
})

test("Botel's own ingest rate follows what clients send", async () => {
	const { url } = await startBotel(temporaryDatabase(), { BOTEL_OTEL_ENABLED: "1" })
	const { page, errors } = await openPage()
	const load = { logs: 2 }
	const timer = setInterval(() => {
		const logRecords = Array.from({ length: load.logs }, () => ({ timeUnixNano: `${Date.now()}000000`, body: { stringValue: "hello" } }))
		void fetch(`${url}/v1/logs`, { method: "POST", body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords }] }] }) }).catch(() => {})
	}, 100)
	onTestFinished(() => clearInterval(timer))
	await expect.poll(async () => (await (await fetch(`${url}/api/services`)).json()).data, { timeout: 20_000 }).toContain("botel")
	await page.goto(`${url}/metrics?service=botel`)
	await page.getByRole("link", { name: "botel.ingest.items" }).click()
	await page.getByRole("link", { name: "5 minutes", exact: true }).click()
	const perSecond = () => numberIn(page, /Rate ([\d.,]+)\/s$/)
	// 20 logs a second, or fewer on a busy machine.
	await expect.poll(perSecond, { timeout: 40_000 }).toBeGreaterThan(5)
	expect(await perSecond()).toBeLessThan(40)
	load.logs = 100
	await expect.poll(perSecond, { timeout: 40_000 }).toBeGreaterThan(200)
	expect(errors).toEqual([])
}, 100_000)

const HOSTILE = `<img src=x onerror="window.pwned=1">`
const MINUTE = 60_000

/** A counter with a series for each route, which counts once a minute for an hour. */
const sendRoutes = async (url: string, name: string, routes: ReadonlyArray<string>, { key = "route", unit = "" } = {}) => {
	const now = Date.now()
	const start = now - 61 * MINUTE
	const dataPoints = routes.flatMap((route, series) =>
		Array.from({ length: 61 }, (_, minute) => ({ startTimeUnixNano: `${start}000000`, timeUnixNano: `${start + (minute + 1) * MINUTE}000000`, asInt: `${(minute + 1) * 60 * (series + 1)}`, attributes: [attribute(key, route)] })))
	const metric = { name, unit, description: name, sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints } }
	const response = await fetch(`${url}/v1/metrics`, { method: "POST", body: JSON.stringify({ resourceMetrics: [{ resource: { attributes: [attribute("service.name", "shop")] }, scopeMetrics: [{ metrics: [metric] }] }] }) })
	expect(response.status).toBe(200)
}

test("50 series are cut with a note, and the pointer and the keyboard read them", async () => {
	const { url } = await startBotel(temporaryDatabase())
	await sendRoutes(url, "requests", Array.from({ length: 50 }, (_, index) => `/route/${index + 1}`))
	const { page } = await openPage()
	await page.goto(`${url}/metrics?service=shop&name=requests`)
	await page.getByLabel("Group by").selectOption("route")
	await page.getByText("30 more groups are not shown").waitFor()
	const slider = page.getByRole("slider")
	expect(await slider.locator("[data-line]").count()).toBe(20)

	// The scale goes to 50, and the lines are at 31 to 50. The pointer goes to the one at 40.
	const { width, height } = (await slider.boundingBox())!
	await slider.hover({ position: { x: width / 2, y: height / 5 } })
	await expect.poll(() => reading(page)).toMatch(/: \/route\/40 40\/s$/)
	await expect.poll(() => page.locator("tr", { hasText: "/route/40" }).getByRole("button").getAttribute("aria-pressed")).toBe("true")
	await page.mouse.move(0, 0)
	await expect.poll(() => reading(page)).toMatch(/: \/route\/50 50\/s$/)

	// The focus stays where the address was changed, or goes to the filters if that place is gone.
	const focused = () => page.evaluate(() => document.activeElement?.closest("label")?.firstChild?.textContent ?? document.activeElement?.textContent)
	await page.getByRole("link", { name: "15 minutes" }).focus()
	await page.keyboard.press("Enter")
	await page.waitForURL(/range=15m/)
	await slider.waitFor()
	expect(await focused()).toBe("15 minutes")
	await page.goBack()
	await page.getByRole("link", { name: "Only this: /route/40" }).focus()
	await page.keyboard.press("Enter")
	await expect.poll(() => reading(page)).toMatch(/: Rate 40\/s$/)
	expect(await focused()).toBe("Filter by")
	await slider.focus()
	await page.keyboard.press("Home")
	await page.keyboard.press("ArrowRight")
	await expect.poll(() => slider.getAttribute("aria-valuenow")).toBe("1")
	await page.getByRole("button", { name: "Show all values" }).press("Enter")
	expect(await page.getByRole("region", { name: "All values" }).getByRole("row").count()).toBeGreaterThan(58)
	await page.goBack()
	await page.getByText("30 more groups are not shown").waitFor()
})

test("the selects stay what they are when the chart comes after them", async () => {
	const { url } = await startBotel(temporaryDatabase())
	await sendRoutes(url, "requests", ["/a", "/b"])
	const { page } = await openPage()
	const chart = Promise.withResolvers<void>()
	await page.route("**/api/metrics/series?*", async (route) => {
		await chart.promise
		await route.continue()
	})
	await page.goto(`${url}/metrics?service=shop&name=requests`)
	await page.getByLabel("Group by").locator("option", { hasText: "route" }).waitFor({ state: "attached" })
	await page.getByLabel("Group by").focus()
	chart.resolve()
	await page.getByRole("slider").waitFor()
	expect(await page.getByLabel("Group by").evaluate((select) => select === document.activeElement)).toBe(true)
})

test("10,000 points are drawn and read without a pause", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const { page } = await openPage()
	await watchPauses(page)
	const from = Date.parse("2026-01-01T00:00:00Z")
	const time = (step: number) => new Date(from + step * 5000).toISOString()
	const groups = Array.from({ length: 20 }, (_, group) => ({
		group: `/route/${group}`, seriesCount: 1, total: { increase: 1, rate: 1 }, completeUntil: time(500),
		points: Array.from({ length: 500 }, (_, step) => ({ time: time(step), rate: group + Math.sin(step / 9 + group), increase: 1 })),
	}))
	const metric = { name: "m", serviceName: "shop", type: "sum", unit: null, description: null, temporality: "cumulative", isMonotonic: true, seriesCount: 20, lastPointAt: time(500), groups, leftOut: 0, skippedPoints: 0 }
	await page.route("**/api/metrics/series?*", (route) => route.fulfill({ json: { data: [metric], meta: { from: time(0), to: time(500), step: 5, truncated: false } } }))
	await page.goto(`${url}/metrics?name=m&by=route`)
	const slider = page.getByRole("slider")
	await slider.waitFor()
	const { x, y, width, height } = (await slider.boundingBox())!
	for (let step = 0; step < 50; step++) await page.mouse.move(x + (width * step) / 50, y + (height * (step % 10)) / 10)
	expect(await longestPause(page)).toBeLessThan(1000)
	// All of them as text take longer, but only someone who asks for them waits.
	await page.getByRole("button", { name: "Show all values" }).click()
	await page.getByRole("region", { name: "All values" }).waitFor()
	expect(await longestPause(page)).toBeLessThan(2000)
})

test.for(["light", "dark"] as const)("the pages have nothing that axe finds in %s colors, stay text and fit 320 px", async (colorScheme) => {
	const { url } = await startBotel(temporaryDatabase())
	const long = "averylongnamewithoutanyspaces".repeat(10)
	await sendRoutes(url, HOSTILE, [HOSTILE, long, "", ...Array.from({ length: 6 }, (_, index) => `/${index}`)])
	const { page, errors } = await openPage({ colorScheme, viewport: { width: 1280, height: 800 } })
	const fits = () => page.evaluate("document.documentElement.scrollWidth <= innerWidth")
	const search = (values: Record<string, string>) => `${url}/metrics?${new URLSearchParams(values)}`

	await page.goto(`${url}/metrics`)
	await page.getByRole("link", { name: HOSTILE }).waitFor()
	expect(await violations(page)).toEqual([])
	await page.goto(search({ service: "shop", name: HOSTILE, by: "route" }))
	await page.getByRole("button", { name: "Show all values" }).click()
	await page.getByRole("button", { name: HOSTILE }).click()
	expect(await violations(page)).toEqual([])
	await page.goto(search({ name: HOSTILE, attr: `route=${HOSTILE}` }))
	await page.getByRole("slider").focus()
	expect(await violations(page)).toEqual([])
	await page.goto(search({ service: "shop", name: "unknown" }))
	await page.getByRole("heading", { name: "No points in this time" }).waitFor()
	expect(await violations(page)).toEqual([])

	await page.setViewportSize({ width: 320, height: 700 })
	await sendRoutes(url, "responses", ["200", "404"], { key: "http.response.status_code", unit: "furlongs-per-fortnight-and-square-metre" })
	for (const range of ["5m", "1h", "7d"]) {
		await page.goto(search({ name: "responses", by: "http.response.status_code", range }))
		await page.getByRole("slider").waitFor()
		expect(await fits()).toBe(true)
	}
	for (const address of [`${url}/metrics`, search({ service: "shop", name: HOSTILE, by: "route" }), search({ name: HOSTILE, attr: `route=${long}` })]) {
		await page.goto(address)
		await page.getByRole(address.includes("name") ? "slider" : "table").waitFor()
		expect(await fits()).toBe(true)
	}
	expect(await page.evaluate(() => [document.querySelectorAll("#app img, #app script").length, "pwned" in window])).toEqual([0, false])
	expect(errors).toEqual([])
})

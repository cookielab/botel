import { DatabaseSync } from "node:sqlite"
import { setTimeout as sleep } from "node:timers/promises"
import { expect, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"
import { openPage, send } from "./browser.ts"
import { errorsOf, groupsOf } from "./sentry.ts"

const ON = { BOTEL_OTEL_ENABLED: "1" }

/** Asks as the web app does to keep a page up to date, which is not recorded. */
const quietly = async (url: string) => ((await (await fetch(url, { headers: { "x-botel-refresh": "1" } })).json()) as { data: any }).data

/** The spans of the only trace of a page with this name, as `<depth> <service> <name>`, once it has as many requests. */
const traceOf = async (url: string, name: string, requests: number) => {
	const spans = async (): Promise<ReadonlyArray<string>> => {
		const found = (await quietly(`${url}/api/traces?service=botel_web`)).filter(({ rootOperationName }: any) => rootOperationName === name)
		if (found.length !== 1) return []
		return (await quietly(`${url}/api/traces/${found[0].traceId}`)).spans.map(({ depth, serviceName, operationName }: any) => `${depth} ${serviceName} ${operationName}`)
	}
	await expect.poll(async () => (await spans()).filter((span) => span.startsWith("1 botel GET ")).length, { timeout: 15_000 }).toBe(requests)
	return spans()
}

test("an error in the web app is on the page of errors, and leads to its page load with the requests of that", async () => {
	const botel = await startBotel(temporaryDatabase(), ON)
	// The times of the logs. Botel has one, that it listens.
	const { page: broken } = await openPage()
	await broken.addInitScript("Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', { get() { throw new TypeError('no such clock') } })")
	await broken.goto(`${botel.url}/logs`)
	await expect.poll(() => groupsOf(botel), { timeout: 15_000 }).toMatchObject([{ serviceName: "botel_web", type: "TypeError", value: "no such clock", unhandledCount: 1, pageOrigin: botel.url }])
	const trace = await traceOf(botel.url, "pageload /logs", 2)
	await broken.close()
	const { version } = (await (await fetch(`${botel.url}/api/health`)).json()) as { version: string }
	expect(await errorsOf(botel)).toMatchObject([{ release: `botel@${version}`, environment: null }])
	// Each request is there once, as the server saw it, and with its statements.
	expect(trace.filter((span) => span.includes("GET /api/")).sort()).toEqual(["1 botel GET /api/logs", "1 botel GET /api/services"])
	expect(trace).toContain("2 botel SELECT logs")

	const { page, errors } = await openPage()
	await page.goto(`${botel.url}/errors`)
	await page.getByRole("link", { name: /TypeError/ }).click()
	await page.getByText("no such clock").first().waitFor()
	await page.getByRole("link", { name: "Show in the trace" }).click()
	await page.getByRole("heading", { name: "pageload /logs", level: 1 }).waitFor()
	expect(errors).toEqual([])
	// A click is a trace too. Its name has no ID, or each trace that somebody opens would have one of its own.
	expect((await traceOf(botel.url, "navigation /trace/{id}", 3)).filter((span) => span.includes("GET /api/traces/{trace_id}"))).toHaveLength(2)
})

test("a selected span is no trace, and a quick Back is one of its own", async () => {
	const botel = await startBotel(temporaryDatabase(), ON)
	const address = await send(botel.url, [1, 2, 3, 4].map((id) => ({ id, name: `step ${id}`, ...(id === 1 ? {} : { parent: 1 }) })))
	const { page } = await openPage()
	await page.goto(address)
	await traceOf(botel.url, "pageload /trace/{id}", 3)
	await page.getByRole("treegrid").press("Home")
	for (const key of ["ArrowDown", "ArrowDown", "ArrowDown"]) {
		await page.keyboard.press(key)
		await sleep(300)
	}
	expect(page.url()).toContain("span=")
	await page.getByRole("link", { name: "Traces", exact: true }).click()
	// What was answered in the last 2 s isn't asked for again.
	await sleep(2500)
	await page.getByRole("link", { name: "Logs", exact: true }).click()
	await sleep(600)
	await page.goBack()
	const traces = async (): Promise<ReadonlyArray<any>> => quietly(`${botel.url}/api/traces?service=botel_web`)
	await expect.poll(async () => (await traces()).map(({ rootOperationName }) => rootOperationName), { timeout: 15_000 }).toEqual(["navigation /traces", "navigation /logs", "navigation /traces", "pageload /trace/{id}"])
	const [back] = await traces()
	expect((await quietly(`${botel.url}/api/traces/${back.traceId}`)).spans.map(({ operationName }: any) => operationName)).toContain("GET /api/traces")
})

test("a page that stays open adds nothing, also if Botel fails, and one that breaks in a loop says so 20 times", async () => {
	const database = temporaryDatabase()
	const botel = await startBotel(database, ON)
	const count = () => probe.prepare("SELECT (SELECT count(*) FROM spans) AS spans, (SELECT count(*) FROM logs) AS logs, (SELECT count(*) FROM error_events) AS errors").get()
	const { page, asked } = await openPage()
	const reports = () => asked.filter((url) => url.includes("/envelope/")).length
	await page.goto(`${botel.url}/errors`)
	await expect.poll(reports, { timeout: 15_000 }).toBe(1)
	await sleep(2500)
	// The server listens before it has created the file.
	const probe = new DatabaseSync(database, { readOnly: true })
	const before = count()
	const refreshes = asked.length
	await sleep(6000)
	expect(asked.length).toBeGreaterThan(refreshes)
	await page.route("**/api/errors?**", (route) => route.fulfill({ status: 500, json: { error: "broken" } }))
	await page.waitForResponse((response) => response.status() === 500)
	await sleep(6000)
	expect([count(), reports()]).toEqual([before, 1])

	await page.evaluate("for (let i = 0; i < 50; i++) setTimeout(() => { throw new Error('again ' + i % 2) })")
	await expect.poll(async () => (await groupsOf(botel)).reduce((sum, group) => sum + group.count, 0), { timeout: 15_000 }).toBe(20)
	await sleep(1000)
	expect(reports()).toBe(21)
	probe.close()
})

import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { Effect } from "effect"
import { expect, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"

const run = Effect.runPromise

type Attributes = Record<string, string>
const attributeList = (attributes: Attributes) => Object.entries(attributes).map(([key, stringValue]) => ({ key, value: { stringValue } }))

/** One OTLP span of a trace that started at `startedAt` and took 100 ms. */
const span = (traceId: string, startedAt: number, attributes: Attributes = {}) => ({
	traceId,
	spanId: `span-${traceId}`,
	name: "GET /cart",
	startTimeUnixNano: `${startedAt}000000`,
	endTimeUnixNano: `${startedAt + 100}000000`,
	attributes: attributeList(attributes),
})

const traces = (spans: ReadonlyArray<ReturnType<typeof span>>) =>
	JSON.stringify({ resourceSpans: [{ resource: { attributes: attributeList({ "service.name": "shop" }) }, scopeSpans: [{ spans }] }] })

test("paging returns every trace exactly once, also with equal times and while new traces arrive", async () => {
	const { api, post } = await startBotel(temporaryDatabase())
	const startedAt = Date.now() - 60_000
	// Ten to a millisecond, so pages of 7 end among equal times.
	const ids = Array.from({ length: 50 }, (_, i) => `old-${String((i * 37) % 50).padStart(2, "0")}`)
	expect((await post(traces(ids.map((id, i) => span(id, startedAt + Math.floor(i / 10)))))).status).toBe(200)

	for (const list of [api.traces, api.searchTraces]) {
		const seen: Array<string> = []
		let cursor: string | null = null
		do {
			const page: Effect.Success<ReturnType<typeof list>> = await run(list({ query: { service: "shop", limit: 7, ...(cursor === null ? {} : { cursor }) } }))
			seen.push(...page.data.map((trace) => trace.traceId))
			cursor = page.meta.truncated ? page.meta.nextCursor : null
			await post(traces([span(`new-${list === api.traces}-${seen.length}`, Date.now())]))
		} while (cursor !== null)
		// The first page also has what the other route's round added.
		expect(seen.filter((id) => id.startsWith("old-")).sort()).toEqual([...ids].sort())
	}
})

test("logs of one time page by their cursor too", async () => {
	const { url, api } = await startBotel(temporaryDatabase())
	const logRecords = Array.from({ length: 5 }, (_, i) => ({ timeUnixNano: `${Date.now() - 1000}000000`.replace(/\d{9}$/, "000000000"), body: { stringValue: `log ${i}` } }))
	await fetch(`${url}/v1/logs`, { method: "POST", body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords }] }] }) })
	const first = await run(api.logs({ query: { limit: 3 } }))
	const second = await run(api.logs({ query: { limit: 3, cursor: first.meta.nextCursor! } }))
	expect([...first.data, ...second.data].map((log) => log.body)).toEqual(["log 4", "log 3", "log 2", "log 1", "log 0"])
	expect(second.meta).toMatchObject({ returned: 2, truncated: false })
})

test("attribute filters come from the query, and their keys and values are only ever data", async () => {
	const { url, api, post } = await startBotel(temporaryDatabase())
	const now = Date.now() - 1000
	const key = `it's "odd" ?1 %`
	await post(traces([span("a", now, { [key]: "x' OR 1=1 --", tenant: "Acme" }), span("b", now, { tenant: "other" })]))
	const ids = async (route: string, params: Record<string, string>) => {
		const response = await fetch(`${url}${route}?${new URLSearchParams(params)}`)
		expect(response.status).toBe(200)
		return ((await response.json()) as { data: ReadonlyArray<{ traceId: string }> }).data.map((item) => item.traceId)
	}
	for (const route of ["/api/traces/search", "/api/spans/search"]) {
		expect(await ids(route, { [`attr.${key}`]: "x' OR 1=1 --" })).toEqual(["a"])
		expect(await ids(route, { [`attr.${key}`]: "x" })).toEqual([])
		expect(await ids(route, { "attr.' OR 1=1 --": "x" })).toEqual([])
		expect(await ids(route, { "attrContains.tenant": "CM" })).toEqual(["a"])
		expect(await ids(route, { "attrContains.tenant": "%" })).toEqual([])
		expect(await ids(route, { operation: `cart" OR "x` })).toEqual([])
	}

	const spans = await run(api.searchSpans({ query: { operation: "cart", status: "ok", limit: 1 } }))
	expect(spans.meta).toEqual({ limit: 1, lookback: "1h", returned: 1, truncated: true, nextCursor: null })
	const stats = await run(api.traceStats({ query: { groupBy: "attr.tenant", agg: "p95_duration", minDurationMs: 100 } }))
	expect(stats.data).toEqual([{ group: "Acme", value: 100, count: 1 }, { group: "other", value: 100, count: 1 }])
	expect((await run(api.traceStats({ query: { groupBy: "service", agg: "count", minDurationMs: 100.5 } }))).data).toEqual([])
})

test("parameters that cannot be read are refused", async () => {
	const { url } = await startBotel(temporaryDatabase())
	for (const query of [
		"traces/search?status=bad",
		"traces/search?minDurationMs=slow",
		"traces/stats?groupBy=service",
		"traces/stats?groupBy=service&agg=max",
		"traces/stats?agg=count",
		"spans/search?status=",
		"spans/search?limit=x",
		"spans/search?limit=1&limit=2",
		"traces/search?operation=%ff",
		"traces/%ff",
		"logs?attr.a=%ff",
		"logs/stats?groupBy=service&agg=avg",
		"logs/stats?agg=count",
		"facets?type=metrics&field=service",
		"facets?type=logs",
		"facets?type=logs&field=service&limit=x",
		// Without a word for the index, each of these would be compared with every value.
		...["spans/search?attrContains.a=", "spans/search?parentOperation=", "traces/search?operation=", "logs?body=", "ai/calls?text="].map((start) => start + "-".repeat(201)),
		// So would a word that the index cannot find.
		`traces/search?aiText=${encodeURIComponent("東".repeat(201))}`,
	]) {
		const response = await fetch(`${url}/api/${query}`)
		expect([query, response.status, await response.json()]).toEqual([query, 400, { error: expect.any(String) }])
	}
	// Without a word this one has no effect.
	expect((await fetch(`${url}/api/traces/search?aiText=${"-".repeat(201)}`)).status).toBe(200)
})

test("the contract is served as OpenAPI", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const response = await fetch(`${url}/openapi.json`)
	expect(response.headers.get("content-type")).toContain("application/json")
	expect(await response.text()).toBe(readFileSync(resolve(import.meta.dirname, "../../build/web/openapi.json"), "utf8"))
})

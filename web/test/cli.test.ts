import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { expect, test } from "vitest"
import { runBotel, startBotel, temporaryDatabase } from "./botel.ts"

const attributes = (values: Record<string, string>) => Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }))

/** Two traces of `shop`, two hours old, each with a log of the same span. The second one has an error, a child and a prompt. */
const seed = async (url: string) => {
	const at = (ms: number) => `${Date.now() - 7_200_000 + ms}000000`
	const resource = { attributes: attributes({ "service.name": "shop" }) }
	const span = (traceId: string, spanId: string, start: number, more: object) => ({ traceId, spanId, startTimeUnixNano: at(start), endTimeUnixNano: at(start + 50), ...more })
	const send = async (path: string, body: object) => expect((await fetch(`${url}${path}`, { method: "POST", body: JSON.stringify(body) })).status).toBe(200)
	await send("/v1/traces", { resourceSpans: [{ resource, scopeSpans: [{ spans: [
		span("t1", "s1", 0, { name: "GET /cart", attributes: attributes({ tenant: "acme" }) }),
		span("t2", "s2", 1000, { name: "POST /order", attributes: attributes({ tenant: "other" }) }),
		span("t2", "s3", 1010, { name: "db insert", parentSpanId: "s2", status: { code: 2 }, attributes: attributes({ sql: "INSERT INTO orders" }) }),
	] }] }] })
	const log = (traceId: string, spanId: string, body: string, severityText: string) => ({ traceId, spanId, severityText, timeUnixNano: at(2000), body: { stringValue: body }, attributes: attributes({ tenant: "acme" }) })
	await send("/v1/logs", { resourceLogs: [{ resource, scopeLogs: [{ logRecords: [log("t1", "s1", "cart is empty", "INFO"), log("t2", "s3", "order of München failed", "ERROR")] }] }] })
}

const ids = (items: ReadonlyArray<{ traceId?: string; span?: { spanId: string }; body?: string }>) => items.map((item) => item.span?.spanId ?? item.body ?? item.traceId)

test("every query command answers from the file, with a server and without one", async () => {
	const database = temporaryDatabase()
	const server = await startBotel(database)
	await seed(server.url)
	const settings = { BOTEL_OTEL_BASE_URL: server.url, BOTEL_OTEL_SERVICE_NAME: "shop" }
	const query = async (...args: ReadonlyArray<string>) => {
		const { code, stdout, stderr } = await runBotel(args, database, settings)
		expect({ args, code, stderr }).toEqual({ args, code: 0, stderr: "" })
		const answer = JSON.parse(stdout)
		expect(stdout).toBe(`${JSON.stringify(answer, null, 2)}\n`.replace(/("value": \d+)(?=,)/g, "$1.0"))
		return answer
	}
	const check = async () => {
		expect(await query("services")).toEqual(["shop"])
		expect(ids(await query("traces"))).toEqual(["t2", "t1"])
		expect((await query("traces", "shop", "1"))[0].spans).toHaveLength(2)
		expect(await query("traces", "other")).toEqual([])
		expect(ids(await query("traces", ""))).toEqual(["t2", "t1"])
		expect(await query("trace", "t2")).toMatchObject({ traceId: "t2", spanCount: 2, errorCount: 1 })
		expect(await query("trace", "none")).toBe(null)
		expect(ids(await query("trace-spans", "t2"))).toEqual(["s2", "s3"])
		expect(ids(await query("search-spans"))).toEqual(["s3", "s2", "s1"])
		expect(ids(await query("search-spans", "shop", "order"))).toEqual(["s2"])
		expect(ids(await query("search-spans", "shop", "parent=ORDER"))).toEqual(["s3"])
		expect(ids(await query("search-spans", "shop", "db", "parent=order", "attrContains.sql=into ORDERS"))).toEqual(["s3"])
		expect(ids(await query("search-spans", "shop", "attr.tenant=acme"))).toEqual(["s1"])
		expect(ids(await query("search-spans", "shop", "status=error"))).toEqual(["s3"])
		expect(ids(await query("search-traces", "shop", "db"))).toEqual(["t2"])
		expect(ids(await query("search-traces", "", "attr.tenant=acme"))).toEqual(["t1"])
		expect(ids(await query("search-traces", "shop", "status=error"))).toEqual(["t2"])
		expect(ids(await query("search-traces", "shop", "POST", "status=ok"))).toEqual([])
		// The service is that of the settings.
		expect(ids(await query("search-traces", "status=error"))).toEqual(["t2"])
		expect(ids(await query("search-spans", "attr.tenant=acme"))).toEqual(["s1"])
		expect(ids(await query("search-logs", "attr.tenant=acme"))).toHaveLength(2)
		expect(await query("trace-stats", "service", "error_rate")).toEqual([{ group: "shop", value: 0.5, count: 2 }])
		expect(await query("trace-stats", "operation", "count", "status=error")).toEqual([{ group: "POST /order", value: 1, count: 1 }])
		expect(await query("trace-stats", "operation", "count", "shop", "attr.tenant=acme")).toEqual([{ group: "GET /cart", value: 1, count: 1 }])
		expect(ids(await query("logs"))).toEqual(["order of München failed", "cart is empty"])
		expect(ids(await query("search-logs", "shop", "CART", "attr.tenant=acme"))).toEqual(["cart is empty"])
		expect(ids(await query("search-logs", "shop", "München"))).toEqual(["order of München failed"])
		expect(await query("log-stats", "severity", "shop")).toEqual([{ group: "ERROR", value: 1, count: 1 }, { group: "INFO", value: 1, count: 1 }])
		expect(ids(await query("trace-logs", "t1"))).toEqual(["cart is empty"])
		expect(ids(await query("span-logs", "s3"))).toEqual(["order of München failed"])
		expect(await query("facets", "logs", "severity")).toEqual([{ value: "ERROR", count: 1 }, { value: "INFO", count: 1 }])
		expect(await query("endpoints")).toMatchObject({ queryUrl: server.url, exporterUrl: `${server.url}/v1/traces`, databasePath: database })
	}
	await check()
	expect((await query("span", "s3")).data).toMatchObject({ parentOperationName: "POST /order" })
	expect(await query("span", "none")).toEqual({ error: "Span not found" })
	// Without the setting, it finds the server that runs with this database.
	expect(JSON.parse((await runBotel(["endpoints"], database)).stdout)).toMatchObject({ baseUrl: server.url, metricsExporterUrl: `${server.url}/v1/metrics` })
	await server.stop()
	const content = readFileSync(database)
	await check()
	expect(readFileSync(database).equals(content)).toBe(true)
	expect(await runBotel(["span", "s3"], database, settings)).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("Run botel start") })
	expect((await runBotel(["instructions"], database, settings)).stdout).toContain(`GET ${server.url}/api/spans/search`)
}, 30_000)

test("a command refuses a database that it cannot read, says why and leaves it alone", async () => {
	const missing = temporaryDatabase()
	expect(await runBotel(["services"], missing)).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("there is no database at") })
	expect(existsSync(dirname(missing))).toBe(false)

	const current = temporaryDatabase()
	await (await startBotel(current)).stop()
	const fixture = (script: string, from?: string) => {
		const path = temporaryDatabase()
		mkdirSync(dirname(path))
		if (from !== undefined) writeFileSync(path, readFileSync(from))
		const database = new DatabaseSync(path)
		database.exec(script)
		database.close()
		return path
	}
	for (const [path, reason] of [
		[fixture(""), "is empty. Run botel start"],
		[fixture("CREATE TABLE notes (text)"), "it is not a Botel database"],
		[fixture("PRAGMA user_version = 6", current), "has the older schema version 6. Run botel restart"],
		[fixture("PRAGMA user_version = 13", current), "it has schema version 13, but this Botel needs 12"],
	] as const) {
		const content = readFileSync(path)
		expect(await runBotel(["traces"], path)).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining(reason) })
		expect(readFileSync(path).equals(content)).toBe(true)
	}
}, 20_000)

test("wrong arguments end with status 1 and nothing on stdout", async () => {
	const database = temporaryDatabase()
	await (await startBotel(database)).stop()
	for (const args of [["trace"], ["trace", ""], ["trace-spans", ""], ["trace-logs", ""], ["span", ""], ["span-logs", ""], ["log-stats", ""], ["trace-stats", "", "count"], ["metric-series", ""], ["facets", "traces", ""], ["trace-stats", "service"], ["trace-stats", "service", "median"], ["facets", "spans", "service"], ["traces", "shop", "many"], ["unknown"], ["search-logs", "shop", "東".repeat(201)]]) {
		const { code, stdout, stderr } = await runBotel(args, database)
		expect({ args, code, stdout }).toEqual({ args, code: 1, stdout: "" })
		expect(stderr).not.toBe("")
	}
	for (const [args, known] of [
		[["search-traces", "shop", "state=error"], "status=<value>, attr.<key>=<value>"],
		[["search-traces", "state=error"], "status=<value>, attr.<key>=<value>"],
		[["search-spans", "state=error"], "parent=<value>, status=<value>"],
		[["search-logs", "x=1"], "attr.<key>=<value>"],
		[["traces", "status=error"], "takes only a service"],
		[["logs", "attr.a=1"], "takes only a service"],
		[["metrics", "x=1"], "takes only a service"],
		[["search-traces", "shop", "status=bad"], "status must be ok or error"],
		[["search-spans", "shop", "cart", "service=shop"], "parent=<value>, status=<value>"],
		[["search-logs", "shop", "user_id=5"], "write a space instead of ="],
		[["log-stats", "severity", "status=error"], "attr.<key>=<value>"],
		[["metric-series", "requests", "by=route"], "groupBy=<value>, step=<value>, lookback=<value>, limit=<value>"],
	] as const) expect(await runBotel(args, database)).toEqual({ code: 1, stdout: "", stderr: expect.stringContaining(known) })
	// This is a text.
	expect(await runBotel(["search-spans", "shop", "GET /cart?a=b"], database)).toEqual({ code: 0, stdout: "[]\n", stderr: "" })
	const help = await runBotel(["help"], database)
	expect(help).toEqual(await runBotel(["--help"], database))
	expect(help).toMatchObject({ code: 0, stdout: expect.stringContaining("search-spans") })
})

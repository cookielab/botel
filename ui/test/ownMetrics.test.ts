import { once } from "node:events"
import { createServer } from "node:http"
import { type AddressInfo, connect } from "node:net"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as sleep } from "node:timers/promises"
import { expect, onTestFinished, test } from "vitest"
import { freePort, startBotel, temporaryDatabase } from "./botel.ts"

const ON = { BOTEL_OTEL_ENABLED: "1" }
const now = () => `${Date.now()}000000`

const query = (database: string, sql: string) => {
	const probe = new DatabaseSync(database, { readOnly: true })
	try {
		return probe.prepare(sql).all() as ReadonlyArray<any>
	} finally {
		probe.close()
	}
}

/** The last value or count of each series of a metric that isn't 0, by the values of its attributes. */
const latest = (database: string, name: string) => {
	const rows = query(database, `SELECT s.attributes_json AS attributes, coalesce(p.value, p.count) AS value, max(p.time_ms)
		FROM metrics m JOIN metric_series s ON s.metric_id = m.id JOIN metric_points p ON p.series_id = s.id WHERE m.name = '${name}' GROUP BY s.id`)
	return Object.fromEntries(rows.filter(({ value }) => value > 0).map(({ attributes, value }) => [Object.values(JSON.parse(attributes)).join(" "), value]))
}

const exports = (database: string) => query(database, "SELECT DISTINCT time_ms FROM metric_points").length

const send = (url: string, signal: string, body: unknown, headers: Record<string, string> = {}) =>
	fetch(`${url}/v1/${signal}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }).then(({ status }) => status)

const span = (spanId: string) => ({ traceId: "ab".repeat(16), spanId, name: "op", startTimeUnixNano: now(), endTimeUnixNano: now() })
const spans = (...list: ReadonlyArray<unknown>) => ({ resourceSpans: [{ scopeSpans: [{ spans: list }] }] })
const logs = (count: number, scope = "") => ({ resourceLogs: [{ scopeLogs: [{ scope: { name: scope }, logRecords: Array.from({ length: count }, () => ({ timeUnixNano: now() })) }] }] })

test("Botel counts what clients send: stored, dropped and refused, and every request with its route and status", async () => {
	const database = temporaryDatabase()
	const { url } = await startBotel(database, ON)
	expect(await send(url, "traces", spans(span("1".repeat(16)), span("2".repeat(16)), span("")))).toBe(200)
	expect(await send(url, "logs", logs(4))).toBe(200)
	const gauge = { name: "g", gauge: { dataPoints: [{ timeUnixNano: now(), asInt: "1" }, { asInt: "2" }] } }
	const exponential = { name: "e", exponentialHistogram: { aggregationTemporality: 2, dataPoints: [{ timeUnixNano: now() }, { timeUnixNano: now() }] } }
	expect(await send(url, "metrics", { resourceMetrics: [{ scopeMetrics: [{ metrics: [gauge, exponential] }] }] })).toBe(200)
	// Too much to store, a failing database, and a body that cannot be read.
	expect(await send(url, "logs", logs(100, "x".repeat(4_000_000)))).toBe(413)
	const other = new DatabaseSync(database, { timeout: 5000 })
	other.exec("ALTER TABLE spans RENAME TO gone")
	expect(await send(url, "traces", spans(span("3".repeat(16)), span("")))).toBe(500)
	other.exec("ALTER TABLE gone RENAME TO spans")
	other.close()
	expect(await send(url, "logs", "{")).toBe(400)
	// No room for another large body.
	const sockets = await Promise.all([1, 2, 3, 4].map(() => new Promise<ReturnType<typeof connect>>((sent) => {
		const socket = connect(Number(new URL(url).port), "127.0.0.1", () => socket.write(`POST /v1/traces HTTP/1.1\r\nHost: x\r\nContent-Length: ${32 * 1024 * 1024}\r\n\r\n{`, () => sent(socket)))
		onTestFinished(() => void socket.destroy())
	})))
	await expect.poll(() => send(url, "traces", `${" ".repeat(2_000_000)}{}`)).toBe(503)
	for (const socket of sockets) socket.destroy()
	expect((await fetch(`${url}/api/traces/${"cd".repeat(16)}`)).status).toBe(404)
	// None of these counts.
	expect(await send(url, "logs", logs(5), { "x-botel-self": "1" })).toBe(200)
	await fetch(`${url}/api/services`, { headers: { "x-botel-refresh": "1" } })
	await fetch(`${url}/api/health`)

	await expect.poll(() => latest(database, "http.server.request.duration"), { timeout: 20_000 }).toMatchObject({ "GET 404 /api/traces/{trace_id} http": 1 })
	expect(latest(database, "botel.ingest.items")).toEqual({
		"stored traces": 2, "dropped traces": 1, "refused traces": 2,
		"stored logs": 4, "refused logs": 100,
		"stored metrics": 1, "dropped metrics": 3,
	})
	const requests = latest(database, "http.server.request.duration")
	// The large upload was accepted until the others had taken the room.
	expect(requests).toEqual({
		"POST 200 /v1/traces http": expect.any(Number), "POST 200 /v1/logs http": 1, "POST 200 /v1/metrics http": 1,
		"POST 413 /v1/logs http": 1, "POST 400 /v1/logs http": 1, "500 POST 500 /v1/traces http": 1, "503 POST 503 /v1/traces http": 1,
		"GET 404 /api/traces/{trace_id} http": 1,
	})
	const waits = latest(database, "botel.worker.wait_time")
	expect(waits.queries).toBe(1)
	// The one without room has no worker.
	expect(waits.small_telemetry + (waits.large_telemetry ?? 0)).toBe(requests["POST 200 /v1/traces http"] + 5)
	expect(latest(database, "botel.database.size")[""]).toBeGreaterThan(50_000)
	expect(latest(database, "process.memory.usage")[""]).toBeGreaterThan(5_000_000)
}, 40_000)

/** A server that counts the exports of metrics that it gets and refuses. */
const startRefusing = async (status: number, body: Uint8Array) => {
	const got = { exports: 0 }
	const server = createServer((request, response) => {
		if (request.url === "/v1/metrics") got.exports++
		request.resume().on("end", () => response.writeHead(status).end(body))
	}).listen(0, "127.0.0.1")
	await once(server, "listening")
	onTestFinished(() => void server.close())
	return { got, settings: { ...ON, BOTEL_OTEL_EXPORTER_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } }
}

test("an idle Botel sends no metrics again within 13 s: to itself with a page that refreshes, two to each other, and to servers that refuse them", async () => {
	const databases = [temporaryDatabase(), temporaryDatabase(), temporaryDatabase()] as const
	const [port, otherPort] = [await freePort(), await freePort()]
	const settings = (own: number, other: number) => ({ ...ON, BOTEL_OTEL_PORT: `${own}`, BOTEL_OTEL_EXPORTER_ENDPOINT: `http://127.0.0.1:${other}` })
	const [{ url }] = await Promise.all([startBotel(databases[0], ON), startBotel(databases[1], settings(port, otherPort)), startBotel(databases[2], settings(otherPort, port))])
	// The second one is the partial success of a server that rejects one point.
	const refusing = [await startRefusing(400, new Uint8Array()), await startRefusing(200, Uint8Array.of(0x0a, 2, 0x08, 1))]
	await Promise.all(refusing.map((target) => startBotel(temporaryDatabase(), target.settings)))
	const count = () => [...databases.map(exports), ...refusing.map(({ got }) => got.exports)]
	// If the first export of a pair came before the other one listened, the next one comes after a minute.
	await expect.poll(() => Math.min(...count()), { timeout: 75_000 }).toBeGreaterThan(0)
	const before = count()
	// Anything that counted would be sent within 10 s and a second.
	for (let i = 0; i < 13; i++) {
		await fetch(`${url}/api/metrics`, { headers: { "x-botel-refresh": "1" } })
		await sleep(1000)
	}
	expect(count()).toEqual(before)
	// Each start has an ID of its own.
	expect(new Set(databases.map((database) => JSON.parse(query(database, "SELECT resource_json FROM metrics")[0].resource_json)["service.instance.id"])).size).toBe(3)
}, 100_000)

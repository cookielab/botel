import { execFileSync, spawn, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { once } from "node:events"
import { type AddressInfo, createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Effect } from "effect"
import { afterAll, beforeAll, expect, onTestFinished, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"

const run = Effect.runPromise
const guide = readFileSync(resolve(import.meta.dirname, "../../docs/blood-apps.md"), "utf8")
const directory = mkdtempSync(join(tmpdir(), "botel-blood-app-"))
const app = join(directory, "app")
mkdirSync(app)
afterAll(() => rmSync(directory, { recursive: true, force: true }))

beforeAll(() => {
	const files = new Map([...guide.matchAll(/^`(\w+\.blood)`[^\n]*\n\n```blood\n(.*?)^```$/gms)].map(([, name, text]) => [name!, text!]))
	expect([...files.keys()]).toEqual(["package.blood", "telemetry.blood", "main.blood"])
	for (const [name, text] of files) writeFileSync(join(app, name), text)
	// Blood would leave the store of this directory in its cache.
	const env = { ...process.env, BLOOD_DB: join(directory, "store") }
	const blood = (...args: Array<string>) => execFileSync("blood", args, { cwd: app, env, stdio: ["ignore", "pipe", "pipe"] })
	blood("pkg", "lock", "--offline")
	blood("build", "-o", "./shop")
	// The same app with as many more orders as its argument says.
	const order = "take_order(telemetry, 2, 500)\n"
	const main = files.get("main.blood")!
	expect(main).toContain(order)
	writeFileSync(join(app, "main.blood"), main.replace(order, "for i in 0..(std.num.parse_u64(std.os.args()[0]) ?? 0) { take_order(telemetry, i.to_i64(), 20) }\n"))
	blood("build", "-o", "./busy")
}, 120_000)

test("the app in the guide for Blood apps builds, and its spans and logs arrive", async () => {
	const { url, api } = await startBotel(temporaryDatabase())
	const { status, stdout, stderr } = spawnSync(join(app, "shop"), { env: { OTEL_EXPORTER_OTLP_ENDPOINT: url }, encoding: "utf8" })
	expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: "", stderr: "" })

	const { data: traces } = await run(api.searchTraces({ query: { service: "shop" } }))
	expect(traces.map((trace) => [trace.rootOperationName, trace.spanCount, trace.errorCount]).sort()).toEqual([["take order", 2, 0], ["take order", 2, 1]])
	const failed = traces.find((trace) => trace.errorCount === 1)!
	const { data: logs } = await run(api.traceLogs({ params: { traceId: failed.traceId }, query: {} }))
	expect(logs.map((log) => log.body).sort()).toEqual(["card declined", "order received"])
})

/** The number in the only thing that the app says. */
const lostIn = (stderr: string) => Number(stderr.match(/^telemetry: lost (\d+) spans and logs so far, .*\n$/)?.[1])

test("the app says how many spans and logs found a queue full", async () => {
	const database = temporaryDatabase()
	const { url } = await startBotel(database)
	const { status, stderr } = spawnSync(join(app, "busy"), ["10000"], { env: { OTEL_EXPORTER_OTLP_ENDPOINT: url }, encoding: "utf8" })
	const db = new DatabaseSync(database, { readOnly: true })
	const { stored } = db.prepare("SELECT (SELECT count(*) FROM spans) + (SELECT count(*) FROM logs) AS stored").get() as { stored: number }
	db.close()
	expect([status, stored + lostIn(stderr)]).toEqual([0, 3 * 10_001])
})

test("the app ends within 17 s if nobody answers, and says that everything is lost", async () => {
	const server = createServer((socket) => void socket.on("error", () => {}).resume()).listen(0, "127.0.0.1")
	onTestFinished(() => void server.close())
	await once(server, "listening")
	const child = spawn(join(app, "busy"), ["1000"], { env: { OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }, stdio: ["ignore", "ignore", "pipe"] })
	onTestFinished(() => void child.kill("SIGKILL"))
	let stderr = ""
	child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text))
	const [code] = await once(child, "close")
	expect([code, lostIn(stderr)]).toEqual([0, 3 * 1_001])
}, 17_000)

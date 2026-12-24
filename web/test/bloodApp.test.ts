import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Effect } from "effect"
import { expect, onTestFinished, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"

const run = Effect.runPromise
const guide = readFileSync(resolve(import.meta.dirname, "../../docs/blood-apps.md"), "utf8")

test("the app in the guide for Blood apps builds, and its spans and logs arrive", async () => {
	const app = mkdtempSync(join(tmpdir(), "botel-blood-app-"))
	onTestFinished(() => rmSync(app, { recursive: true, force: true }))
	const files = [...guide.matchAll(/^`(\w+\.blood)`[^\n]*\n\n```blood\n(.*?)^```$/gms)].map(([, name, text]) => ({ name: name!, text: text! }))
	expect(files.map((file) => file.name)).toEqual(["package.blood", "telemetry.blood", "main.blood"])
	for (const { name, text } of files) writeFileSync(join(app, name), text)
	const blood = (...args: Array<string>) => execFileSync("blood", args, { cwd: app, stdio: ["ignore", "pipe", "pipe"] })
	blood("pkg", "lock", "--offline")
	blood("build", "-o", "./shop")

	const { url, api } = await startBotel(temporaryDatabase())
	const { status, stdout, stderr } = spawnSync(join(app, "shop"), { env: { OTEL_EXPORTER_OTLP_ENDPOINT: url }, encoding: "utf8" })
	expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: "", stderr: "" })

	const { data: traces } = await run(api.searchTraces({ query: { service: "shop" } }))
	expect(traces.map((trace) => [trace.rootOperationName, trace.spanCount, trace.errorCount]).sort()).toEqual([["take order", 2, 0], ["take order", 2, 1]])
	const failed = traces.find((trace) => trace.errorCount === 1)!
	const { data: logs } = await run(api.traceLogs({ params: { traceId: failed.traceId }, query: {} }))
	expect(logs.map((log) => log.body).sort()).toEqual(["card declined", "order received"])
}, 120_000)

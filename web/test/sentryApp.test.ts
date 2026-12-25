import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Effect } from "effect"
import { createServer } from "vite"
import { expect, onTestFinished, test } from "vitest"
import { freePort, startBotel, temporaryDatabase } from "./botel.ts"
import { openPage } from "./browser.ts"
import { errorsOf } from "./sentry.ts"

const guide = readFileSync(resolve(import.meta.dirname, "../../docs/sentry-apps.md"), "utf8")

test("the app in the guide for Sentry SDKs reports both errors, and the click and the service are one trace", async () => {
	const botel = await startBotel(temporaryDatabase())
	const port = await freePort()
	const app = mkdtempSync(join(tmpdir(), "botel-sentry-app-"))
	onTestFinished(() => rmSync(app, { recursive: true, force: true }))
	const files = [...guide.matchAll(/^`([\w.]+)`[^\n]*\n\n```\w+\n(.*?)^```$/gms)].map(([, name, text]) => [name!, text!] as const)
	expect(files.map(([name]) => name)).toEqual(["index.html", "page.js", "instrument.mjs", "service.mjs"])
	// Only the ports differ from the guide.
	for (const [name, text] of files) writeFileSync(join(app, name), text.replaceAll("127.0.0.1:27686", new URL(botel.url).host).replaceAll("4000", `${port}`))
	symlinkSync(resolve(import.meta.dirname, "../node_modules"), join(app, "node_modules"))
	const service = spawn(process.execPath, ["--import", "./instrument.mjs", "service.mjs"], { cwd: app, stdio: ["ignore", "inherit", "inherit"] })
	onTestFinished(async () => {
		service.kill()
		await once(service, "close")
	})
	await expect.poll(() => fetch(`http://localhost:${port}`, { method: "OPTIONS" }).then(({ status }) => status, () => 0), { timeout: 20_000 }).toBe(204)
	const site = await createServer({ root: app, configFile: false, logLevel: "error", cacheDir: join(app, ".vite"), server: { host: "127.0.0.1", port: 0, fs: { strict: false } } })
	onTestFinished(() => site.close())
	await site.listen()

	const { page } = await openPage()
	await page.goto(site.resolvedUrls!.local[0]!)
	const services = async () => (await Effect.runPromise(botel.api.services())).data
	// Until the page has loaded, the SDK puts all spans right below that.
	await expect.poll(services, { timeout: 20_000 }).toEqual(["shop_page"])
	await page.getByRole("button", { name: "Buy for 20", exact: true }).click()
	await page.getByRole("button", { name: "Buy for 500" }).click()
	await expect.poll(async () => (await errorsOf(botel)).map(({ value, serviceName }) => [serviceName, value]).sort(), { timeout: 20_000 }).toEqual([
		["shop_page", "no receipt for the order of 500"],
		["shop_service", "card declined for 500"],
	])
	const declined = (await errorsOf(botel)).find(({ serviceName }) => serviceName === "shop_service")!
	const spans = async () => (await Effect.runPromise(botel.api.traceSpans({ params: { traceId: declined.traceId! } }))).data.map(({ span }) => span)
	await expect.poll(async () => (await spans()).filter(({ operationName }) => operationName === "buy" || operationName === "charge card").length, { timeout: 20_000 }).toBe(4)
	const all = await spans()
	/** The names from a span up to the click. */
	const path = (spanId: string | null): Array<string> => all.filter((span) => span.spanId === spanId).flatMap((span) => [`${span.serviceName} ${span.operationName}`, ...path(span.parentSpanId)])
	expect(path(declined.spanId)).toEqual(["shop_service charge card", expect.stringMatching(/^shop_service POST/), expect.stringMatching(/^shop_page POST .*\/orders$/), "shop_page buy"])
	const { data: brief } = await Effect.runPromise(botel.api.errorBrief({ params: { eventId: declined.eventId } }))
	expect(JSON.stringify(brief)).toMatch(/charge \([^"]*service\.mjs:\d+\)/)
}, 60_000)

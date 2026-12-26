import { spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { resolve } from "node:path"
import { Effect } from "effect"
import { type Page } from "playwright"
import { build } from "vite"
import { onTestFinished } from "vitest"
import type { startBotel } from "./botel.ts"

export type Botel = Awaited<ReturnType<typeof startBotel>>

export const dsn = (url: string, service = "shop") => `${url.replace("//", `//${service}@`)}/1`

export const groupsOf = ({ api }: Botel, service?: string) =>
	Effect.runPromise(api.errors({ query: service === undefined ? {} : { service } })).then(({ data }) => data)

export const errorsOf = ({ api }: Botel) => Effect.runPromise(api.errorEvents({ query: {} })).then(({ data }) => data)

export const errorOf = ({ api }: Botel, eventId: string) => Effect.runPromise(api.errorEvent({ params: { eventId } })).then(({ data }) => data)

/** An envelope with items as they are: a header, and a payload that is a text or becomes JSON. */
export const envelope = (header: Record<string, unknown>, ...items: ReadonlyArray<readonly [Record<string, unknown>, unknown]>) =>
	[header, ...items.flat()].map((part) => typeof part === "string" ? part : JSON.stringify(part)).join("\n")

export const newId = () => crypto.randomUUID().replaceAll("-", "")

export const sendEnvelope = async (url: string, body: BodyInit, headers: Record<string, string> = {}, key = "shop") => {
	const response = await fetch(`${url}/api/1/envelope/?sentry_key=${key}`, { method: "POST", headers, body })
	return [response.status, await response.json()] as const
}

/** Bundles `code`, which can import `sentry`, as a site does. */
export const bundle = async (code: string, sdk: "@sentry/browser" | "@sentry/browser-10", minify: boolean) => {
	const result = await build({
		configFile: false,
		root: resolve(import.meta.dirname, ".."),
		logLevel: "error",
		resolve: { alias: { sentry: sdk } },
		plugins: [{ name: "page", resolveId: (id) => id === "/page.js" ? id : null, load: (id) => id === "/page.js" ? code : null }],
		build: { write: false, minify, rollupOptions: { input: "/page.js" } },
	})
	if (!("output" in result)) throw new Error("no output")
	return result.output[0].code
}

/** Runs a program with a server that says its address in a line, and returns that. */
export const startService = async (program: string) => {
	const child = spawn(process.execPath, ["--input-type=module", "-e", program], { cwd: import.meta.dirname, stdio: ["ignore", "pipe", "inherit"] })
	onTestFinished(() => void child.kill("SIGKILL"))
	const [line] = await once(child.stdout.setEncoding("utf8"), "data")
	return (line as string).trim()
}

/** Serves a page with `script` on a port of its own, which is another origin. */
export const startSite = async (script = "") => {
	const server = createServer((request, response) =>
		request.url?.startsWith("/app.js")
			? response.writeHead(200, { "content-type": "text/javascript" }).end(script)
			: response.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><link rel="icon" href="data:,"><body>${script === "" ? "" : '<script type="module" src="/app.js"></script>'}`))
	await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening))
	onTestFinished(() => void server.close())
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

/** What the page gets from a request: the status, `opaque` for an answer that it can't read, or `failed`. */
export const askFrom = (page: Page, url: string, init: { method?: string; mode?: RequestMode; headers?: Record<string, string>; body?: string } = {}) =>
	page.evaluate(([url, init]) => fetch(url, init).then((answer) => answer.type === "opaque" ? "opaque" : answer.status, () => "failed"), [url, init] as const)

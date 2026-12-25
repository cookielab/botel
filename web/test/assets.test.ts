import { readFileSync } from "node:fs"
import { request } from "node:http"
import { dirname, join } from "node:path"
import { expect, test } from "vitest"
import { binary, startBotel, temporaryDatabase } from "./botel.ts"

/** Asks for exactly this path. `fetch` would resolve the dots in it. */
const get = (url: string, path: string) =>
	new Promise<{ status: number; type: string; cache: string; policy: unknown; body: string }>((answered, failed) => {
		const { hostname, port } = new URL(url)
		request({ hostname, port, path }, (response) => {
			let body = ""
			response.setEncoding("utf8").on("data", (text: string) => (body += text)).on("end", () =>
				answered({ status: response.statusCode!, type: response.headers["content-type"] ?? "", cache: response.headers["cache-control"] ?? "", policy: response.headers["content-security-policy"], body }))
		}).on("error", failed).end()
	})

test("the pages of the app are served without caching, and their assets with", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const index = await get(url, "/")
	expect(index).toMatchObject({ status: 200, type: "text/html; charset=utf-8", cache: "no-cache" })
	for (const path of ["/traces?service=a", "/trace/0123?span=1", "/errors?range=7d", "/errors/0123?event=1", "/logs?severity=WARN", "/metrics?name=requests", "/ai", "/ai/0123", "/docs"]) expect(await get(url, path)).toEqual(index)

	const assets = [...index.body.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]!)
	const types = new Set<string>()
	for (const asset of assets) {
		const { status, type, cache } = await get(url, asset)
		expect([status, cache]).toEqual([200, "public, max-age=31536000, immutable"])
		types.add(type)
	}
	expect(types).toEqual(new Set(["text/javascript; charset=utf-8", "text/css; charset=utf-8", "image/svg+xml"]))
})

test("no other path gets the app or a file outside the assets", async () => {
	const { url } = await startBotel(temporaryDatabase())
	for (const path of ["/api/nope", "/v1/nope", "/nope", "/assets/", "/assets/nope.js", "/assets/../index.html", "/assets/..%2findex.html", "/assets/%2e%2e%2f%2e%2e%2fbotel", "/assets//etc/passwd"]) {
		const { status, type } = await get(url, path)
		expect([path, status === 404 || status === 400, type.startsWith("text/html")]).toEqual([path, true, false])
	}
	expect((await get(url, "/openapi.json")).type).toBe("application/json")
})

test("only a Botel that records itself in its own database makes its pages report to it, before anything else runs", async () => {
	const index = readFileSync(join(dirname(binary), "web/index.html"), "utf8")
	const other = { BOTEL_OTEL_ENABLED: "1", BOTEL_OTEL_EXPORTER_ENDPOINT: "http://127.0.0.1:9" }
	const [off, elsewhere, on] = await Promise.all([{}, other, { BOTEL_OTEL_ENABLED: "1" }].map(async (settings) => {
		const { url } = await startBotel(temporaryDatabase(), settings)
		return get(url, "/errors")
	}))
	expect([off!.body, elsewhere!.body]).toEqual([index, index])
	const [report, app] = on!.body.match(/<script.*<\/script>/g)!
	expect(report).toMatch(/^<script type="module" src="\/assets\/report-[\w-]+\.js\?version=[\d.]+"><\/script>$/)
	expect(on!.body.replace(`${report}\n\t\t`, "")).toBe(index)
	expect(index).toContain(app)
	expect(on!.policy).toBe(off!.policy)
})

import { request } from "node:http"
import { expect, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"

/** Asks for exactly this path. `fetch` would resolve the dots in it. */
const get = (url: string, path: string) =>
	new Promise<{ status: number; type: string; cache: string; body: string }>((answered, failed) => {
		const { hostname, port } = new URL(url)
		request({ hostname, port, path }, (response) => {
			let body = ""
			response.setEncoding("utf8").on("data", (text: string) => (body += text)).on("end", () =>
				answered({ status: response.statusCode!, type: response.headers["content-type"] ?? "", cache: response.headers["cache-control"] ?? "", body }))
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

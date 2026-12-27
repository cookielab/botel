import { readFileSync } from "node:fs"
import { type IncomingMessage, request } from "node:http"
import { dirname, join } from "node:path"
import { buffer } from "node:stream/consumers"
import { gunzipSync } from "node:zlib"
import { expect, test } from "vitest"
import { binary, startBotel, temporaryDatabase } from "./botel.ts"

/** Asks for exactly this path. `fetch` would resolve the dots in it. */
const raw = (url: string, path: string, headers: Record<string, string> = {}) =>
	new Promise<IncomingMessage>((answered, failed) => {
		const { hostname, port } = new URL(url)
		request({ hostname, port, path, headers }, answered).on("error", failed).end()
	})

const get = async (url: string, path: string) => {
	const response = await raw(url, path)
	const { statusCode: status, headers } = response
	return { status, type: headers["content-type"] ?? "", cache: headers["cache-control"], policy: headers["content-security-policy"], body: (await buffer(response)).toString() }
}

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

test("remote scripts and styles negotiate gzip at the same immutable URL", async () => {
	const { url } = await startBotel(temporaryDatabase(), { BOTEL_OTEL_ENABLED: "1" })
	const { body } = await get(url, "/")
	for (const path of body.match(/\/assets\/[^"?]+\.(?:js|css)/g)!) {
		const local = await raw(url, path, { "accept-encoding": "gzip" })
		const plain = await buffer(local)
		const remote = await raw(url, path, { host: "192.0.2.1", "accept-encoding": "gzip, deflate" })
		expect(remote.headers["content-encoding"]).toBe("gzip")
		expect(local.headers["content-encoding"]).toBeUndefined()
		expect(local.headers.vary).toBe("Accept-Encoding")
		expect(remote.headers).toMatchObject({ vary: "Accept-Encoding", "content-type": local.headers["content-type"], "cache-control": local.headers["cache-control"] })
		expect(gunzipSync(await buffer(remote)).equals(plain)).toBe(true)

		const identity = await raw(url, path, { host: "192.0.2.1", "accept-encoding": "gzip;q=0" })
		expect(identity.headers["content-encoding"]).toBeUndefined()
		expect((await buffer(identity)).equals(plain)).toBe(true)
		expect((await get(url, path + ".gz")).status).toBe(404)
	}
})

test("no other path gets the app or a file outside the assets", async () => {
	const { url } = await startBotel(temporaryDatabase())
	for (const path of ["/api/nope", "/v1/nope", "/nope", "/assets/", "/assets/nope.js", "/assets/../index.html", "/assets/..%2findex.html", "/assets/%2e%2e%2f%2e%2e%2fbotel", "/assets//etc/passwd"]) {
		const { status, type } = await get(url, path)
		expect([path, status === 404 || status === 400, type.startsWith("text/html")]).toEqual([path, true, false])
	}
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

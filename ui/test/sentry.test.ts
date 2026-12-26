import { spawn } from "node:child_process"
import { once } from "node:events"
import { connect } from "node:net"
import { DatabaseSync } from "node:sqlite"
import { brotliCompressSync, deflateSync, gzipSync, zstdCompressSync } from "node:zlib"
import { expect, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"
import { dsn, envelope, errorOf, errorsOf, groupsOf, newId, sendEnvelope } from "./sentry.ts"

const event = (fields: Record<string, unknown> = {}) => envelope({ event_id: newId() }, [{ type: "event" }, { message: "hello", ...fields }])

/** Runs a program with the SDK for Node to its end, and returns its exit status and what it says with `debug`. */
const runNode = async (url: string, options: string, code: string) => {
	const program = `import * as Sentry from "@sentry/node"\nSentry.init({ dsn: ${JSON.stringify(dsn(url))}, debug: true, ${options} })\n${code}`
	const child = spawn(process.execPath, ["--input-type=module", "-e", program], { cwd: import.meta.dirname, stdio: ["ignore", "pipe", "pipe"] })
	let output = ""
	for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text: string) => (output += text))
	const [status] = await once(child, "close")
	return { code: status as number, output }
}

test("@sentry/node reports handled and unhandled errors with everything that it sends", async () => {
	const botel = await startBotel(temporaryDatabase())
	const { code, output } = await runNode(botel.url, `release: "shop@1", sendDefaultPii: true`, `
Sentry.setUser({ id: "7", email: "jana@example.com", ip_address: "{{auto}}" })
Sentry.setTag("tenant", "acme")
Sentry.addBreadcrumb({ message: "opened the cart" })
const fail = (id) => { throw new TypeError("no user " + id, { cause: new Error("cause " + id) }) }
const load = (id) => { try { fail(id) } catch (error) { Sentry.captureException(error, { extra: { large: "x".repeat(40_000) } }) } }
// Groups are listed by the millisecond of their last error.
const pause = () => new Promise((done) => setTimeout(done, 5))
for (const id of [1, 2]) load(id)
await pause()
try { fail(3) } catch (error) { Sentry.captureException(error) }
await pause()
Sentry.captureMessage("only a message")
setTimeout(() => { throw new RangeError("nobody caught it") }, 100)`)
	expect(code).toBe(1)
	expect(output).not.toMatch(/responded with status|error running transport/)

	const groups = await groupsOf(botel)
	expect(groups.map(({ type, value, count, unhandledCount, level, serviceName }) => [type, value, count, unhandledCount, level, serviceName])).toEqual([
		["RangeError", "nobody caught it", 1, 1, "fatal", "shop"],
		[null, "only a message", 1, 0, "info", "shop"],
		// From two places, though the same function threw.
		["TypeError", "no user 3", 1, 0, "error", "shop"],
		["TypeError", "no user 2", 2, 0, "error", "shop"],
	])
	expect(groups[3]!.culprit).toMatch(/^fail \(.+:\d+\)$/)
	const found = await errorOf(botel, groups[3]!.lastEventId)
	expect(found).toMatchObject({ handled: true, release: "shop@1", environment: "production", traceId: expect.stringMatching(/^[\da-f]{32}$/), spanId: expect.stringMatching(/^[\da-f]{16}$/) })
	expect(found.event).toMatchObject({
		user: { id: "7", email: "jana@example.com", ip_address: "{{auto}}" },
		tags: { tenant: "acme" },
		breadcrumbs: [{ message: "opened the cart" }],
		extra: { large: "x".repeat(40_000) },
		contexts: { runtime: { name: "node" } },
		exception: { values: [{ type: "Error", value: "cause 2" }, { type: "TypeError", stacktrace: { frames: expect.any(Array) } }] },
	})
})

test("two services that are down are two errors, although no frame of the stack is of the application", async () => {
	const botel = await startBotel(temporaryDatabase())
	await runNode(botel.url, "", `
import { connect } from "node:net"
for (const port of [1, 2, 1]) await new Promise((done) => connect(port, "127.0.0.1").on("error", (error) => done(Sentry.captureException(error))))
await Sentry.flush()
await Promise.reject("wrong password")`)
	const groups = await groupsOf(botel)
	expect(groups.map(({ value }) => value).filter((value) => value!.startsWith("connect")).sort()).toEqual(["connect ECONNREFUSED 127.0.0.1:1", "connect ECONNREFUSED 127.0.0.1:2"])
	expect(groups.length).toBe(3)
})

test("a body may be compressed in every way that SDKs do, and its limit counts unpacked", async () => {
	const botel = await startBotel(temporaryDatabase())
	const compress = { gzip: gzipSync, deflate: deflateSync, zstd: zstdCompressSync, br: brotliCompressSync }
	for (const [encoding, pack] of Object.entries(compress)) {
		const headers = { "content-encoding": encoding }
		expect(await sendEnvelope(botel.url, pack(event({ message: encoding })), headers)).toEqual([200, { id: expect.any(String) }])
		expect(await sendEnvelope(botel.url, pack(event({ extra: "x".repeat(5_000_000) })), headers)).toEqual([200, { id: expect.any(String) }])
		expect(await sendEnvelope(botel.url, pack(" ".repeat(40_000_000)), headers)).toEqual([413, { error: `the ${encoding} body unpacks to over 32 MB` }])
		expect(await sendEnvelope(botel.url, pack(event()).subarray(0, -6), headers)).toEqual([400, { error: expect.stringContaining(`invalid ${encoding} body`) }])
	}
	expect(await sendEnvelope(botel.url, event(), { "content-encoding": "lzma" })).toEqual([415, { error: "the body is compressed with lzma, and only gzip, deflate, zstd, br is supported" }])
	expect((await errorsOf(botel)).length).toBe(8)
}, 30_000)

test("the key comes from the query, the header or the DSN in the envelope, and is the service unless a tag says so", async () => {
	const botel = await startBotel(temporaryDatabase())
	const post = (query: string, headers: Record<string, string>, body: string) => fetch(`${botel.url}/api/42/envelope/${query}`, { method: "POST", headers, body }).then(({ status }) => status)
	const inside = envelope({ event_id: newId(), dsn: "http://third@localhost/1" }, [{ type: "event" }, {}])
	expect(await post("?sentry_version=7&sentry_key=first", { "x-sentry-auth": "Sentry sentry_key=second" }, inside)).toBe(200)
	expect(await post("", { "x-sentry-auth": "Sentry sentry_version=7, sentry_client=a/1, sentry_key=second" }, event())).toBe(200)
	expect(await post("", {}, envelope({ event_id: newId(), dsn: "http://third@localhost/1" }, [{ type: "event" }, {}]))).toBe(200)
	expect(await post("?sentry_key=first", {}, event({ tags: { "service.name": "web-shop" } }))).toBe(200)
	expect(await post("?sentry_key=a%00%0Ab%1Bc", {}, event())).toBe(200)
	expect([await post("", {}, event()), await post("?sentry_key=", {}, event()), await post("?sentry_key=%0A", {}, event())]).toEqual([403, 403, 403])
	expect((await errorsOf(botel)).map(({ serviceName }) => serviceName).sort()).toEqual(["abc", "first", "second", "third", "web-shop"])
})

test("what can't be stored doesn't matter to the rest, an error that can't be stored is refused by itself, and Botel says so without its content", async () => {
	const database = temporaryDatabase()
	const botel = await startBotel(database, { BOTEL_OTEL_ENABLED: "1" })
	const id = newId()
	const span = { trace_id: newId(), span_id: "1".repeat(16), start_timestamp: Date.now() / 1000 }
	const items = [["session", {}], ["transaction", {}], ["span", {}], ["span", { items: [span] }], ["log", {}], ["trace_metric", {}], ["brand_new", "no JSON"]].map(([type, payload]) => [{ type: type as string }, payload] as const)
	expect(await sendEnvelope(botel.url, envelope({ event_id: id }, ...items, [{ type: "event" }, { message: "stored" }], [{ type: "event" }, { message: "a second one" }]))).toEqual([200, { id }])
	// Sent again, also with other content.
	expect(await sendEnvelope(botel.url, envelope({ event_id: id }, [{ type: "event" }, { message: "again" }]))).toEqual([200, { id }])
	const deep = `{"secret":${"[".repeat(50_000)}${"]".repeat(50_000)}}`
	for (const payload of ["{\"secret\":", "[]", "7", deep, "{\"secret\":\"cut"]) expect(await sendEnvelope(botel.url, envelope({ event_id: newId() }, [{ type: "event" }, payload]))).toEqual([200, { id: expect.any(String) }])
	expect(await sendEnvelope(botel.url, Buffer.concat([Buffer.from(`{"event_id":"${newId()}"}\n{"type":"event"}\n{"secret":"`), Buffer.from("😀").subarray(0, 2), Buffer.from("\"}")]))).toEqual([200, { id: expect.any(String) }])
	expect(await sendEnvelope(botel.url, envelope({}, [{ type: "event" }, { secret: 1 }]))).toEqual([200, {}])
	const [only, ...others] = await errorsOf(botel)
	expect([only?.value, others]).toEqual(["stored", []])
	expect(botel.output.stderr.match(/refused an error/g)?.length).toBe(8)
	expect(botel.output.stderr).not.toContain("secret")

	// Its own metrics count them. No span, log or attribute has anything of them.
	const probe = new DatabaseSync(database, { readOnly: true })
	const counted = () => probe.prepare(`SELECT s.attributes_json AS attributes, max(p.value) AS value FROM metrics m JOIN metric_series s ON s.metric_id = m.id JOIN metric_points p ON p.series_id = s.id
		WHERE m.name = 'botel.ingest.items' GROUP BY s.id`).all().filter(({ value }) => (value as number) > 0).map(({ attributes, value }) => `${Object.values(JSON.parse(attributes as string)).join(" ")} ${value}`).sort()
	await expect.poll(counted, { timeout: 20_000 }).toContain("refused errors 8")
	expect(counted()).toEqual(expect.arrayContaining(["dropped other 2", "refused errors 8", "refused logs 1", "refused metrics 1", "refused traces 2", "stored errors 2", "stored traces 1"]))
	for (const text of ["stored", "secret", "envelope"]) {
		expect(probe.prepare("SELECT count(*) AS count FROM spans WHERE attributes_json LIKE ? OR operation_name LIKE ?").get(`%${text}"%`, `%${text}%`)).toEqual({ count: 0 })
		expect(probe.prepare("SELECT count(*) AS count FROM logs WHERE body LIKE ?").get(`%${text}%`)).toEqual({ count: 0 })
	}
	probe.close()
}, 40_000)

test("broken envelopes get 400 and store nothing, and a large or odd one harms nobody", async () => {
	const botel = await startBotel(temporaryDatabase())
	const good = envelope({ event_id: newId() }, [{ type: "event", length: 2 }, "{}"])
	const broken = ["", "\n", "no JSON\n{}", "[]", `{"a":${"[".repeat(50_000)}`, good.replace("2}", "1}"), good.replace("2}", "3}"), good.replace("2}", "18446744073709551615}"), good.replace("2}", "-2}"), good.replace("}\n{}", "}"), good.slice(0, -1), good.replace("\n", ""), `${good}more`]
	for (const body of broken) expect([body.slice(0, 80), ...await sendEnvelope(botel.url, body)]).toEqual([body.slice(0, 80), 400, { error: expect.stringMatching(/^invalid envelope at byte \d+: expected /) }])
	expect(await errorsOf(botel)).toEqual([])

	const many = envelope({ event_id: newId() }, ...Array.from({ length: 10_000 }, (_, i) => [{ type: ["event", "log", "x"][i % 3]! }, "{}"] as const))
	expect((await sendEnvelope(botel.url, many))[0]).toBe(200)
	// As many tiny items and frames as fit.
	expect((await sendEnvelope(botel.url, `{}\n${"{\"type\":\"\"}\n\n".repeat(2)}`))[0]).toBe(400)
	expect((await sendEnvelope(botel.url, `{}\n${"{\"type\":\"a\"}\n\n".repeat(2_200_000)}`))[0]).toBe(200)
	const frames = (count: number) => event({ exception: { values: [{ type: "E", stacktrace: { frames: "F" } }] } }).replace("\"F\"", `[${Array(count).fill("{\"in_app\":true}").join()}]`)
	expect((await sendEnvelope(botel.url, frames(2_000_000)))[0]).toBe(200)
	const defaults = `[${Array(1_000_000).fill("\"{{default}}\"").join()}]`
	expect((await sendEnvelope(botel.url, `{"event_id":"${newId()}"}\n{"type":"event"}\n{"fingerprint":${defaults},"message":"${"x".repeat(10_000_000)}"}`))[0]).toBe(200)
	const half = await sendEnvelope(botel.url, event({ message: "half \ud83d", tags: { t: "\udc00" } }))
	expect(half[0]).toBe(200)
	const stored = await errorsOf(botel)
	expect(stored.length).toBe(4)
	expect(stored.map(({ value }) => value)).toContain("half \ufffd")
	expect((await fetch(`${botel.url}/api/health`)).status).toBe(200)
}, 40_000)

/** Sends one request over a connection that it doesn't close itself. */
const keepOpen = async (url: string, head: string, body: string) => {
	const socket = connect(Number(new URL(url).port), "127.0.0.1").setEncoding("utf8")
	await once(socket, "connect")
	socket.write(`${head}\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
	let answer = ""
	socket.on("data", (text: string) => (answer += text))
	await once(socket, "close")
	return answer.split("\r\n")[0]
}

test("pages that stay open hold no connections", async () => {
	const botel = await startBotel(temporaryDatabase())
	const send = (origin: string) => keepOpen(botel.url, `POST /api/1/envelope/?sentry_key=shop HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: ${origin}`, event())
	// 240 of each, and the server allows 200 connections at once. Each promise ends when the server closes its connection.
	for (const [origin, answer] of [["http://localhost:3000", "HTTP/1.1 200 OK"], ["http://evil.example", "HTTP/1.1 403 Forbidden"]] as const) {
		for (let batch = 0; batch < 8; batch++) expect(new Set(await Promise.all(Array.from({ length: 30 }, () => send(origin))))).toEqual(new Set([answer]))
	}
	expect((await groupsOf(botel))[0]!.count).toBe(240)
})

test("requests reach a route only from its own pages, programs and hosts that are known", async () => {
	const botel = await startBotel(temporaryDatabase(), { BOTEL_TRUSTED_HOSTS: "shop.test, devbox" })
	const port = new URL(botel.url).port
	const ask = (method: string, path: string, headers: Record<string, string>) =>
		keepOpen(botel.url, `${method} ${path} HTTP/1.1\r\nConnection: close\r\n${Object.entries({ Host: `127.0.0.1:${port}`, ...headers }).map(([name, value]) => `${name}: ${value}`).join("\r\n")}`, method === "POST" ? "{}" : "")
			.then((line) => Number(line!.split(" ")[1]))
	const [traces, envelopes, services] = ["/v1/traces", "/api/1/envelope/?sentry_key=a", "/api/services"]
	const cases: ReadonlyArray<readonly [number, string, string, Record<string, string>]> = [
		// Programs, whatever they call this server.
		[200, "GET", services, {}], [200, "GET", services, { Host: "[::1]:80" }], [200, "GET", services, { Host: "LOCALHOST" }], [200, "GET", services, { Host: "a.localhost" }], [200, "GET", services, { Host: "devbox:80" }],
		[200, "POST", traces, { Host: "host.docker.internal" }], [200, "POST", envelopes, { Host: "botel" }],
		// Names that somebody else can point here.
		[403, "GET", services, { Host: "evil.example" }], [403, "GET", services, { Host: "127.0.0.1.evil.example" }], [403, "GET", services, { Host: "localhost.evil.example" }], [400, "GET", services, { Host: "" }],
		[403, "GET", "/api/health", { Host: "evil.example" }], [403, "GET", "/openapi.json", { Host: "evil.example" }], [403, "GET", "/", { Host: "evil.example" }], [403, "GET", "/nothing", { Host: "evil.example" }],
		[403, "POST", traces, { Host: "evil.example", Origin: "http://evil.example" }],
		// Its own pages.
		[200, "GET", services, { "Sec-Fetch-Site": "same-origin" }], [200, "GET", services, { "Sec-Fetch-Site": "none" }], [200, "POST", traces, { Origin: `http://127.0.0.1:${port}` }],
		// Those of others, also on another port.
		[403, "GET", services, { "Sec-Fetch-Site": "same-site" }], [403, "GET", services, { "Sec-Fetch-Site": "cross-site" }], [403, "GET", services, { Origin: "http://127.0.0.1:1" }], [403, "GET", services, { Origin: "null" }],
		[403, "GET", services, { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" }], [403, "GET", "/api/health", { "Sec-Fetch-Site": "cross-site" }],
		[403, "POST", traces, { Origin: "http://127.0.0.1:1" }], [403, "POST", "/v1/logs", { Origin: "null" }], [403, "POST", "/v1/metrics", { "Sec-Fetch-Site": "same-site" }],
		// A link to a page of the web app, but no frame with it.
		[200, "GET", "/traces", { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" }], ...["iframe", "frame", "object", "embed", ""].map((dest) => [403, "GET", "/traces", { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", ...(dest && { "Sec-Fetch-Dest": dest }) }] as const),
		// Who may send errors.
		...["http://localhost:3000", "https://shop.localhost", "http://127.0.0.1:1", "http://10.0.0.7", "http://172.16.0.1", "http://192.168.1.5:80", "http://169.254.0.1", "http://[::1]:3000", "https://shop.test", "http://devbox:8080"].map((Origin) => [200, "POST", envelopes, { Origin }] as const),
		...["https://evil.example", "null", "", "http://8.8.8.8", "http://172.32.0.1", "http://192.169.0.1", "http://localhost.evil.example", "http://10.evil.example", "http://shop.test.evil.example", "http://[2001:db8::1]"].map((Origin) => [403, "POST", envelopes, { Origin }] as const),
		// The web app itself, also under a public address. One under a name that somebody points here isn't it.
		[200, "POST", envelopes, { Host: `8.8.8.8:${port}`, Origin: `http://8.8.8.8:${port}` }], [200, "POST", envelopes, { Host: "8.8.8.8", Origin: "https://8.8.8.8", "Sec-Fetch-Site": "same-origin" }],
		[403, "POST", envelopes, { Host: `8.8.8.8:${port}`, Origin: "http://8.8.8.8" }], [403, "POST", envelopes, { Host: "8.8.8.8", Origin: "http://8.8.8.8", "Sec-Fetch-Site": "same-site" }],
		[403, "POST", envelopes, { Host: "evil.example", Origin: "http://evil.example" }], [403, "POST", envelopes, { Host: "evil.example", Origin: "http://evil.example", "Sec-Fetch-Site": "same-origin" }],
		[204, "OPTIONS", envelopes, { Origin: "http://localhost:3000" }], [403, "OPTIONS", envelopes, { Origin: "http://evil.example" }], [405, "GET", envelopes, {}], [405, "OPTIONS", services, {}],
	]
	const wrong: Array<unknown> = []
	await Promise.all(cases.map(async ([expected, method, path, headers]) => {
		const status = await ask(method, path, headers)
		if (status !== expected) wrong.push([status, expected, method, path, headers])
	}))
	expect(wrong).toEqual([])
	// A page that has moved a window here loses it, and nothing that it causes keeps a connection. Each of these ends when the server closes.
	const foreign = "Sec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document"
	for (const [line, headers, status] of [["GET /traces", foreign, 200], ["GET /api/errors", foreign, 403], ["GET /favicon.ico", "Sec-Fetch-Site: same-origin", 404]] as const) {
		expect([line, await keepOpen(botel.url, `${line} HTTP/1.1\r\nHost: h1.localhost:${port}\r\n${headers}`, "")]).toEqual([line, expect.stringContaining(`${status}`)])
	}
	for (const [path, headers] of [["/", {}], ["/traces", { "sec-fetch-site": "same-origin" }], ["/api/errors", { origin: "http://evil.example" }]] as const) {
		expect([path, (await fetch(`${botel.url}${path}`, { headers })).headers.get("cross-origin-opener-policy")]).toEqual([path, "same-origin"])
	}
	// CORS is on the route for envelopes and nowhere else.
	for (const path of [services, "/api/errors", "/api/health", "/", "/openapi.json", "/nothing"]) expect([path, (await fetch(`${botel.url}${path}`)).headers.get("access-control-allow-origin")]).toEqual([path, null])
})

import { spawn } from "node:child_process"
import { once } from "node:events"
import { Client } from "@modelcontextprotocol/client"
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio"
import { expect, onTestFinished, test } from "vitest"
import { binary, environment, startBotel, temporaryDatabase } from "./botel.ts"

/** Starts `botel mcp` for the servers of a state directory, with the official client. */
const connect = async (databasePath: string, settings: Record<string, string> = {}) => {
	const client = new Client({ name: "test", version: "1" })
	await client.connect(new StdioClientTransport({ command: binary, args: ["mcp"], env: environment(databasePath, settings), stderr: "inherit" }))
	onTestFinished(() => client.close())
	/** The answer of a tool. Its text and its data must be the same. */
	const call = async (name: string, args: Record<string, unknown> = {}) => {
		const { content, structuredContent, isError } = await client.callTool({ name: `botel_${name}`, arguments: args })
		expect(content).toEqual([{ type: "text", text: expect.any(String) }])
		const answer = JSON.parse((content[0] as { text: string }).text)
		expect(structuredContent).toEqual(answer)
		return { answer, isError }
	}
	return { client, call }
}

const seed = async (url: string) => {
	const time = `${Date.now() - 1000}000000`
	const attributes = [{ key: "service.name", value: { stringValue: "shop" } }, { key: `odd "k" &=%é`, value: { stringValue: "a+b {c}" } }]
	const span = { traceId: "t1", spanId: "s1", name: "ai.generateText", startTimeUnixNano: time, endTimeUnixNano: time, attributes: [{ key: "ai.model.id", value: { stringValue: "gpt" } }] }
	const send = async (path: string, body: object) => expect((await fetch(`${url}${path}`, { method: "POST", body: JSON.stringify(body) })).status).toBe(200)
	await send("/v1/traces", { resourceSpans: [{ resource: { attributes }, scopeSpans: [{ spans: [span] }] }] })
	const logRecords = ["one", "two"].map((stringValue) => ({ traceId: "t1", spanId: "s1", severityText: "WARN", timeUnixNano: time, body: { stringValue } }))
	await send("/v1/logs", { resourceLogs: [{ resource: { attributes }, scopeLogs: [{ logRecords }] }] })
}

test("the official client lists 19 tools and gets an answer from each", async () => {
	const database = temporaryDatabase()
	const { url } = await startBotel(database)
	await seed(url)
	const { client, call } = await connect(database)
	const odd = { attributes: { [`odd "k" &=%é`]: "a+b {c}" } }
	const one = [expect.objectContaining({ traceId: "t1" })]
	const group = (name: string, count: number) => ({ data: [{ group: name, value: expect.any(Number), count }] })
	const calls: Record<string, [args: Record<string, unknown>, answer: unknown]> = {
		status: [{}, { connected: true, url, version: "0.1.0", workdir: process.cwd(), cwdMatch: true, instanceCount: 1, source: "registry" }],
		services: [{}, { data: ["shop"] }],
		facets: [{ type: "logs", field: "severity" }, { data: [{ value: "WARN", count: 2 }] }],
		search_traces: [{ operation: "generate", minDurationMs: 0, status: "ok", ...odd, cursor: null }, expect.objectContaining({ data: one })],
		get_trace: [{ traceId: "t1" }, { data: expect.objectContaining({ spanCount: 1 }) }],
		get_trace_logs: [{ traceId: "t1", limit: 1 }, expect.objectContaining({ data: one, meta: expect.objectContaining({ truncated: true }) })],
		get_trace_spans: [{ traceId: "t1" }, { data: one }],
		search_spans: [{ traceId: "t1", ...odd, attributeContains: { [`odd "k" &=%é`]: "B {" } }, expect.objectContaining({ data: one })],
		get_span: [{ spanId: "s1" }, { data: one[0] }],
		get_span_logs: [{ spanId: "s1" }, expect.objectContaining({ data: [...one, ...one] })],
		search_logs: [{ service: "shop", severity: "warn", body: "two", ...odd }, expect.objectContaining({ data: one })],
		search_ai_calls: [{ model: "gpt" }, expect.objectContaining({ data: one })],
		get_ai_call: [{ spanId: "s1" }, { data: expect.objectContaining({ model: "gpt" }) }],
		ai_stats: [{ groupBy: "model", agg: "count" }, group("gpt", 1)],
		traces_stats: [{ groupBy: "service", agg: "p95_duration", ...odd }, group("shop", 1)],
		logs_stats: [{ groupBy: "severity" }, group("WARN", 2)],
		docs_index: [{}, { docs: [expect.objectContaining({ name: "debug" }), expect.objectContaining({ name: "effect" })] }],
		get_doc: [{ name: "debug" }, { data: expect.stringContaining("# Botel debug") }],
		openapi: [{}, expect.objectContaining({ openapi: "3.1.0" })],
	}
	const { tools } = await client.listTools()
	expect(tools.map((tool) => tool.name)).toEqual(Object.keys(calls).map((name) => `botel_${name}`))
	expect(tools).toHaveLength(19)
	for (const [name, [args, answer]] of Object.entries(calls)) expect({ name, ...(await call(name, args)) }).toEqual({ name, answer, isError: false })
}, 20_000)

test("a prompt that was cut inside an emoji or is nested very deep can be read", async () => {
	const database = temporaryDatabase()
	const { url } = await startBotel(database)
	const time = `${Date.now() - 1000}000000`
	const deep = "[".repeat(126) + "]".repeat(126)
	const spans = [["cut", JSON.stringify([{ role: "user", content: "Great work 😀".slice(0, 12) }])], ["deep", deep]].map(([spanId, stringValue]) => ({
		traceId: "t1", spanId, name: "ai.generateText", startTimeUnixNano: time, endTimeUnixNano: time, attributes: [{ key: "ai.prompt.messages", value: { stringValue } }],
	}))
	expect((await fetch(`${url}/v1/traces`, { method: "POST", body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] }) })).status).toBe(200)
	const { client, call } = await connect(database)
	expect((await call("get_ai_call", { spanId: "cut" })).answer.data.promptMessages).toEqual([{ role: "user", content: "Great work \ufffd" }])
	// The library for the protocol reads 128 levels, so this one comes only as text.
	const { content, structuredContent, isError } = await client.callTool({ name: "botel_get_ai_call", arguments: { spanId: "deep" } })
	expect({ structuredContent, isError }).toEqual({ structuredContent: undefined, isError: false })
	expect(JSON.stringify(JSON.parse((content[0] as { text: string }).text).data.promptMessages)).toBe(deep)
	expect((await call("search_logs", { body: "cut \ud83d" })).answer.data).toEqual([])
})

test("a tool says what is wrong with its arguments", async () => {
	const database = temporaryDatabase()
	await startBotel(database)
	const { client, call } = await connect(database)
	for (const [name, args, reason] of [
		["get_trace", {}, "traceId is required"],
		["get_trace", { traceId: "" }, "traceId is required"],
		["get_trace", { traceId: 1 }, "traceId must be a string"],
		["get_trace", { traceId: "none" }, "Botel returned HTTP 404: {\"error\":\"Trace not found\"}"],
		["status", { traceId: "t1" }, "botel_status has no argument \"traceId\""],
		["search_traces", { limit: "10" }, "limit must be a number"],
		["search_traces", { status: "bad" }, "status must be one of ok, error"],
		["search_traces", { attributes: { a: 1 } }, "attributes must be an object of strings"],
		["search_traces", { sevrice: "shop" }, "botel_search_traces has no argument \"sevrice\""],
		["search_spans", { parentOperation: "x".repeat(201) }, "Botel returned HTTP 400: {\"error\":\"parentOperation must have at most 200 characters\"}"],
	] as const) expect(await call(name, args)).toEqual({ answer: { error: reason }, isError: true })
	await expect(client.callTool({ name: "botel_nothing" })).rejects.toThrow("unknown tool")
})

test("it starts before the server, follows it through a restart and explains what is missing", async () => {
	const database = temporaryDatabase()
	const { call } = await connect(database)
	const none = "no Botel server is running. Run botel start, then try again"
	expect(await call("status")).toEqual({ answer: { connected: false, error: none }, isError: false })
	expect(await call("services")).toEqual({ answer: { error: none }, isError: true })

	const first = await startBotel(database)
	await seed(first.url)
	expect((await call("services")).answer).toEqual({ data: ["shop"] })
	await first.stop()
	expect((await call("services")).answer).toEqual({ error: none })
	// At another port.
	const second = await startBotel(database)
	expect((await call("services")).answer).toEqual({ data: ["shop"] })

	// Both have the same work directory.
	const other = await startBotel(database, { BOTEL_OTEL_DB_PATH: `${database}-other` })
	const { answer, isError } = await call("services")
	expect(isError).toBe(true)
	expect(answer.error).toContain("Set BOTEL_URL")
	for (const { url } of [second, other]) expect(answer.error).toContain(url)
	const chosen = await connect(database, { BOTEL_URL: `${other.url.replace("127.0.0.1", "localhost")}/` })
	expect((await chosen.call("status")).answer).toMatchObject({ connected: true, source: "env" })
	expect((await chosen.call("services")).answer).toEqual({ data: [] })
}, 20_000)

test("stdout has one message for each request and nothing else, whatever comes in", async () => {
	const child = spawn(binary, ["mcp"], { env: environment(temporaryDatabase()), stdio: ["pipe", "pipe", "inherit"] })
	onTestFinished(() => {
		child.kill("SIGKILL")
	})
	const closed = once(child, "close")
	const output = child.stdout.setEncoding("utf8").toArray() as Promise<Array<string>>
	const request = (id: unknown, method: string, params?: unknown) => JSON.stringify({ jsonrpc: "2.0", id, method, params })
	child.stdin.write([
		"not json", "", "{}", "[]", "1",
		Buffer.from([0xff, 0xfe]).toString("latin1"),
		request("a\"b", "ping"),
		JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
		JSON.stringify({ jsonrpc: "2.0", id: 7, result: {} }),
		request(1, "initialize", { protocolVersion: "1999-01-01" }),
		request(2, "initialize", { protocolVersion: "2025-03-26" }),
		request(3, "resources/list"),
		request(4, "tools/call"),
		request(5, "tools/call", { name: "botel_services", arguments: [1] }),
		request(6, "tools/call", { name: "botel_services", arguments: null }),
		`[${request(8, "ping")},${request(9, "ping")}]`,
		`${request(10, "ping")}\r`,
	].join("\n") + "\n")
	child.stdin.end(Buffer.from([0xff, 0xfe, 0x0a]))
	const lines = (await output).join("").split("\n")
	expect(lines.pop()).toBe("")
	const answers = lines.map((line) => JSON.parse(line)).flat()
	for (const answer of answers) expect(answer).toMatchObject({ jsonrpc: "2.0" })
	expect(answers.map((answer) => [answer.id, answer.error?.code])).toEqual([
		[null, -32700], [null, -32600], [null, -32600], [null, -32600], [null, -32700], ["a\"b", undefined], [7, -32600], [1, undefined], [2, undefined],
		[3, -32601], [4, -32602], [5, undefined], [6, undefined], [8, undefined], [9, undefined], [10, undefined], [null, -32700],
	])
	expect(answers.filter((answer) => answer.result?.protocolVersion).map((answer) => answer.result.protocolVersion)).toEqual(["2025-11-25", "2025-03-26"])
	expect(answers.filter((answer) => answer.result?.isError)).toHaveLength(2)
	expect(await closed).toEqual([0, null])
})

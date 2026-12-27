import { Deferred, Effect, Schema } from "effect"
import { TestClock } from "effect/testing"
import { HtmlLocator } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { expect, test } from "vitest"
import { TraceItem } from "../src/domain.ts"
import { fakeServer, filtersOf, follow, heading, list, open, text } from "./fakeServer.ts"
import { namesOf } from "./play.ts"
import { span, START } from "./spans.ts"

const usage = { inputTokens: 1200, outputTokens: 34, totalTokens: null, cachedInputTokens: null, reasoningTokens: null }
const summary = (spanId: string, fields: Record<string, unknown> = {}) => ({
	traceId: "t1", spanId, operation: "invoke_agent", service: "shop", functionId: spanId, provider: "anthropic", model: "claude", status: "ok", startedAt: new Date(START).toISOString(), durationMs: 1500, sessionId: null, userId: null,
	promptPreview: `[{"role":"user","parts":[{"type":"text","content":"Where is ${spanId}?"}]}]`, responsePreview: "In the harbor.", finishReason: "stop", toolCallCount: 1, usage, ...fields,
})
const tool = summary("tool", { operation: "execute_tool", functionId: null, provider: null, model: null, promptPreview: null, responsePreview: null })
const { toolCallCount: _, promptPreview: _p, responsePreview: _r, ...shared } = summary("boat")
const detail = (fields: Record<string, unknown> = {}) => ({
	data: { ...shared, promptMessages: null, responseText: "In the harbor.", toolCalls: [], toolsAvailable: null, providerMetadata: null, timing: { msToFirstChunk: null, msToFinish: null, avgOutputTokensPerSecond: null }, logs: [], ...fields },
})
const stats = ({ searchParams }: URL) => Response.json({ data: (searchParams.get("groupBy") === "model" ? ["claude", "gpt", "unknown"] : ["anthropic", "openai", "unknown"]).map((group) => ({ group, value: 1, count: 1 })) })
const fakeAi = (calls: ReadonlyArray<unknown>) => fakeServer({ "/api/ai/calls": () => Response.json(list(calls)), "/api/ai/stats": stats })
const lastAnswer = Locator.text("This is the last answer")

test("service, provider and model go into the address and to the server", () => {
	const server = fakeAi([summary("boat")])
	return open("/ai", server, (play, address) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("row", text(/boat/))).toHaveText(/Where is boat\?In the harbor\..*claude.*1,200.*34/s)
			yield* follow(play, "shop")
			yield* play.change(HtmlLocator.role("combobox", text("Provider")), "openai")
			yield* play.change(HtmlLocator.role("combobox", text("Model")), "gpt")
			expect(address()).toBe("/ai?service=shop&provider=openai&model=gpt")
			expect(filtersOf(server, "/api/ai/calls")).toEqual(["", "shop", "shop openai", "shop openai gpt"])
			yield* play.expect(HtmlLocator.role("option", text("unknown"))).toBeAbsent()
			yield* play.change(HtmlLocator.role("combobox", text("Provider")), "")
			expect(address()).toBe("/ai?service=shop&model=gpt")
		}))
})

test("the address alone brings back the filters, also a model that was not called lately", () =>
	open("/ai?model=old-model", fakeAi([]), (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("combobox", text("Model"))).toHaveValue("old-model")
			yield* play.expect(heading("No AI calls match")).toExist()
			yield* follow(play, "Show all AI calls")
			yield* play.expect(heading("No AI calls yet")).toExist()
		})))

test("tool calls are counted and shown on request, or if there is nothing else", async () => {
	await open("/ai", fakeAi([tool, summary("boat")]), (play, address) =>
		Effect.gen(function* () {
			yield* play.expect(Locator.text("1 call and 1 tool call in 24 hours")).toExist()
			expect(namesOf(play, "row", /execute_tool/)).toHaveLength(0)
			yield* play.click(HtmlLocator.role("checkbox", text("Tool calls")))
			expect(address()).toBe("/ai?tools=shown")
			expect(namesOf(play, "row", /execute_tool/)).toHaveLength(1)
			// Its span has the arguments and the result, which the page of a call doesn't.
			yield* play.expect(HtmlLocator.role("link", text("execute_tool"))).toHaveAttribute("href", "/trace/t1?span=tool")
			yield* play.expect(HtmlLocator.role("link", text("boat"))).toHaveAttribute("href", "/ai/boat")
		}))
	await open("/ai", fakeAi([tool]), (play) => Effect.sync(() => expect(namesOf(play, "row", /execute_tool/)).toHaveLength(1)))
})

test("start times tick across a minute and a refresh updates a call even when its age stays the same", () => {
	const boat = summary("boat", { startedAt: new Date(-58_000).toISOString() })
	const calls = [boat]
	return open("/ai", fakeAi(calls), (play) =>
		Effect.gen(function* () {
			const row = (name: RegExp) => play.expect(HtmlLocator.role("row", text(name)))
			yield* TestClock.adjust("1 second")
			yield* row(/boat/).toHaveText(/59s ago/)
			yield* TestClock.adjust("1 second")
			yield* row(/boat/).toHaveText(/1m ago/)
			calls[0] = { ...boat, responsePreview: "At sea." }
			calls.unshift(summary("ship", { startedAt: new Date(5000).toISOString() }))
			yield* TestClock.adjust("3 seconds")
			yield* row(/boat/).toHaveText(/At sea.*1m ago/s)
			yield* row(/ship/).toHaveText(/just now/)
			yield* TestClock.adjust("1 second")
			yield* row(/ship/).toHaveText(/1s ago/)
		}))
})

test("the list and a call each say that they load or failed, and a failed refresh keeps the list", () => {
	const gate = Deferred.makeUnsafe<Response>()
	let answer = (): Response | Effect.Effect<Response> => Deferred.await(gate)
	const server = fakeServer({ "/api/ai/calls": () => answer(), "/api/ai/stats": stats, "/api/ai/calls/boat": () => new Response("", { status: 500 }) })
	return open("/ai", server, (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("status")).toHaveText("Loading the AI calls…")
			answer = () => Response.json(list([summary("boat")]))
			yield* Deferred.succeed(gate, new Response("", { status: 400 }))
			yield* play.expect(HtmlLocator.role("alert")).toHaveText(/Can't load the AI calls/)
			yield* play.click(HtmlLocator.role("button", text("Try again")))
			answer = () => new Response("", { status: 400 })
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(lastAnswer).toExist()
			yield* follow(play, "boat")
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(HtmlLocator.role("alert")).toHaveText(/Can't load the AI call/)
		}))
})

test.for([
	["content", [{ role: "user", content: [{ type: "text", text: "What is this?" }, { type: "image", image: "A".repeat(4000), mediaType: "image/png" }] }, { role: "assistant", content: [{ type: "tool-call", toolCallId: "1", toolName: "look", input: { zoom: 2 } }] }]],
	["parts", [{ role: "user", parts: [{ type: "text", content: "What is this?" }, { type: "blob", modality: "image", mime_type: "image/png", content: "A".repeat(4000) }] }, { role: "assistant", parts: [{ type: "tool_call", id: "1", name: "look", arguments: { zoom: 2 } }] }]],
] as const)("a call whose messages have %s shows its prompt, response, tool calls, tokens and logs", ([, promptMessages]) => {
	const log = { id: "1", timestamp: new Date(START).toISOString(), serviceName: "shop", severityText: "WARN", body: "slow model", traceId: "t1", spanId: "boat", scopeName: null, attributes: {} }
	const toolCalls = [{ name: "look", spanId: "c", status: "error", durationMs: 12 }]
	return open("/ai/boat", fakeServer({ "/api/ai/calls/boat": () => Response.json(detail({ promptMessages, toolCalls, logs: [log], finishReason: `["stop"]` })) }), (play) =>
		Effect.gen(function* () {
			expect(play.root.head().title).toBe("boat - Botel")
			const part = (name: string) => play.expect(HtmlLocator.role("region", text(name)))
			yield* part("Prompt").toHaveText(/User.*What is this\?.*Image image\/png, 3 kBAssistant.*Calls look.*"zoom": 2/s)
			yield* part("Response").toHaveText(/In the harbor\./)
			yield* part("Tool calls (1)").toHaveText(/error.*look.*12\.0ms/s)
			yield* part("Logs (1)").toHaveText(/WARN.*slow model/s)
			yield* play.expect(HtmlLocator.role("complementary")).toHaveText(/Tokens in.*1,200.*Tokens out.*34.*Finish reason.*stop/s)
			yield* play.expect(HtmlLocator.role("link", text("Show in the trace"))).toHaveAttribute("href", "/trace/t1?span=boat")
			yield* play.expect(HtmlLocator.role("link", text("look"))).toHaveAttribute("href", "/trace/t1?span=c")
		}))
})

test.for([
	["ai.generateText", {}, 1],
	["ai.toolCall", {}, 0],
	["chat claude", { "gen_ai.operation.name": "chat" }, 1],
	["execute_tool look", { "gen_ai.operation.name": "execute_tool" }, 0],
	["GET /cart", {}, 0],
] as const)("the span %s links to its call only if that has more to show", ([operationName, tags, links]) => {
	const trace = Schema.encodeSync(TraceItem)({ traceId: "t1", serviceName: "shop", rootOperationName: "root", startedAt: new Date(START), isRunning: false, durationMs: 1, spanCount: 1, errorCount: 0, warnings: [], spans: [span("a", 0, 0, { operationName, tags })] })
	return open("/trace/t1?span=a", fakeServer({ "/api/traces/t1": () => Response.json({ data: trace }), "/api/traces/t1/logs": () => Response.json(list([])) }), (play) =>
		Effect.sync(() => expect(namesOf(play, "link", /Read the AI call/)).toHaveLength(links)))
})

test("a tool call says that its span has the arguments and the result", () =>
	open("/ai/boat", fakeServer({ "/api/ai/calls/boat": () => Response.json(detail({ operation: "execute_tool", responseText: null })) }), (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("region", text("Prompt"))).toHaveText(/span in the trace has the arguments/)
			yield* play.expect(HtmlLocator.role("region", text("Response"))).toHaveText(/span in the trace has the result/)
		})))

test("a call that runs is asked for until it ends, also after a failed read", () => {
	const running = detail({ durationMs: 0, finishReason: null, responseText: null })
	const answers = [() => Response.json(running), () => new Response("", { status: 400 }), () => Response.json(detail())]
	const server = fakeServer({ "/api/ai/calls/boat": () => (answers.shift() ?? (() => Response.json(detail())))() })
	return open("/ai/boat", server, (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("region", text("Response"))).toHaveText(/may still run/)
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(HtmlLocator.role("status")).toHaveText(/last answer/)
			yield* TestClock.adjust("5 seconds")
			yield* play.expect(HtmlLocator.role("region", text("Response"))).toHaveText(/In the harbor/)
			yield* TestClock.adjust("1 minute")
			expect(server.requests["/api/ai/calls/boat"]).toBe(3)
		}))
})

test("an unknown call is not a failure, and appears when it arrives", () => {
	let arrived = false
	return open("/ai/boat", fakeServer({ "/api/ai/calls/boat": () => (arrived ? Response.json(detail()) : Response.json({ error: "AI call not found" }, { status: 404 })) }), (play) =>
		Effect.gen(function* () {
			yield* play.expect(heading("Botel does not have this AI call")).toExist()
			arrived = true
			yield* play.click(HtmlLocator.role("button", text("Look again")))
			yield* play.expect(heading("boat")).toExist()
		}))
})

test("a call that is too large to open isn't called missing", () =>
	open("/ai/boat", fakeServer({ "/api/ai/calls/boat": () => Response.json({ error: "The texts of the call have 120 MB." }, { status: 422 }) }), (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("alert")).toHaveText(/Can't load the AI call.*The texts of the call have 120 MB\./s)
		})))

test("a call whose logs are too large is shown and says so", () =>
	open("/ai/boat", fakeServer({ "/api/ai/calls/boat": () => Response.json(detail({ logsProblem: "The 5 logs have 125 MB." })) }), (play) =>
		Effect.gen(function* () {
			yield* play.expect(HtmlLocator.role("region", text("Response"))).toHaveText(/In the harbor/)
			yield* play.expect(HtmlLocator.role("region", text("Logs"))).toHaveText(/The 5 logs have 125 MB\./)
		})))

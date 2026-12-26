import { LegacyOpenTelemetry, OpenTelemetry } from "@ai-sdk/otel"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { BatchSpanProcessor, type ReadableSpan, type SpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace"
import { embedMany, generateText, jsonSchema, Output, simulateReadableStream, stepCountIs, streamText, tool } from "ai"
import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test"
import { Effect } from "effect"
import { expect, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"

const run = Effect.runPromise

const usage = (input: number, output: number) => ({
	inputTokens: { total: input, noCache: input - 1, cacheRead: 1, cacheWrite: undefined },
	outputTokens: { total: output, text: output, reasoning: undefined },
})

/** A model that asks for the weather and then answers. */
const weatherModel = (preamble: string) => {
	const answers = [
		simulateReadableStream({
			chunks: [
				{ type: "text-start" as const, id: "0" },
				{ type: "text-delta" as const, id: "0", delta: preamble },
				{ type: "text-end" as const, id: "0" },
				{ type: "tool-call" as const, toolCallId: "call-1", toolName: "weather", input: `{"city":"Brno"}` },
				{ type: "finish" as const, finishReason: { unified: "tool-calls" as const, raw: undefined }, usage: usage(10, 5) },
			],
		}),
		simulateReadableStream({
			chunks: [
				{ type: "text-start" as const, id: "1" },
				{ type: "text-delta" as const, id: "1", delta: "It is sunny " },
				{ type: "text-delta" as const, id: "1", delta: "in Brno." },
				{ type: "text-end" as const, id: "1" },
				{ type: "finish" as const, finishReason: { unified: "stop" as const, raw: undefined }, usage: usage(20, 7) },
			],
		}),
	]
	return new MockLanguageModelV4({ provider: "mock-provider", modelId: "mock-weather", doStream: async () => ({ stream: answers.shift()! }) })
}

type Reply = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>

const textReply = (text: string): Reply => ({ content: [{ type: "text", text }], finishReason: { unified: "stop", raw: undefined }, usage: usage(3, 2), warnings: [] })

const tools = {
	weather: tool({
		description: "The weather in a city",
		inputSchema: jsonSchema<{ city: string }>({ type: "object", properties: { city: { type: "string" } }, required: ["city"] }),
		execute: async ({ city }) => ({ city, sky: "sunny" }),
	}),
}

const tracing = (...spanProcessors: Array<SpanProcessor>) => new TracerProvider({ resource: resourceFromAttributes({ "service.name": "assistant" }), spanProcessors })

test("a streaming AI SDK call with a tool call appears with its model, tokens, prompt, response and tool call", async () => {
	const { url, api, output } = await startBotel(temporaryDatabase())
	const provider = tracing(new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${url}/v1/traces` }) }))
	const result = streamText({
		model: weatherModel(""),
		instructions: "Answer in one sentence.",
		prompt: "What is the weather in Brno?",
		stopWhen: stepCountIs(3),
		tools,
		runtimeContext: { sessionId: "session-1" },
		telemetry: { functionId: "forecast", includeRuntimeContext: { sessionId: true }, integrations: [new LegacyOpenTelemetry({ tracer: provider.getTracer("ai") })] },
	})
	expect(await result.text).toBe("It is sunny in Brno.")
	await provider.shutdown()

	const calls = await run(api.aiCalls({ query: { operation: "streamText" } }))
	expect(calls.meta).toEqual({ limit: 20, lookback: "1h", returned: 1, truncated: false, nextCursor: null })
	const call = calls.data[0]!
	expect(call).toMatchObject({
		operation: "streamText",
		service: "assistant",
		functionId: "forecast",
		provider: "mock-provider",
		model: "mock-weather",
		status: "ok",
		promptPreview: expect.stringContaining("What is the weather in Brno?"),
		responsePreview: "It is sunny in Brno.",
		finishReason: "stop",
		toolCallCount: 1,
		usage: { inputTokens: 30, outputTokens: 12, totalTokens: 42, cachedInputTokens: 2, reasoningTokens: null },
	})

	const { data: detail } = await run(api.aiCall({ params: { spanId: call.spanId } }))
	expect(JSON.stringify(detail.promptMessages)).toContain("What is the weather in Brno?")
	expect(detail.responseText).toBe("It is sunny in Brno.")
	expect(detail.toolCalls).toEqual([{ name: "weather", spanId: expect.any(String), status: "ok", durationMs: expect.any(Number) }])

	expect((await run(api.aiCalls({ query: { text: "sunny" } }))).data.map((found) => found.operation)).toEqual(["toolCall", "streamText"])
	expect((await run(api.searchTraces({ query: { aiText: "weather brno" } }))).data.map((trace) => trace.traceId)).toEqual([call.traceId])
	expect((await run(api.searchTraces({ query: { aiText: "snow" } }))).data).toEqual([])
	// The skill's way to find a session.
	const ofSession = await fetch(`${url}/api/spans/search?attr.ai.settings.context.sessionId=session-1`)
	const spans = ((await ofSession.json()) as { data: ReadonlyArray<{ span: { operationName: string } }> }).data
	expect(spans.map((item) => item.span.operationName)).toContain("ai.streamText")
	const stats = await run(api.aiStats({ query: { groupBy: "model", agg: "total_output_tokens", operation: "streamText" } }))
	expect(stats.data).toEqual([{ group: "mock-weather", value: 12, count: 1 }])
	expect(output.stderr).not.toContain("Brno")
})

test("calls through the default integration of AI SDK 7 appear once each, with the same fields", async () => {
	const { url, api } = await startBotel(temporaryDatabase())
	const provider = tracing(new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${url}/v1/traces` }) }))
	const integrations = [new OpenTelemetry({ tracer: provider.getTracer("ai") })]
	const listed = async (functionId: string) => {
		await provider.forceFlush()
		const { data } = await run(api.aiCalls({ query: { functionId } }))
		expect(data).toHaveLength(1)
		return data[0]!
	}

	const streamed = streamText({
		model: weatherModel("Let me look."),
		instructions: "Answer in one sentence.",
		prompt: "What is the weather in Brno?",
		stopWhen: stepCountIs(3),
		tools,
		telemetry: { functionId: "stream", integrations },
	})
	expect(await streamed.text).toBe("It is sunny in Brno.")
	const stream = await listed("stream")
	expect(stream).toMatchObject({
		operation: "invoke_agent",
		service: "assistant",
		provider: "mock-provider",
		model: "mock-weather",
		status: "ok",
		sessionId: null,
		promptPreview: expect.stringContaining("What is the weather in Brno?"),
		responsePreview: "It is sunny in Brno.",
		finishReason: "stop",
		toolCallCount: 1,
		usage: { inputTokens: 30, outputTokens: 12, cachedInputTokens: 2 },
	})
	const { data: detail } = await run(api.aiCall({ params: { spanId: stream.spanId } }))
	expect(detail.promptMessages).toEqual([
		{ role: "system", parts: [{ type: "text", content: "Answer in one sentence." }] },
		{ role: "user", parts: [{ type: "text", content: "What is the weather in Brno?" }] },
	])
	expect(detail.responseText).toBe("It is sunny in Brno.")
	expect(detail.toolCalls).toEqual([{ name: "weather", spanId: expect.any(String), status: "ok", durationMs: expect.any(Number) }])
	expect((await run(api.searchTraces({ query: { aiText: "weather brno" } }))).data.map((trace) => trace.traceId)).toEqual([stream.traceId])

	await generateText({
		model: new MockLanguageModelV4({ provider: "mock-provider", modelId: "mock-object", doGenerate: textReply(`{"sky":"sunny"}`) }),
		prompt: "The weather as JSON",
		output: Output.object({ schema: jsonSchema<{ sky: string }>({ type: "object", properties: { sky: { type: "string" } } }) }),
		telemetry: { functionId: "object", integrations },
	})
	expect(await listed("object")).toMatchObject({ status: "ok", responsePreview: `{"sky":"sunny"}`, usage: { inputTokens: 3, outputTokens: 2 } })

	const steps: Array<Reply> = [
		{ ...textReply(""), content: [{ type: "tool-call", toolCallId: "call-1", toolName: "weather", input: `{"city":"Brno"}` }], finishReason: { unified: "tool-calls", raw: undefined } },
	]
	const failing = new MockLanguageModelV4({
		provider: "mock-provider",
		modelId: "mock-failing",
		doGenerate: async () => steps.shift() ?? Promise.reject(new Error("overloaded")),
	})
	await expect(generateText({ model: failing, prompt: "What now?", tools, maxRetries: 0, stopWhen: stepCountIs(3), telemetry: { functionId: "failing", integrations } })).rejects.toThrow("overloaded")
	// Only its first step has tokens.
	expect(await listed("failing")).toMatchObject({ status: "error", responsePreview: null, toolCallCount: 1, usage: { inputTokens: 3, outputTokens: 2 } })

	await embedMany({
		model: new MockEmbeddingModelV4({ provider: "mock-provider", modelId: "mock-embedding", maxEmbeddingsPerCall: 1, doEmbed: async () => ({ embeddings: [[0.5]], usage: { tokens: 4 }, warnings: [] }) }),
		values: ["sunny", "rainy"],
		telemetry: { integrations },
	})
	await provider.shutdown()
	const embeddings = await run(api.aiCalls({ query: { operation: "embeddings" } }))
	expect(embeddings.data).toMatchObject([{ model: "mock-embedding", usage: { inputTokens: 8 } }])

	const { data: tokens } = await run(api.aiStats({ query: { groupBy: "model", agg: "total_input_tokens" } }))
	expect(tokens).toEqual([
		{ group: "mock-weather", value: 30, count: 1 },
		{ group: "mock-embedding", value: 8, count: 1 },
		{ group: "mock-failing", value: 3, count: 1 },
		{ group: "mock-object", value: 3, count: 1 },
		// The tool calls.
		{ group: "unknown", value: 0, count: 2 },
	])
})

test("a running call through the default integration is listed once, before and after it ends", async () => {
	const { url, api } = await startBotel(temporaryDatabase())
	const exporter = new OTLPTraceExporter({ url: `${url}/v1/traces` })
	let sent = Promise.resolve()
	const send = (span: ReadableSpan) => {
		sent = sent.then(() => new Promise((done) => exporter.export([span], () => done())))
	}
	// Sends every span when it starts and again when it ends.
	const provider = tracing({ onStart: send, onEnd: send, forceFlush: () => sent, shutdown: () => exporter.shutdown() })
	let finish = () => {}
	const waiting = new Promise<void>((resolve) => (finish = resolve))
	const model = new MockLanguageModelV4({
		provider: "mock-provider",
		modelId: "mock-slow",
		doGenerate: async () => {
			await waiting
			return textReply("Done.")
		},
	})
	const result = generateText({ model, prompt: "Take your time", telemetry: { integrations: [new OpenTelemetry({ tracer: provider.getTracer("ai") })] } })
	await expect.poll(async () => (await run(api.aiCalls({ query: {} }))).data).toMatchObject([
		{ operation: "invoke_agent", model: "mock-slow", status: "ok", durationMs: 0, promptPreview: expect.stringContaining("Take your time"), responsePreview: null, finishReason: null },
	])
	finish()
	await result
	await provider.forceFlush()
	expect((await run(api.aiCalls({ query: {} }))).data).toMatchObject([{ operation: "invoke_agent", responsePreview: "Done.", finishReason: "stop", usage: { inputTokens: 3 } }])
	await provider.shutdown()
})

test("refused AI requests say why, without quoting what was asked", async () => {
	const { url, output } = await startBotel(temporaryDatabase())
	for (const query of [
		"calls?status=secret",
		"calls?minDurationMs=secret",
		"calls?limit=secret",
		"calls?text=secret&text=secret",
		"calls?text=secret%ff",
		"stats?groupBy=model",
		"stats?groupBy=secret&agg=count",
		"stats?groupBy=model&agg=secret",
	]) {
		const response = await fetch(`${url}/api/ai/${query}`)
		const body = await response.text()
		expect([query, response.status, JSON.parse(body)]).toEqual([query, 400, { error: expect.any(String) }])
		expect(body).not.toContain("secret")
	}
	const missing = await fetch(`${url}/api/ai/calls/secret`)
	expect([missing.status, await missing.json()]).toEqual([404, { error: "AI call not found" }])
	expect(output.stderr).not.toContain("secret")
})

import { LegacyOpenTelemetry } from "@ai-sdk/otel"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace"
import { jsonSchema, simulateReadableStream, stepCountIs, streamText, tool } from "ai"
import { MockLanguageModelV4 } from "ai/test"
import { Effect } from "effect"
import { expect, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"

const run = Effect.runPromise

const usage = (input: number, output: number) => ({
	inputTokens: { total: input, noCache: input - 1, cacheRead: 1, cacheWrite: undefined },
	outputTokens: { total: output, text: output, reasoning: undefined },
})

/** A model that asks for the weather and then answers. */
const weatherModel = () => {
	const answers = [
		simulateReadableStream({
			chunks: [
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

test("a streaming AI SDK call with a tool call appears with its model, tokens, prompt, response and tool call", async () => {
	const { url, api, output } = await startBotel(temporaryDatabase())
	const provider = new TracerProvider({
		resource: resourceFromAttributes({ "service.name": "assistant" }),
		spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${url}/v1/traces` }) })],
	})
	const result = streamText({
		model: weatherModel(),
		instructions: "Answer in one sentence.",
		prompt: "What is the weather in Brno?",
		stopWhen: stepCountIs(3),
		tools: {
			weather: tool({
				description: "The weather in a city",
				inputSchema: jsonSchema<{ city: string }>({ type: "object", properties: { city: { type: "string" } }, required: ["city"] }),
				execute: async ({ city }) => ({ city, sky: "sunny" }),
			}),
		},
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

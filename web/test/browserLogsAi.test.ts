import { OpenTelemetry } from "@ai-sdk/otel"
import { context, trace } from "@opentelemetry/api"
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-proto"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs"
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace"
import { generateText } from "ai"
import { MockLanguageModelV4 } from "ai/test"
import { expect, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"
import { attribute, longestPause, openPage, send, violations, watchPauses } from "./browser.ts"

const HOSTILE = `<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>`

/** What a real app does: a request that asks a language model about an image, and a log. */
const exportChat = async (url: string, text: string) => {
	const resource = resourceFromAttributes({ "service.name": "assistant" })
	const spans = new TracerProvider({ resource, spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${url}/v1/traces` }) })] })
	const logs = new LoggerProvider({ resource, processors: [new SimpleLogRecordProcessor({ exporter: new OTLPLogExporter({ url: `${url}/v1/logs` }) })] })
	const root = spans.getTracer("app").startSpan("POST /chat")
	logs.getLogger("app").emit({ severityText: "INFO", body: `asked ${text}`, attributes: { [text]: text }, context: trace.setSpan(context.active(), root) })
	root.end()
	await generateText({
		model: new MockLanguageModelV4({
			provider: "mock-provider",
			modelId: "mock-boat",
			doGenerate: { content: [{ type: "text", text: `Answer: ${text}` }], finishReason: { unified: "stop", raw: undefined }, usage: { inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 2, text: 2, reasoning: 0 } }, warnings: [] },
		}),
		messages: [{ role: "user", content: [{ type: "text", text }, { type: "file", data: new Uint8Array(3000), mediaType: "image/png" }] }],
		telemetry: { functionId: "look", integrations: [new OpenTelemetry({ tracer: spans.getTracer("ai") })] },
	})
	await Promise.all([spans.shutdown(), logs.shutdown()])
}

test("a log and an AI call from real SDKs lead to their span in the trace and back, and stay text", async () => {
	const { url } = await startBotel(temporaryDatabase())
	await exportChat(url, HOSTILE)
	const { page, errors, asked } = await openPage()
	const details = page.getByRole("complementary", { name: "Selected span" })

	await page.goto(url)
	await page.getByRole("link", { name: "Logs" }).click()
	await page.getByRole("button", { name: /details/ }).click()
	await page.getByRole("definition").getByText(HOSTILE, { exact: true }).waitFor()
	await page.getByRole("link", { name: "Trace", exact: true }).click()
	await details.getByRole("heading", { name: "POST /chat" }).waitFor()
	await details.getByText(`asked ${HOSTILE}`).waitFor()
	await page.goBack()
	await page.getByRole("row", { name: `asked ${HOSTILE}` }).waitFor()

	await page.getByRole("link", { name: "AI calls" }).click()
	await page.getByRole("link", { name: "look" }).click()
	const address = page.url()
	await page.getByRole("region", { name: "Prompt" }).getByText(HOSTILE, { exact: true }).waitFor()
	await page.getByRole("region", { name: "Prompt" }).getByText("Image image/png, 3 kB").waitFor()
	await page.getByRole("region", { name: "Response" }).getByText(`Answer: ${HOSTILE}`, { exact: true }).waitFor()
	await page.getByRole("link", { name: "Show in the trace" }).click()
	await details.getByRole("link", { name: "Read the AI call" }).click()
	await page.getByRole("region", { name: "Response" }).waitFor()
	expect(page.url()).toBe(address)
	expect(await page.evaluate(() => [document.querySelectorAll("#app img, #app script").length, "pwned" in window])).toEqual([0, false])
	expect(errors).toEqual([])
	expect(asked.filter((one) => !one.startsWith(url))).toEqual([])
})

/** An agent with a prompt of 500 kB, an image and 200 tool calls. */
const sendLargeCall = async (url: string, lineLength: number) => {
	const sentence = "The river rose again last night and we moved the gangway. "
	const text = `${sentence.repeat(lineLength / sentence.length)}\n`.repeat(500_000 / lineLength)
	const messages = [
		{ role: "user", parts: [{ type: "text", content: text }, { type: "blob", modality: "image", mime_type: "image/png", content: "A".repeat(1_400_000) }, { type: "uri", modality: "image", mime_type: "image/png", uri: "https://images.example/boat.png" }] },
		...Array.from({ length: 200 }, (_, id) => [
			{ role: "assistant", parts: [{ type: "tool_call", id: `${id}`, name: "read_page", arguments: { page: id } }] },
			{ role: "tool", parts: [{ type: "tool_call_response", id: `${id}`, response: text.slice(0, 2000) }] },
		]).flat(),
	]
	const operation = (name: string) => attribute("gen_ai.operation.name", name)
	await send(url, [
		{ id: 1, name: "invoke_agent", attributes: [operation("invoke_agent"), attribute("gen_ai.agent.name", "reader"), attribute("gen_ai.input.messages", JSON.stringify(messages))] },
		...Array.from({ length: 200 }, (_, id) => ({ id: id + 2, parent: 1, name: "execute_tool", attributes: [operation("execute_tool"), attribute("gen_ai.tool.name", `tool ${id}`)] })),
	])
}

test.for([60, 1900, 5000, 500_000])("a prompt of 500 kB in lines of %d characters, images and 200 tool calls stay usable", async (lineLength) => {
	const { url } = await startBotel(temporaryDatabase())
	await sendLargeCall(url, lineLength)
	const { page, asked } = await openPage()
	await watchPauses(page)
	await page.goto(`${url}/ai`)
	await page.getByRole("link", { name: "reader" }).click()

	const prompt = page.getByRole("region", { name: "Prompt" })
	await prompt.getByText("Image image/png, 1.1 MB").waitFor()
	await prompt.getByText("https://images.example/boat.png").waitFor()
	expect(await longestPause(page)).toBeLessThan(1000)
	await prompt.getByText(/^Show \d+,\d+ more characters$/).first().click()
	await page.getByRole("navigation", { name: "Parts of the call" }).getByRole("link", { name: "Tool calls (200)" }).click()
	await page.getByText("180 more tool calls").click()
	await page.getByRole("link", { name: "tool 199" }).click({ trial: true })
	// In the bundled fonts, half a megabyte on one line takes a minute.
	expect(await longestPause(page)).toBeLessThan(2000)
	expect(await page.locator("#app img").count()).toBe(0)
	expect(asked.filter((one) => !one.startsWith(url))).toEqual([])
})

test("logs are found and followed with the keyboard alone", async () => {
	const { url } = await startBotel(temporaryDatabase())
	await send(url, [{ id: 1, name: "GET /cart" }], Array.from({ length: 150 }, (_, index) => ({ span: 1, at: Date.now() - index, body: `boat ${index}` })))
	const { page } = await openPage()
	await page.goto(`${url}/logs`)
	await page.getByText("boat 99", { exact: true }).waitFor()
	await page.getByRole("button", { name: "Load more" }).press("Enter")
	await page.getByText("boat 149", { exact: true }).waitFor()

	await page.getByRole("searchbox").focus()
	await page.keyboard.type("boat 149")
	await page.keyboard.press("Enter")
	await page.getByText("boat 0", { exact: true }).waitFor({ state: "detached" })
	expect(new URL(page.url()).searchParams.get("body")).toBe("boat 149")
	await page.getByRole("button", { name: /details/ }).press("Enter")
	await page.getByText("Trace ID").waitFor()
	await page.keyboard.press("Tab")
	await page.keyboard.press("Enter")
	await page.getByRole("complementary", { name: "Selected span" }).waitFor()
	await page.goBack()
	await page.goBack()
	await page.getByText("boat 0", { exact: true }).waitFor()
	expect(await page.getByRole("searchbox").inputValue()).toBe("")
})

test("a conversation of 200 long messages opens without a pause, and Back leads to where it was read", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const messages = Array.from({ length: 200 }, (_, id) => ({ role: id % 2 ? "assistant" : "user", content: `${id}: ${"The river rose again last night. ".repeat(178)}` }))
	await send(url, [{ id: 1, name: "ai.generateText", attributes: [attribute("ai.prompt.messages", JSON.stringify(messages))] }])
	for (const width of [1440, 390]) {
		const { page } = await openPage({ viewport: { width, height: 800 } })
		await watchPauses(page)
		await page.goto(`${url}/ai/${"1".padStart(16, "0")}`)
		const turns = page.getByRole("region", { name: "Prompt" }).getByRole("listitem")
		await turns.nth(199).waitFor({ state: "attached" })
		expect(await longestPause(page)).toBeLessThan(1000)
		await turns.nth(120).evaluate((turn) => turn.scrollIntoView())
		await page.waitForTimeout(100)
		await page.getByRole("link", { name: "AI calls" }).evaluate((link: HTMLElement) => link.click())
		await page.getByRole("heading", { name: "All services" }).waitFor()
		await page.goBack()
		await expect.poll(() => turns.evaluateAll((all) => all.findIndex((turn) => turn.getBoundingClientRect().bottom > 100))).toBe(120)
	}
})

test("a link to a part of a page takes the focus along", async () => {
	const { url } = await startBotel(temporaryDatabase())
	await sendLargeCall(url, 60)
	const { page } = await openPage()
	const focused = () => page.evaluate(() => document.activeElement?.textContent)
	await page.goto(`${url}/ai/${"1".padStart(16, "0")}`)
	await page.getByRole("link", { name: "Tool calls (200)" }).press("Enter")
	await page.keyboard.press("Tab")
	expect(await focused()).toBe("tool 0")
	await page.goBack()
	await page.getByRole("region", { name: "Prompt" }).waitFor()

	await page.goto(`${url}/docs`)
	await page.getByRole("link", { name: "Get a single trace" }).press("Enter")
	await page.keyboard.press("Tab")
	expect(await focused()).toBe("Trace")
	await page.keyboard.press("Enter")
	await page.keyboard.press("Tab")
	expect(await focused()).toBe("TraceSpan")
})

test("the field shows the text that was searched for, also after Back and a reload", async () => {
	const { url } = await startBotel(temporaryDatabase())
	await send(url, [{ id: 1, name: "GET /cart" }], [{ span: 1, body: "first München" }])
	const { page } = await openPage()
	await page.goto(`${url}/logs`)
	const field = page.getByRole("searchbox")
	for (const word of ["first", "München"]) {
		await field.fill(word)
		await field.press("Enter")
		await page.waitForURL(`**/logs?body=${encodeURIComponent(word)}`)
	}
	await page.getByRole("button", { name: /details/ }).click()
	await page.goBack()
	await page.waitForURL("**/logs?body=first")
	await expect.poll(() => field.inputValue()).toBe("first")
	await page.reload()
	await page.getByRole("button", { name: /details/ }).waitFor()
	expect(await field.inputValue()).toBe("first")
	// What was open when the page was left is open again.
	await page.getByRole("button", { name: /details/ }).click()
	await page.getByRole("link", { name: "Trace", exact: true }).click()
	await page.getByRole("complementary", { name: "Selected span" }).waitFor()
	await page.goBack()
	await page.getByText("Trace ID").waitFor()
})

test("odd names fit at every width, each log names its service, and attributes do not pass for its IDs", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const long = "operation".repeat(27)
	const post = (signal: string, body: unknown) => fetch(`${url}/v1/${signal}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
	await send(url, [{ id: 1, name: "chat", attributes: [attribute("gen_ai.operation.name", long), attribute("gen_ai.agent.name", "look")] }])
	await post("logs", { resourceLogs: [{ resource: { attributes: [attribute("service.name", "harbor")] }, scopeLogs: [{ logRecords: [{ traceId: "1".padStart(32, "0"), spanId: "1".padStart(16, "0"), timeUnixNano: `${BigInt(Date.now()) * 1_000_000n}`, severityText: "L".repeat(240), body: { stringValue: "moored" }, attributes: [attribute("trace ID", "not the trace")] }] }] }] })
	const { page } = await openPage()
	for (const width of [320, 640, 700, 768, 1440]) {
		await page.setViewportSize({ width, height: 800 })
		const isTooWide = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
		await page.goto(`${url}/ai`)
		expect((await page.getByRole("link", { name: "look" }).boundingBox())!.width, `${width}`).toBeGreaterThan(20)
		expect(await isTooWide(), `${width}`).toBe(0)
		await page.goto(`${url}/ai/${"1".padStart(16, "0")}`)
		await page.getByText("moored").waitFor()
		expect(await isTooWide(), `${width}`).toBe(0)
		await page.goto(`${url}/logs`)
		await page.getByRole("table").getByText("harbor", { exact: true }).filter({ visible: true }).waitFor()
		expect(await page.getByRole("link", { name: "Trace", exact: true }).count(), `${width}`).toBe(1)
		expect(await isTooWide(), `${width}`).toBe(0)
	}
	await page.getByRole("button", { name: /details/ }).click()
	await page.getByText("1".padStart(32, "0")).waitFor()
	await page.getByText("not the trace").waitFor()
})

test("one call does not pass on what was unfolded or how far it was read", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const prompt = attribute("ai.prompt", "a line of text\n".repeat(2000))
	await send(url, [{ id: 1, name: "ai.generateText", attributes: [prompt, attribute("ai.telemetry.functionId", "first")] }, { id: 2, name: "ai.generateText", attributes: [prompt, attribute("ai.telemetry.functionId", "second")] }])
	const { page } = await openPage()
	await page.goto(`${url}/ai`)
	await page.getByRole("link", { name: "first" }).click()
	await page.getByText(/more characters$/).click()
	await page.evaluate(() => window.scrollTo(0, 9000))
	await page.getByRole("link", { name: "AI calls" }).press("Enter")
	await page.getByRole("link", { name: "second" }).click()
	await page.getByRole("heading", { name: "second" }).waitFor()
	expect(await page.locator("details[open]").count()).toBe(0)
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
})

test.for([["light", 1440], ["dark", 320]] as const)("axe finds no problem on the pages of logs and AI calls in %s, and %d px are enough", async ([colorScheme, width]) => {
	const { url } = await startBotel(temporaryDatabase())
	await exportChat(url, "https://a.example/" + "long".repeat(50))
	const { page } = await openPage({ colorScheme, viewport: { width, height: 800 } })
	const check = async () => {
		expect(await violations(page)).toEqual([])
		expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
	}
	await page.goto(`${url}/logs`)
	await page.getByRole("button", { name: /details/ }).click()
	await check()
	await page.goto(`${url}/ai`)
	await page.getByRole("link", { name: "look" }).waitFor()
	await check()
	await page.getByRole("link", { name: "look" }).click()
	await page.getByRole("region", { name: "Response" }).waitFor()
	await check()
	for (const path of ["/logs?body=nothing", "/ai?model=nothing", "/ai/unknown"]) {
		await page.goto(`${url}${path}`)
		await page.getByRole("heading", { name: /match|does not have/ }).waitFor()
		await check()
	}
})

import { expect, test } from "vitest"
import { messagesOf, Part, previewOf } from "../src/messages.ts"

const png = "iVBORw0KGgo".padEnd(4000, "A")
const image = Part.File({ kind: "Image", mediaType: "image/png", name: null, bytes: 3000, url: null })
const conversation = [
	{ role: "system", parts: [Part.Text({ text: "Be brief." })] },
	{ role: "user", parts: [Part.Text({ text: "What is this?" }), image] },
	{ role: "assistant", parts: [Part.Reasoning({ text: "A tool knows." }), Part.ToolCall({ name: "look", input: `{\n  "zoom": 2\n}` })] },
	{ role: "tool", parts: [Part.ToolResult({ name: "look", isError: false, parts: [Part.Text({ text: `{\n  "it": "a boat"\n}` })] })] },
]

test.for([
	["version 4", [
		{ role: "system", content: "Be brief." },
		{ role: "user", content: [{ type: "text", text: "What is this?" }, { type: "image", image: png, mimeType: "image/png" }] },
		{ role: "assistant", content: [{ type: "reasoning", text: "A tool knows." }, { type: "tool-call", toolCallId: "1", toolName: "look", args: { zoom: 2 } }] },
		{ role: "tool", content: [{ type: "tool-result", toolCallId: "1", toolName: "look", result: { it: "a boat" } }] },
	]],
	["versions 5 and 6", [
		{ role: "system", content: "Be brief." },
		{ role: "user", content: [{ type: "text", text: "What is this?" }, { type: "file", data: png, mediaType: "image/png" }] },
		{ role: "assistant", content: [{ type: "reasoning", text: "A tool knows." }, { type: "tool-call", toolCallId: "1", toolName: "look", input: { zoom: 2 } }] },
		{ role: "tool", content: [{ type: "tool-result", toolCallId: "1", toolName: "look", output: { type: "json", value: { it: "a boat" } } }] },
	]],
	["version 7", [
		{ role: "system", parts: [{ type: "text", content: "Be brief." }] },
		{ role: "user", parts: [{ type: "text", content: "What is this?" }, { type: "blob", modality: "image", mime_type: "image/png", content: png }] },
		{ role: "assistant", parts: [{ type: "reasoning", content: "A tool knows." }, { type: "tool_call", id: "1", name: "look", arguments: { zoom: 2 } }] },
		{ role: "tool", parts: [{ type: "tool_call_response", id: "1", response: { it: "a boat" } }] },
	]],
] as const)("messages of AI SDK %s become the same conversation", ([, prompt]) => {
	expect(messagesOf(prompt)).toEqual(conversation)
})

test("an answer belongs to the last call before it that has its ID", () => {
	const call = (name: string) => ({ role: "assistant", parts: [{ type: "tool_call", id: "0", name, arguments: {} }] })
	const answer = { role: "tool", parts: [{ type: "tool_call_response", id: "0", response: "ok" }] }
	const names = messagesOf([answer, call("read"), answer, call("list"), answer]).flatMap(({ parts }) => parts.flatMap((part) => (part._tag === "ToolResult" ? [part.name] : [])))
	expect(names).toEqual([null, "read", "list"])
})

test("the prompt of the outer call holds instructions, a text and messages side by side", () => {
	const user = (text: string) => ({ role: "user", parts: [Part.Text({ text })] })
	const system = { role: "system", parts: [Part.Text({ text: "Be brief." })] }
	expect(messagesOf({ system: "Be brief.", prompt: "Hi" })).toEqual([system, user("Hi")])
	expect(messagesOf({ system: [{ role: "system", content: "Be brief." }], messages: [{ role: "user", content: "Hi" }] })).toEqual([system, user("Hi")])
	// What Botel makes of instructions beside a prompt that is no JSON.
	expect(messagesOf([{ role: "system", parts: [{ type: "text", content: "Be brief." }] }, "Hi"])).toEqual([system, user("Hi")])
	expect(messagesOf("Hi")).toEqual([user("Hi")])
})

test("a file shows its type and size, or its address, in every form", () => {
	const fileIn = (part: unknown) => messagesOf([{ role: "user", content: [part] }])[0]!.parts[0]
	for (const part of [
		{ type: "image", image: `data:image/png;base64,${png}` },
		{ type: "file", mediaType: "image/png", data: { type: "data", data: png } },
		{ type: "image", mimeType: "image/png", image: Object.fromEntries(Array.from({ length: 3000 }, (_, index) => [index, 1])) },
	]) expect(fileIn(part)).toEqual(image)
	expect(fileIn({ type: "uri", modality: "image", mime_type: null, uri: "https://a.example/b.png" })).toMatchObject({ kind: "Image", bytes: null, url: "https://a.example/b.png" })
	// Version 7 calls every file without another modality an image.
	expect(fileIn({ type: "blob", modality: "image", mime_type: "application/pdf", content: png })).toMatchObject({ kind: "File", mediaType: "application/pdf" })
})

test("files in texts and in the answers of tools are not shown as base64", () => {
	const messages = messagesOf([
		{ role: "user", content: `![boat](data:image/png;base64,${png})` },
		{ role: "tool", content: [
			{ type: "tool-result", toolName: "shot", output: { type: "content", value: [{ type: "text", text: "done" }, { type: "media", data: png, mediaType: "image/png" }] } },
			{ type: "tool-result", toolName: "mcp", result: { content: [{ type: "image", data: png, mimeType: "image/png" }], isError: true } },
			{ type: "tool-result", toolName: "raw", result: { screenshot: png } },
		] },
	])
	expect(JSON.stringify(messages)).not.toContain("AAAA")
	expect(messages[0]!.parts).toEqual([Part.Text({ text: "![boat]([image/png, 3 kB])" })])
	expect(messages[1]!.parts).toMatchObject([{ parts: [{ text: "done" }, image] }, { isError: true, parts: [image] }, { parts: [{ text: expect.stringContaining("[base64, 3 kB]") }] }])
})

test("a prompt in any other form is shown as it is", () => {
	expect(messagesOf(null)).toEqual([])
	expect(messagesOf([])).toEqual([])
	for (const odd of [7, { a: 1 }, [null], [[1]], [{ role: 1 }], [{ role: "user" }], [{ role: "user", content: 7 }], [{ role: "user", content: [null, 7, {}, { type: "text" }, { type: "tool-result" }, { type: "image" }, { type: "tool-call", input: "{" }] }], { messages: 7 }]) {
		expect(() => messagesOf(odd)).not.toThrow()
	}
	expect(messagesOf([{ role: "user", content: [{ type: "approval", approved: true }] }])[0]!.parts).toEqual([Part.Other({ type: "approval", text: `{\n  "approved": true\n}` })])
})

test("what is not understood is shown as it is, and nothing disappears", () => {
	const answers = (output: unknown) => ({ role: "tool", content: [{ type: "tool-result", toolCallId: "1", toolName: "read", output }] })
	const shown = (message: unknown) => JSON.stringify(messagesOf([message]))
	for (const [message, ...words] of [
		[answers({ type: "file", path: "src/a.ts", content: "export const a" }), "src/a.ts", "export const a"],
		[answers([{ type: "file", path: "src/a.ts", size: 18 }, { type: "file", path: "src/b.ts", size: 19 }]), "src/a.ts", "18", "src/b.ts", "19"],
		[answers({ title: "Bugs", total: 7, content: [{ type: "bug", id: 42 }] }), "Bugs", "7", "bug", "42"],
		[answers({ content: [{ type: "text", text: "Sunny" }], structuredContent: { degrees: 21 } }), "Sunny", "degrees", "21"],
		[answers({ type: "text", value: "found", line: 33 }), "found", "33"],
		[answers([{ type: "text", text: "found", file: "a.ts" }]), "found", "a.ts"],
		[answers({ type: "image", path: "cat.png", url: "/files/cat" }), "cat.png", "/files/cat"],
		[{ role: "assistant", content: null, tool_calls: [{ id: "1", function: { name: "weather", arguments: "{}" } }] }, "tool_calls", "weather"],
		[{ role: "assistant", content: "Hi", refusal: "No" }, "Hi", "No"],
		[{ role: "user", content: [{ type: "file", mediaType: "text/plain", data: { type: "reference", reference: { openai: "file-7" } } }] }, "file-7"],
		[{ role: "user", content: [{ type: "tool-call", toolName: "a", input: 1, title: "Look" }] }, "Look"],
		[{ messages: [{ role: "user", content: "Hi" }], topic: "boats" }, "boats"],
	] as const) for (const word of words) expect(shown(message), word).toContain(word)
	expect(JSON.stringify(messagesOf({ prompt: "Hi", topic: "boats" }))).toMatch(/Hi.*boats/)
	// Nor does a message without anything in it.
	expect(messagesOf([{ role: "assistant", content: null }])).toEqual([{ role: "assistant", parts: [] }])
	// What the SDK adds for a provider says nothing about the conversation.
	expect(messagesOf([{ role: "user", content: [{ type: "text", text: "Hi", providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } }] }])).toEqual([{ role: "user", parts: [Part.Text({ text: "Hi" })] }])
})

test("a preview shows the words of a prompt, wherever it is cut", () => {
	const words = `Say "hi" to\nJosé 👋 \\o/`
	const prompt = JSON.stringify([{ role: "user", content: [{ type: "text", text: words }] }])
	expect(previewOf(prompt)).toBe(words)
	expect(previewOf("Just a text")).toBe("Just a text")
	const start = prompt.indexOf("Say")
	for (let cut = start; cut < prompt.length; cut++) {
		const preview = previewOf(`${prompt.slice(0, cut)}...`)
		expect(preview.startsWith("[") || words.startsWith(preview.replace(/\.\.\.$/, ""))).toBe(true)
	}
})

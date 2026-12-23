import { Data, Predicate } from "effect"

/** One piece of a message to or from a language model. */
export type Part = Data.TaggedEnum<{
	Text: { readonly text: string }
	Reasoning: { readonly text: string }
	ToolCall: { readonly name: string; readonly input: string }
	/** `name` is null if the call that it answers is not in the prompt. */
	ToolResult: { readonly name: string | null; readonly isError: boolean; readonly parts: ReadonlyArray<Part> }
	/** An image or another file. Only what it is, never the file itself. */
	File: { readonly kind: string; readonly mediaType: string | null; readonly name: string | null; readonly bytes: number | null; readonly url: string | null }
	Other: { readonly type: string; readonly text: string }
}>
export const Part = Data.taggedEnum<Part>()

export interface Message {
	readonly role: string
	readonly parts: ReadonlyArray<Part>
}

type Fields = { readonly [key: PropertyKey]: unknown }

/** The first text among some fields, because versions of the AI SDK name them differently. */
const textIn = (fields: Fields, ...keys: ReadonlyArray<string>) => keys.map((key) => fields[key]).find(Predicate.isString)

/** Files inside a text, such as an image in Markdown, would fill the page with base64. */
const withoutFiles = (text: string) =>
	text.replace(/data:([\w./+-]{1,100});base64,[\w+/=-]{100,}/g, (file, mediaType: string) => `[${mediaType}, ${formatBytes(bytesOf(file.slice(file.indexOf(",") + 1)))}]`)

const pretty = (value: unknown): string => {
	if (Predicate.isString(value)) {
		// Some providers send the arguments of a tool as text.
		if (/^\s*[[{]/.test(value)) {
			try {
				return pretty(JSON.parse(value))
			} catch {}
		}
		return withoutFiles(value)
	}
	const shorten = (_key: string, field: unknown) =>
		!Predicate.isString(field) ? field : /^[\w+/=-]{1000,}$/.test(field) ? `[base64, ${formatBytes(bytesOf(field))}]` : withoutFiles(field)
	return JSON.stringify(value, shorten, 2) ?? ""
}

/** The size of a file from its base64. */
const bytesOf = (base64: string) => Math.floor((base64.length - (/=*$/.exec(base64.slice(-2))?.[0].length ?? 0)) * 0.75)

export const formatBytes = (bytes: number) => (bytes < 1000 ? `${bytes} B` : bytes < 1_000_000 ? `${Math.round(bytes / 1000)} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`)

const FILE_TYPES = new Set(["image", "file", "reasoning-file", "blob", "uri", "image-data", "image-url", "file-data", "file-url", "media", "audio", "video"])

const KINDS = new Map([["image", "Image"], ["audio", "Audio"], ["video", "Video"]])

/** Where the data of a file is: an address, base64, or bytes that JavaScript wrote as an array or as `{"0":137,"1":80}`. */
const sourceOf = (data: unknown): { readonly bytes: number | null; readonly url: string | null; readonly mediaType?: string } => {
	if (Predicate.isString(data)) {
		const embedded = /^data:([^;,]{1,100})[^,]{0,100},/.exec(data)
		if (embedded) return { bytes: bytesOf(data.slice(embedded[0].length)), url: null, mediaType: embedded[1]! }
		return /^[a-z][a-z0-9+.-]*:\/\//i.test(data) ? { bytes: null, url: data } : { bytes: bytesOf(data), url: null }
	}
	if (Array.isArray(data)) return { bytes: data.length, url: null }
	if (Predicate.isObject(data) && "0" in data) return { bytes: Object.keys(data).length, url: null }
	return { bytes: null, url: null }
}

const fileOf = (part: Fields): Part => {
	const data = [part.image, part.data, part.content, part.uri, part.url].find((value) => value !== undefined && value !== null)
	// Version 7 also has `{ type: "data", data }` and `{ type: "url", url }`.
	const source = sourceOf(Predicate.isObject(data) ? (data.data ?? data.url ?? data) : data)
	const mediaType = textIn(part, "mediaType", "mimeType", "mime_type") ?? source.mediaType ?? null
	// The SDK also calls a PDF an image, so its type comes first.
	const kind = (mediaType ?? `${textIn(part, "modality") ?? part.type}/`).split(/[/-]/)[0]!.toLowerCase()
	return Part.File({
		kind: KINDS.get(kind) ?? "File",
		mediaType,
		name: textIn(part, "filename", "name") ?? null,
		bytes: source.bytes,
		url: source.url,
	})
}

const isPart = (value: unknown): value is Fields => Predicate.isObject(value) && Predicate.isString(value.type)

/** What a tool answered. Versions 5 and 6 say what kind of value it is, and MCP servers send a list of parts. */
const resultOf = (output: unknown): { readonly isError: boolean; readonly parts: ReadonlyArray<Part> } => {
	const { type } = Predicate.isObject(output) ? output : {}
	const isTyped = Predicate.isObject(output) && "value" in output && Predicate.isString(type) && /^(error-)?(text|json)$|^content$/.test(type)
	const value = isTyped ? output.value : output
	const list = Predicate.isObject(value) ? value.content : value
	const isError = (isTyped && `${type}`.startsWith("error")) || (Predicate.isObject(value) && value.isError === true)
	if (Array.isArray(list) && list.length > 0 && list.every(isPart)) return { isError, parts: list.map((part) => partOf(part, new Map())) }
	if (isPart(value) && FILE_TYPES.has(`${value.type}`)) return { isError, parts: [fileOf(value)] }
	return { isError, parts: value === undefined || value === null || value === "" ? [] : [Part.Text({ text: pretty(value) })] }
}

/** The versions 4 to 6 of the AI SDK write `text`, `toolCallId` and `input` or `args`, version 7 `content`, `id` and `arguments`. */
const partOf = (part: unknown, toolNames: ReadonlyMap<unknown, string>): Part => {
	if (Predicate.isString(part)) return Part.Text({ text: withoutFiles(part) })
	if (!isPart(part)) return Part.Other({ type: "unknown", text: pretty(part) })
	const text = textIn(part, "text", "content")
	switch (part.type) {
		case "text":
			if (text !== undefined) return Part.Text({ text: withoutFiles(text) })
			break
		case "reasoning":
			if (text !== undefined) return Part.Reasoning({ text: withoutFiles(text) })
			break
		case "tool-call":
		case "tool_call":
			return Part.ToolCall({ name: nameOf(part) ?? "a tool", input: pretty(part.input ?? part.args ?? part.arguments ?? "") })
		case "tool-result":
		case "tool_call_response": {
			const { isError, parts } = resultOf(part.output ?? part.result ?? part.response)
			return Part.ToolResult({ name: nameOf(part) ?? toolNames.get(idOf(part)) ?? null, isError: isError || part.isError === true, parts })
		}
	}
	if (FILE_TYPES.has(`${part.type}`)) return fileOf(part)
	const { type, ...rest } = part
	return Part.Other({ type: `${type}`, text: pretty(rest) })
}
const nameOf = (part: Fields) => textIn(part, "toolName", "name")
const idOf = (part: Fields) => part.toolCallId ?? part.id

/** `system` and `prompt` can be a text, one message or several. */
const spread = (role: string, value: unknown): ReadonlyArray<unknown> =>
	value === undefined || value === null ? [] : Array.isArray(value) ? value : Predicate.isString(value) ? [{ role, content: value }] : [value]

/** The messages in what was sent to a model, in any form that an AI SDK gives them. What isn't a message is shown as it is. */
export const messagesOf = (prompt: unknown): ReadonlyArray<Message> => {
	const isBundle = Predicate.isObject(prompt) && !("role" in prompt) && ["system", "prompt", "messages"].some((key) => key in prompt)
	const list = isBundle ? [...spread("system", prompt.system), ...spread("user", prompt.prompt), ...spread("user", prompt.messages)] : spread("user", prompt)
	const messages = list.map((message) => {
		if (!Predicate.isObject(message)) return { role: "user", parts: [message] }
		if (!Predicate.isString(message.role)) return { role: "unknown", parts: [message] }
		const content = message.parts ?? message.content ?? []
		return { role: message.role, parts: Array.isArray(content) ? content : [content] }
	})
	const toolNames = new Map<unknown, string>()
	for (const part of messages.flatMap(({ parts }) => parts)) {
		const name = isPart(part) ? nameOf(part) : undefined
		if (name !== undefined && isPart(part)) toolNames.set(idOf(part), name)
	}
	return messages.map(({ role, parts }) => ({ role, parts: parts.map((part) => partOf(part, toolNames)) })).filter(({ parts }) => parts.some((part) => part._tag !== "Text" || part.text !== ""))
}

/** The words in the preview of a prompt, which is the beginning of its JSON and cut anywhere. */
export const previewOf = (preview: string): string => {
	if (!/^\s*[[{]/.test(preview)) return preview
	const texts = [...preview.matchAll(/"(?:text|content|system|prompt)":"((?:[^"\\]|\\.)*)/g)].map(([, text]) => text!)
	try {
		return texts.length === 0 ? preview : texts.map((text) => JSON.parse(`"${text}"`) as string).join(" ")
	} catch {
		return preview
	}
}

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

/** The first of some fields that has a text, because versions of the AI SDK name them differently. */
const textKey = (fields: Fields, ...keys: ReadonlyArray<string>) => keys.find((key) => Predicate.isString(fields[key]))
const textIn = (fields: Fields, ...keys: ReadonlyArray<string>) => keys.map((key) => fields[key]).find(Predicate.isString)

/** The first of some fields that has any value. */
const keyIn = (fields: Fields, ...keys: ReadonlyArray<string>) => keys.find((key) => Predicate.isNotNullish(fields[key]))

/** The names of fields that say nothing about the conversation, only how a provider treats it. */
const METADATA = ["type", "providerOptions", "providerMetadata", "experimental_providerMetadata"]

/** The fields that were not read, as one more part, so that nothing disappears. */
const unread = (fields: Fields, ...read: ReadonlyArray<string | undefined>): ReadonlyArray<Part> => {
	const rest = Object.entries(fields).filter(([key, value]) => Predicate.isNotNullish(value) && !read.includes(key) && !METADATA.includes(key))
	return rest.length === 0 ? [] : [Part.Other({ type: "Other fields", text: pretty(Object.fromEntries(rest)) })]
}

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
const sourceOf = (data: unknown, key: string | undefined): { readonly bytes: number | null; readonly url: string | null; readonly mediaType?: string } | undefined => {
	if (Predicate.isString(data)) {
		const embedded = /^data:([^;,]{1,100})[^,]{0,100},/.exec(data)
		if (embedded) return { bytes: bytesOf(data.slice(embedded[0].length)), url: null, mediaType: embedded[1]! }
		return key === "uri" || key === "url" || /^[a-z][a-z0-9+.-]*:\/\//i.test(data) ? { bytes: null, url: data } : /^[\w+/=\r\n-]*$/.test(data) ? { bytes: bytesOf(data), url: null } : undefined
	}
	if (Array.isArray(data)) return { bytes: data.length, url: null }
	if (Predicate.isObject(data) && "0" in data) return { bytes: Object.keys(data).length, url: null }
}

/** Nothing if the part doesn't say where the file is. A tool can call anything a file, such as a line of a directory. */
const fileOf = (part: Fields): ReadonlyArray<Part> | undefined => {
	const key = keyIn(part, "image", "data", ...(part.type === "blob" ? ["content"] : []), "uri", "url")
	const data = key === undefined ? undefined : part[key]
	// Version 7 also has `{ type: "data", data }` and `{ type: "url", url }`.
	const source = sourceOf(Predicate.isObject(data) ? (data.data ?? data.url ?? data) : data, key)
	if (source === undefined) return undefined
	const mediaType = textIn(part, "mediaType", "mimeType", "mime_type") ?? source.mediaType ?? null
	// The SDK also calls a PDF an image, so its type comes first.
	const kind = (mediaType ?? `${textIn(part, "modality") ?? part.type}/`).split(/[/-]/)[0]!.toLowerCase()
	const file = Part.File({
		kind: KINDS.get(kind) ?? "File",
		mediaType,
		name: textIn(part, "filename", "name") ?? null,
		bytes: source.bytes,
		url: source.url,
	})
	return [file, ...unread(part, key, "mediaType", "mimeType", "mime_type", "modality", textKey(part, "filename", "name"))]
}

const isPart = (value: unknown): value is Fields => Predicate.isObject(value) && Predicate.isString(value.type)

/** Whether an object has no fields but these. */
const hasOnly = (value: Fields, ...keys: ReadonlyArray<string>) => Object.keys(value).every((key) => keys.includes(key))

/** What a tool answered. Versions 5 and 6 say what kind of value it is, and MCP servers send a list of parts. */
const resultOf = (output: unknown): { readonly isError: boolean; readonly parts: ReadonlyArray<Part> } => {
	const type = isPart(output) && "value" in output && hasOnly(output, "value", ...METADATA) ? `${output.type}` : ""
	const isTyped = /^(error-)?(text|json)$|^content$/.test(type)
	const value = isTyped && Predicate.isObject(output) ? output.value : output
	const isError = type.startsWith("error-") || (Predicate.isObject(value) && value.isError === true)
	const list = Predicate.isObject(value) && hasOnly(value, "content", "isError") ? value.content : value
	if (Array.isArray(list) && list.length > 0 && list.every(isPart)) return { isError, parts: list.flatMap((part) => partsOf(part, new Map())) }
	const file = isPart(value) && FILE_TYPES.has(`${value.type}`) ? fileOf(value) : undefined
	if (file !== undefined) return { isError, parts: file }
	return { isError, parts: Predicate.isNullish(value) || value === "" ? [] : [Part.Text({ text: pretty(value) })] }
}

/** The versions 4 to 6 of the AI SDK write `text`, `toolCallId` and `input` or `args`, version 7 `content`, `id` and `arguments`. */
const partsOf = (part: unknown, toolNames: ReadonlyMap<unknown, string | undefined>): ReadonlyArray<Part> => {
	if (Predicate.isString(part)) return part === "" ? [] : [Part.Text({ text: withoutFiles(part) })]
	if (!isPart(part)) return [Part.Other({ type: "unknown", text: pretty(part) })]
	const key = textKey(part, "text", "content")
	const nameKey = textKey(part, "toolName", "name")
	const ids = ["toolCallId", "id"]
	switch (part.type) {
		case "text":
		case "reasoning": {
			if (key === undefined) break
			const text = withoutFiles(`${part[key]}`)
			return [...(text === "" ? [] : [part.type === "text" ? Part.Text({ text }) : Part.Reasoning({ text })]), ...unread(part, key)]
		}
		case "tool-call":
		case "tool_call": {
			const input = keyIn(part, "input", "args", "arguments")
			return [Part.ToolCall({ name: nameOf(part) ?? "a tool", input: input === undefined ? "" : pretty(part[input]) }), ...unread(part, input, nameKey, ...ids)]
		}
		case "tool-result":
		case "tool_call_response": {
			const output = keyIn(part, "output", "result", "response")
			const { isError, parts } = resultOf(output === undefined ? undefined : part[output])
			return [
				Part.ToolResult({ name: nameOf(part) ?? toolNames.get(idOf(part)) ?? null, isError: isError || part.isError === true, parts }),
				...unread(part, output, nameKey, "isError", ...ids),
			]
		}
	}
	const file = FILE_TYPES.has(`${part.type}`) ? fileOf(part) : undefined
	const { type, ...rest } = part
	return file ?? [Part.Other({ type: `${type}`, text: pretty(rest) })]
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
		if (!Predicate.isObject(message)) return { role: "user", content: [message], rest: [] }
		if (!Predicate.isString(message.role)) return { role: "unknown", content: [message], rest: [] }
		const key = keyIn(message, "parts", "content")
		const content = key === undefined ? [] : message[key]
		return { role: message.role, content: Array.isArray(content) ? content : [content], rest: unread(message, "role", key) }
	})
	if (isBundle) {
		const rest = unread(prompt, "system", "prompt", "messages")
		if (rest.length > 0) messages.push({ role: "unknown", content: [], rest })
	}
	// The last call with each ID, because a model can use one again.
	const toolNames = new Map<unknown, string | undefined>()
	return messages.map(({ role, content, rest }) => ({
		role,
		parts: [
			...content.flatMap((part) => {
				if (isPart(part) && (part.type === "tool-call" || part.type === "tool_call") && idOf(part) !== undefined) toolNames.set(idOf(part), nameOf(part))
				return partsOf(part, toolNames)
			}),
			...rest,
		],
	}))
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

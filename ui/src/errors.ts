import { Predicate } from "effect"

/** A key and its value as text. */
export type Entry = readonly [key: string, value: string]

/** The most frames, breadcrumbs or entries that a page shows. One event can have a million. */
const LIMIT = 1000

/** What a page shows of a list, and how many others there are. */
export interface Limited<A> {
	readonly items: ReadonlyArray<A>
	readonly missing: number
}

export interface SourceLine {
	readonly number: number | null
	/** The place that failed is between the two. Only the line that failed has it, if the SDK sent the column. */
	readonly text: string
	readonly failed?: readonly [at: string, after: string]
}

export interface Frame {
	/** The function, or the address in memory of a crash. */
	readonly name: string | null
	/** The file with its line and column, or the library of an address. */
	readonly place: string
	readonly isApp: boolean
	readonly source: ReadonlyArray<SourceLine>
	/** How many lines around it there are besides. */
	readonly missingLines: number
	/** The index in `source` of the line that failed. */
	readonly failedLine: number
	readonly variables: Limited<Entry>
}

export interface Exception {
	/** A message has none. */
	readonly type: string | null
	readonly value: string | null
	/** Whether it caused another one or is part of it, and the type of that. */
	readonly relation: { readonly kind: "Cause of" | "Part of"; readonly type: string } | null
	/** From where it was thrown outwards, in runs of the application and of libraries. */
	readonly runs: ReadonlyArray<{ readonly isApp: boolean; readonly frames: ReadonlyArray<Frame> }>
	/** How many frames there are besides, the furthest from where it was thrown. */
	readonly missing: number
	/** The names of fields that frames have besides. */
	readonly frameFields: ReadonlyArray<string>
	/** Every other field, such as `mechanism.type`. */
	readonly others: Limited<Entry>
}

export interface Breadcrumb {
	readonly time: Date | null
	readonly category: string
	readonly level: string | null
	readonly message: string | null
	/** Its data, and every other field. */
	readonly data: Limited<Entry>
}

type Fields = { readonly [key: PropertyKey]: unknown }

const fieldsOf = (value: unknown): Fields => (Predicate.isObject(value) ? value : {})
const textIn = (fields: Fields, ...keys: ReadonlyArray<string>) => keys.map((key) => fields[key]).find((value) => Predicate.isString(value) && value !== "") as string | undefined
const numberIn = (fields: Fields, key: string) => (Predicate.isNumber(fields[key]) ? fields[key] : null)

/** SDKs send some lists by themselves and some in an object. */
const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : Array.isArray(fieldsOf(value).values) ? (fieldsOf(value).values as ReadonlyArray<unknown>) : [])

/** JavaScript rounds long integers while it reads them, such as the ID of a user. */
const exact = (_key: string, value: unknown) => (Predicate.isNumber(value) && !Number.isSafeInteger(value) && (Number.isInteger(value) || !Number.isFinite(value)) ? `${value} (rounded, the JSON has the exact number)` : value)

const textOf = (value: unknown): string => {
	const read = exact("", value)
	return Predicate.isString(read) ? read : (JSON.stringify(read, exact, 2) ?? "")
}

/** The fields that have something in them and aren't in `read`. */
const unread = (fields: Fields, ...read: ReadonlyArray<string>) => Object.fromEntries(Object.entries(fields).filter(([key, value]) => Predicate.isNotNullish(value) && !read.includes(key)))

/** The fields of an object, or pairs such as tags and headers can be. Anything else is one entry with this name. */
export const entriesOf = (value: unknown, name: string): Limited<Entry> => {
	if (Predicate.isNullish(value)) return { items: [], missing: 0 }
	const isPairs = Array.isArray(value) && value.length > 0 && value.every((pair) => Array.isArray(pair) && pair.length === 2)
	const all = isPairs ? (value as ReadonlyArray<readonly [unknown, unknown]>) : Predicate.isObject(value) && !Array.isArray(value) ? Object.entries(value) : [[name, value] as const]
	return { items: all.slice(0, LIMIT).map(([key, value]) => [textOf(key), textOf(value)]), missing: Math.max(0, all.length - LIMIT) }
}

/** The same, but with the fields of the objects in it, such as `headers.accept` and `os.name`. */
export const flatEntriesOf = (value: unknown, name: string): Limited<Entry> => {
	if (!Predicate.isObject(value) || Array.isArray(value)) return entriesOf(value, name)
	const items: Array<Entry> = []
	let count = 0
	for (const [key, field] of Object.entries(value)) {
		const inner = Predicate.isObject(field) || (Array.isArray(field) && Array.isArray(field[0])) ? entriesOf(field, "") : { items: [], missing: 0 }
		const entries: ReadonlyArray<Entry> = inner.items.length === 0 ? [[key, textOf(field)]] : inner.items.map(([name, text]) => [name === "" ? key : `${key}.${name}`, text])
		items.push(...entries.slice(0, LIMIT - items.length))
		count += entries.length + inner.missing
	}
	return { items, missing: count - items.length }
}

/** A line of minified code can have a megabyte. */
const LINE = 300
/** The lines that are shown before the one that failed, and after it. */
const LINES = 10

const cutLine = (line: unknown) => {
	const text = textOf(line)
	return text.length > LINE ? `${text.slice(0, LINE)}…` : text
}

/** The line that failed, or its part around the column if it is long, with the name at the column by itself. */
const failedLine = (line: string, column: number | null): Omit<SourceLine, "number"> => {
	const at = column === null ? -1 : column - 1
	if (at < 0 || at >= line.length) return { text: cutLine(line) }
	const start = line.length > LINE ? Math.max(0, at - LINE / 2) : 0
	const end = line.length > LINE ? start + LINE : line.length
	const name = /^\.?[\w$]+/.exec(line.slice(at, end))?.[0] ?? line[at]!
	return {
		text: `${start > 0 ? "…" : ""}${line.slice(start, at)}`,
		failed: [name, `${line.slice(at + name.length, end)}${end < line.length ? "…" : ""}`],
	}
}

const frameOf = (value: unknown, isApp: boolean): Frame => {
	const frame = fieldsOf(value)
	const file = textIn(frame, "filename", "abs_path", "module")
	const line = numberIn(frame, "lineno")
	const column = numberIn(frame, "colno")
	const name = textIn(frame, "function")
	const address = textIn(frame, "instruction_addr")
	const allBefore = Array.isArray(frame.pre_context) ? frame.pre_context : []
	const allAfter = Array.isArray(frame.post_context) ? frame.post_context : []
	const before = allBefore.slice(-LINES)
	const after = allAfter.slice(0, LINES)
	const failed = textIn(frame, "context_line")
	return {
		name: name === undefined || name === "?" || name === "<anonymous>" ? (file === undefined ? (address ?? null) : null) : name,
		place: file === undefined ? (textIn(frame, "package") ?? "") : [file, line, column].filter((part) => part !== null).join(":"),
		isApp,
		source: failed === undefined ? [] : [
			...before.map((text, index) => ({ number: line === null ? null : line - before.length + index, text: cutLine(text) })),
			{ number: line, ...failedLine(failed, column) },
			...after.map((text, index) => ({ number: line === null ? null : line + 1 + index, text: cutLine(text) })),
		],
		missingLines: allBefore.length - before.length + allAfter.length - after.length,
		failedLine: before.length,
		variables: entriesOf(frame.vars, "variables"),
	}
}

/** Whether a frame is of the application, or nothing if the SDK doesn't say so. The server groups errors by the same rule. */
const isApp = (value: unknown): boolean | undefined => {
	const { filename, in_app } = fieldsOf(value)
	return Predicate.isString(filename) && filename.includes("/node_modules/") ? false : Predicate.isBoolean(in_app) ? in_app : undefined
}

const framesIn = (value: unknown): ReadonlyArray<unknown> => {
	const { frames } = fieldsOf(fieldsOf(value).stacktrace)
	return Array.isArray(frames) ? frames : []
}

/** The stack of the thread that crashed, or of the current one. That is where Python has the stack of a message. */
const threadFrames = (event: Fields): ReadonlyArray<unknown> => {
	const threads = listOf(event.threads).map(fieldsOf)
	const thread = threads.find(({ crashed }) => crashed === true) ?? threads.find(({ current }) => current === true)
	return thread === undefined ? framesIn(event) : framesIn(thread)
}

/** What a page shows of a frame. The others are the same in most frames, such as the path from the root of the disk. */
const FRAME = ["filename", "function", "lineno", "colno", "in_app", "pre_context", "context_line", "post_context", "vars"]

const unreadOf = (value: unknown): ReadonlyArray<string> => {
	const frame = fieldsOf(value)
	const place = textIn(frame, "filename") !== undefined ? [] : textIn(frame, "abs_path") !== undefined ? ["abs_path"] : textIn(frame, "module") !== undefined ? ["module"] : ["package", ...(textIn(frame, "function") === undefined ? ["instruction_addr"] : [])]
	return Object.keys(unread(frame, ...FRAME, ...place))
}

const runsOf = (frames: ReadonlyArray<unknown>): Pick<Exception, "runs" | "missing" | "frameFields"> => {
	const needsApp = frames.some((frame) => isApp(frame) === true)
	const runs: Array<{ isApp: boolean; frames: Array<Frame> }> = []
	for (const frame of frames.slice(-LIMIT).reverse()) {
		const read = frameOf(frame, isApp(frame) ?? !needsApp)
		const last = runs.at(-1)
		if (last?.isApp === read.isApp) last.frames.push(read)
		else runs.push({ isApp: read.isApp, frames: [read] })
	}
	return { runs, missing: Math.max(0, frames.length - LIMIT), frameFields: [...new Set(frames.slice(-LIMIT).flatMap(unreadOf))] }
}

/** The most exceptions of an event. A cause has a cause, but not a hundred. */
const EXCEPTIONS = 50

/** The exceptions of an event, the one that was reported first and then what caused it. A message is one without a type. */
export const exceptionsOf = (event: Fields): Limited<Exception> => {
	const message = textIn(fieldsOf(event.logentry), "formatted", "message") ?? textIn(fieldsOf(event.message), "formatted", "message") ?? textIn(event, "message") ?? null
	const all = listOf(event.exception).map(fieldsOf)
	const typeOf = (exception: Fields | undefined) => (exception === undefined ? undefined : textIn(exception, "type"))
	const items = all.slice(-EXCEPTIONS).reverse().map((exception, index, shown): Exception => {
		const mechanism = fieldsOf(exception.mechanism)
		const parent = Predicate.isNumber(mechanism.parent_id) ? shown.find((other) => fieldsOf(other.mechanism).exception_id === mechanism.parent_id) : shown[index - 1]
		const frames = framesIn(exception)
		const stack = unread(fieldsOf(exception.stacktrace), "frames")
		return {
			type: typeOf(exception) ?? null,
			value: textIn(exception, "value") ?? (index === 0 ? message : null),
			relation: index === 0 ? null : { kind: /^(exceptions|errors)\[/.test(textIn(mechanism, "source") ?? "") ? "Part of" : "Cause of", type: typeOf(parent) ?? "the error above" },
			...runsOf(index === 0 && frames.length === 0 ? threadFrames(event) : frames),
			others: flatEntriesOf({ ...unread(exception, "stacktrace", ...["type", "value"].filter((key) => Predicate.isString(exception[key]))), ...(Object.keys(stack).length > 0 ? { stacktrace: stack } : {}) }, "exception"),
		}
	})
	return items.length === 0
		? { items: [{ type: null, value: message, relation: null, ...runsOf(threadFrames(event)), others: { items: [], missing: 0 } }], missing: 0 }
		: { items, missing: all.length - items.length }
}

/** SDKs write seconds since 1970, or a text. */
const timeOf = (value: unknown): Date | null => {
	const time = Predicate.isNumber(value) ? new Date(value * 1000) : Predicate.isString(value) ? new Date(value) : null
	return time === null || Number.isNaN(time.getTime()) ? null : time
}

/** What happened before the error, the oldest first. */
export const breadcrumbsOf = (event: Fields): Limited<Breadcrumb> => {
	const all = listOf(event.breadcrumbs)
	return {
		items: all.slice(-LIMIT).map((value) => {
			const crumb = fieldsOf(value)
			const time = timeOf(crumb.timestamp)
			const category = textIn(crumb, "category") ?? textIn(crumb, "type") ?? ""
			const read = [...(time === null ? [] : ["timestamp"]), ...["category", "level", "message"].filter((key) => Predicate.isString(crumb[key])), "data", ...(crumb.type === category || crumb.type === "default" ? ["type"] : [])]
			const data = entriesOf(crumb.data, "data")
			const others = entriesOf(unread(crumb, ...read), "")
			return {
				time,
				category,
				level: textIn(crumb, "level") ?? null,
				// Some are only a text.
				message: Predicate.isObject(value) ? (textIn(crumb, "message") ?? null) : textOf(value),
				data: { items: [...data.items, ...others.items], missing: data.missing + others.missing },
			}
		}),
		missing: Math.max(0, all.length - LIMIT),
	}
}

/** The names of the facts of an error. */
const FACTS = ["event_id", "timestamp", "level", "environment", "release"]

/** Every field that has no part of its own on the page, as it was sent. One that is empty has none. */
export const otherFieldsOf = (event: Fields): Limited<Entry> => {
	const parts = [
		...["request", "user", "contexts"].filter((key) => flatEntriesOf(event[key], key).items.length > 0),
		...["tags", "extra"].filter((key) => entriesOf(event[key], key).items.length > 0),
		...["exception", "breadcrumbs"].filter((key) => listOf(event[key]).length > 0),
		...("message" in event && exceptionsOf(event).items[0]!.value === event.message ? ["message"] : []),
	]
	return entriesOf(Object.fromEntries(Object.entries(event).filter(([key, value]) => !(FACTS.includes(key) && !Predicate.isObject(value)) && !parts.includes(key))), "event")
}

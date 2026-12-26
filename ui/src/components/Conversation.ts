import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { formatBytes, type Message, Part } from "../messages.ts"
import { clip, visible } from "./shared.ts"

/**
 * The bundled fonts take the browser a time that grows with the square of a line's length: a minute for 500 kB on one
 * line. Paragraphs are shorter than this, so only what is no prose gets a font of the system.
 */
const isSlow = (text: string) => text.split("\n").some((line) => line.length > 2000)

/** A text with its first `limit` characters open and the rest folded, cut at the end of a line or a word. */
const Passage = <M>(h: Html.H<M>, text: string, limit: number, font: "font-reading text-base/relaxed" | "font-mono text-xs/5") => {
	const box = h.div.attr("dir", "auto").class("whitespace-pre-wrap wrap-anywhere", font, isSlow(text) && (font.startsWith("font-mono") ? "font-[monospace]!" : "font-[sans-serif]!"))
	// Folding the last few lines would only be a nuisance.
	if (text.length <= limit * 1.5) return box.children(visible(text))
	const breaks = ["\n", " "].map((space) => text.lastIndexOf(space, limit)).find((at) => at > limit / 2)
	const cut = breaks ?? limit
	return box.children(
		visible(text.slice(0, cut)),
		h.details.class("group").children(
			h.summary.class("my-1 w-fit rounded font-sans text-sm text-teal select-none hover:underline").children(
				h.span.class("group-open:hidden").children(`Show ${(text.length - cut).toLocaleString("en-US")} more characters`),
				h.span.class("hidden group-open:inline").children("Show less"),
			),
			// The space where it was cut is the end of the line above.
			visible(text.slice(breaks === undefined ? cut : cut + 1)),
		),
	)
}

/** Instructions and what tools say are long and rarely what someone looks for, so little of them is open. */
const LIMITS = { system: 400, tool: 400, text: 4000 }

const PartView = <M>(h: Html.H<M>, part: Part, role: string): View.Content<M> => {
	const labelled = (label: View.Input<M>, ...content: ReadonlyArray<View.Input<M>>) =>
		h.div.class("border-l-2 border-line pl-3").children(h.p.class("text-ink-2").children(label), ...content)
	const name = (tool: string) => h.span.class("font-mono text-xs text-ink wrap-anywhere").children(clip(tool))
	return Part.$match(part, {
		Text: ({ text }) => Passage(h, text, role === "system" ? LIMITS.system : role === "tool" ? LIMITS.tool : LIMITS.text, "font-reading text-base/relaxed"),
		Reasoning: ({ text }) => labelled("Reasoning", h.div.class("text-ink-2").children(Passage(h, text, LIMITS.system, "font-reading text-base/relaxed"))),
		ToolCall: (call) => labelled(["Calls ", name(call.name)], call.input !== "" && call.input !== "{}" && Passage(h, call.input, LIMITS.tool, "font-mono text-xs/5")),
		ToolResult: (result) =>
			labelled(
				[result.isError ? h.span.class("font-medium text-error").children("Error of ") : "Result of ", name(result.name ?? "a tool")],
				result.parts.length === 0
					? h.p.class("text-ink-3").children("Empty")
					: result.parts.map((part) => (part._tag === "Text" ? Passage(h, part.text, LIMITS.tool, "font-mono text-xs/5") : PartView(h, part, "tool"))),
			),
		File: ({ kind, mediaType, bytes, name, url }) =>
			h.p.class("w-fit max-w-full rounded border border-dashed border-ink-3 px-3 py-2 wrap-anywhere text-ink-2").children(
				h.span.class("font-medium text-ink").children(kind),
				[mediaType, bytes !== null && formatBytes(bytes), name].filter((fact) => fact !== null && fact !== false).map((fact) => ` ${clip(fact)}`).join(","),
				url !== null && h.span.class("block font-mono text-xs/5").children(clip(url)),
			),
		Other: ({ type, text }) => labelled(clip(type), text !== "" && text !== "{}" && Passage(h, text, LIMITS.tool, "font-mono text-xs/5")),
	})
}

const ROLES: Record<string, string> = { system: "System", user: "User", assistant: "Assistant", tool: "Tool" }

/** Who speaks beside what they say. Nothing in it is parsed as Markdown or HTML. */
const Turn = <M>(h: Html.H<M>, speaker: string, isUser: boolean, content: ReadonlyArray<View.Input<M>>) => [
	// One line at most, because it stays in view while the text scrolls.
	h.p.class("truncate pb-1 font-medium text-ink-2 md:sticky md:top-12 md:self-start md:py-4 md:leading-[1.625rem]").children(clip(speaker)),
	h.div.class("min-w-0 space-y-3 md:py-4", isUser && "rounded-md bg-panel max-md:-mx-2 max-md:px-2 max-md:py-2 md:-mx-4 md:px-4").children(...content),
]
const TURN = "py-3 md:grid md:grid-cols-[6rem_minmax(0,40rem)] md:gap-x-6 md:py-0"

export const Conversation = <M>(h: Html.H<M>, messages: ReadonlyArray<Message>) =>
	h.ol.children(
		messages.map(({ role, parts }, index) =>
			h.li.key(`${index}`).class(TURN).children(Turn(h, Object.hasOwn(ROLES, role) ? ROLES[role]! : role, role === "user", parts.length === 0 ? [h.p.class("text-ink-3").children("Empty")] : parts.map((part) => PartView(h, part, role))))
		),
	)

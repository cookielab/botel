import { Layer, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { BotelClient, GetAiCall } from "../client.ts"
import { Conversation } from "../components/Conversation.ts"
import { clip, ErrorSign, isNotFound, isToolCall, Loaded, Notice, Refresh, SpanLogs, TextButton } from "../components/shared.ts"
import type { AiCallDetail, AiToolCall } from "../domain.ts"
import { formatDay, formatDuration, formatTimestamp, plural } from "../format.ts"
import { messagesOf, Part } from "../messages.ts"
import { AppRoute } from "../routes.ts"

const AiCallPageMessage = UiSchema.TaggedEnum({ ClickedRefresh: {} })

/** Tool calls that are shown before the rest folds. */
const TOOL_CALLS = 20

const nameOf = ({ functionId, operation }: AiCallDetail) => clip(functionId ?? operation)

const AiCallPageNoDeps = Html.component({
	name: "AiCallPage",
	props: Schema.Struct({ route: AppRoute.subset(["AiCall"]) }),
	model: Schema.Struct({}),
	message: AiCallPageMessage,
	queries: {
		// A prompt is too large for the history of the browser.
		call: { query: GetAiCall, args: ({ props }) => ({ spanId: props.route.params.spanId }), restore: false },
	},
}).make({
	init: () => ({}),
	update: ($) => $.run(Refresh.make()),
	head: ({ queries }) => [Head.title(Option.match(AsyncResult.value(queries.call), { onNone: () => "AI call", onSome: ({ data }) => nameOf(data) }))],
	view: (h) => {
		const facts = (call: AiCallDetail) => {
			const { usage, timing } = call
			const startedAt = new Date(call.startedAt)
			const fact = (name: string, value: string | null) =>
				value !== null && h.div.key(name).class("flex gap-1.5 lg:justify-between lg:gap-4").children(
					h.dt.class("shrink-0 text-ink-3").children(name),
					h.dd.class("min-w-0 wrap-anywhere tabular-nums lg:text-right").children(clip(value)),
				)
			const count = (name: string, tokens: number | null) => fact(name, tokens?.toLocaleString("en-US") ?? null)
			return h.aside.attr("aria-label", "Facts of the call").class("border-b border-line px-4 pb-3 md:px-6 lg:sticky lg:top-0 lg:order-1 lg:w-72 lg:shrink-0 lg:self-start lg:border-b-0 lg:px-5 lg:py-3").children(
				h.dl.class("flex flex-wrap gap-x-5 gap-y-0.5 lg:block lg:space-y-1.5").children(
					fact("Model", call.model),
					fact("Provider", call.provider),
					fact("Operation", call.operation),
					fact("Service", call.service),
					fact("Started", `${formatDay(startedAt)}, ${formatTimestamp(startedAt)}`),
					fact("Duration", formatDuration(call.durationMs)),
					fact("First words after", timing.msToFirstChunk === null ? null : formatDuration(timing.msToFirstChunk)),
					fact("Speed", timing.avgOutputTokensPerSecond === null ? null : `${timing.avgOutputTokensPerSecond.toFixed(1)} tokens/s`),
					count("Tokens in", usage.inputTokens),
					count("Tokens in from cache", usage.cachedInputTokens),
					count("Tokens out", usage.outputTokens),
					count("Tokens for reasoning", usage.reasoningTokens),
					count("Tokens in total", usage.totalTokens),
					// Version 7 of the AI SDK sends a list.
					fact("Finish reason", call.finishReason?.replace(/[[\]"]/g, "").replaceAll(",", ", ") ?? null),
					fact("Session", call.sessionId),
					fact("User", call.userId),
				),
			)
		}

		const toolRow = (traceId: string) => (tool: AiToolCall, index: number) =>
			h.li.key(`${index}`).class("relative flex items-center gap-2 border-b border-line/50 py-1.5 hover:bg-raised/50").children(
				tool.status === "error" && ErrorSign(h),
				h.a.attr("href", AppRoute.Trace.href({ params: { traceId }, search: { span: tool.spanId } })).class("min-w-0 truncate font-mono text-xs text-teal after:absolute after:inset-0").children(clip(tool.name)),
				h.span.class("ml-auto shrink-0 text-ink-2 tabular-nums").children(formatDuration(tool.durationMs)),
			)

		const body = (call: AiCallDetail) => {
			const messages = messagesOf(call.promptMessages)
			const tools = call.toolCalls.map(toolRow(call.traceId))
			const sections = [
				{
					id: "prompt",
					title: "Prompt",
					label: `Prompt (${messages.length})`,
					content: messages.length > 0 ? Conversation(h, messages) : h.p.class("text-ink-2").children(isToolCall(call) ? "This is the call of a tool. Its span in the trace has the arguments, if they were recorded." : "The call has none stored. The AI SDK leaves it out if recordInputs is off."),
				},
				{
					id: "response",
					title: "Response",
					label: "Response",
					content: call.responseText !== null && call.responseText !== ""
						? Conversation(h, [{ role: "assistant", parts: [Part.Text({ text: call.responseText })] }])
						: h.p.class("text-ink-2").children(
							call.status === "error" ? "The call failed. Its span in the trace has the error." : isToolCall(call) ? "Its span in the trace has the result, if it was recorded." : call.toolCalls.length > 0 ? "No text, only the tool calls below." : "The call has no text stored. It may still run, or recordOutputs is off.",
						),
				},
				call.toolCalls.length > 0 && {
					id: "tools",
					title: `Tool calls (${call.toolCalls.length})`,
					label: `Tool calls (${call.toolCalls.length})`,
					content: h.div.class("max-w-3xl").children(
						h.ol(tools.slice(0, TOOL_CALLS)),
						tools.length > TOOL_CALLS &&
							h.details.children(h.summary.class("w-fit py-2 text-teal hover:underline").children(`${plural(tools.length - TOOL_CALLS, "more tool call")}`), h.ol(tools.slice(TOOL_CALLS))),
					),
				},
				call.logs.length > 0 && {
					id: "logs",
					title: `Logs (${call.logs.length})`,
					label: `Logs (${call.logs.length})`,
					content: h.div.class("max-w-3xl").children(SpanLogs(h, call.logs)),
				},
				call.logsProblem !== undefined && {
					id: "logs",
					title: "Logs",
					label: "Logs",
					content: h.p.class("max-w-3xl wrap-anywhere text-warning").children(call.logsProblem),
				},
			].filter((section) => section !== false)

			return h.div.class("flex flex-1 flex-col").children(
				h.header.class("flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-3 pb-2 md:px-6").children(
					h.h1.class("flex min-w-0 flex-1 items-center gap-2 text-base font-medium").children(
						call.status === "error" && ErrorSign(h),
						h.span.class("truncate").attr("title", nameOf(call)).children(nameOf(call)),
					),
					h.a.attr("href", AppRoute.Trace.href({ params: { traceId: call.traceId }, search: { span: call.spanId } })).class("text-teal underline").children("Show in the trace"),
					TextButton(h).on("click", AiCallPageMessage.ClickedRefresh()).children("Refresh"),
				),
				h.div.class("flex flex-1 flex-col lg:flex-row").children(
					facts(call),
					h.div.class("min-w-0 flex-1 border-line lg:border-r").children(
						h.nav.attr("aria-label", "Parts of the call").class("sticky top-0 z-10 h-10 overflow-x-auto border-b border-line bg-page px-2 md:px-4").children(
							h.ul.class("flex h-full gap-1").children(
								sections.map(({ id, label }) =>
									h.li.key(id).class("shrink-0").children(h.a.attrs({ href: `#${id}`, rel: "external" }).class("flex h-full items-center px-2 text-ink-2 hover:text-ink focus-visible:-outline-offset-2").children(label))
								),
							),
						),
						sections.map(({ id, title, content }) =>
							h.section.key(id).id(id).attr("aria-labelledby", `${id}-title`).class("scroll-mt-10 border-b border-line px-4 py-5 md:px-6").children(
								h.h2.id(`${id}-title`).class("mb-2 text-base font-medium").children(title),
								content,
							)
						),
					),
				),
			)
		}

		const isMissing = Option.exists(AsyncResult.error(h.queries.call), isNotFound) && Option.isNone(AsyncResult.value(h.queries.call))
		return h.div.class("flex flex-1 flex-col").children(
			isMissing
				? Notice(h, {
					title: "Botel does not have this AI call",
					isPage: true,
					children: [
						h.p("It may not have arrived yet, or it was deleted to make room for newer ones."),
						h.p.class("flex items-center gap-4").children(
							TextButton(h).on("click", AiCallPageMessage.ClickedRefresh()).children("Look again"),
							h.a.attr("href", AppRoute.AiCalls.href()).class("text-teal underline").children("Go to the AI calls"),
						),
					],
				})
				: Loaded(h, h.queries.call, { what: "the AI call", isPage: true, retry: AiCallPageMessage.ClickedRefresh(), children: ({ data }) => body(data) }),
		)
	},
})

export const AiCallPage = AiCallPageNoDeps.pipe(
	Component.provide(GetAiCall.layer.pipe(Layer.provide(BotelClient.layer), Layer.merge(Refresh.layer))),
)

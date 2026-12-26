import type { Html } from "effect/ui/html"
import type { ErrorEventItem, LogItem, TraceSpanItem } from "../domain.ts"
import { formatDuration, formatTimestamp } from "../format.ts"
import { AppRoute } from "../routes.ts"
import { serviceColor } from "./Waterfall.ts"
import { Attributes, clip, ErrorLink, ErrorSign, LongText, PageOrigin, RunningSign, SpanLogs } from "./shared.ts"

const Section = <M>(h: Html.H<M>, title: string, id: string) =>
	h.section.attr("aria-labelledby", id).class("border-t border-line px-4 py-3").children(h.h3.id(id).class("mb-2 font-medium").children(title))

export const SpanDetail = <M>(
	h: Html.H<M>,
	options: { readonly span: TraceSpanItem; readonly services: ReadonlyArray<string>; readonly logs: ReadonlyArray<LogItem>; readonly errors: ReadonlyArray<ErrorEventItem>; readonly onClose: M },
) => {
	const { span, services, logs, errors } = options
	const fact = (name: string, value: string | null) =>
		value !== null && h.div.key(name).class("grid grid-cols-[5rem_1fr] gap-3").children(h.dt.class("text-ink-3").children(name), h.dd.class("whitespace-pre-wrap wrap-anywhere tabular-nums").children(LongText(h, value)))

	// Tool calls have no prompt or response, and their arguments and results are among the attributes here.
	const genAi = Object.hasOwn(span.tags, "gen_ai.operation.name") ? span.tags["gen_ai.operation.name"] : undefined
	const isAiCall = genAi === undefined ? /^ai\.(?!toolCall)/.test(span.operationName) : genAi !== "execute_tool"

	return h.aside
		// Another span starts folded and at the top.
		.key(span.spanId)
		.attr("aria-label", "Selected span")
		.class("max-h-[55%] shrink-0 overflow-y-auto border-t border-line bg-panel md:max-h-none md:w-96 md:border-t-0 md:border-l xl:w-[28rem]")
		.children(
			h.div.class("sticky top-0 z-10 flex items-start gap-3 bg-panel px-4 py-3").children(
				h.h2.class("line-clamp-3 flex-1 text-base font-medium wrap-anywhere").children(clip(span.operationName)),
				h.button.attrs({ type: "button", "aria-label": "Close the details", title: "Close (Escape)" })
					.class("-mt-0.5 size-7 shrink-0 rounded text-xl leading-none text-ink-2 hover:bg-raised hover:text-ink")
					.on("click", options.onClose).children("×"),
			),
			h.dl.class("space-y-1 px-4 pb-3").children(
				// The heading shows three lines at most. On a narrow phone that is enough for 40 characters of any script.
				span.operationName.length > 40 && fact("Name", span.operationName),
				h.div.class("grid grid-cols-[5rem_1fr] gap-3").children(
					h.dt.class("text-ink-3").children("Service"),
					h.dd.class("flex items-center gap-1.5").children(
						h.span.attr("aria-hidden", "true").class("size-2.5 shrink-0 rounded-xs").style({ backgroundColor: serviceColor(services, span.serviceName) }),
						h.span.class("wrap-anywhere").children(clip(span.serviceName)),
					),
				),
				h.div.class("grid grid-cols-[5rem_1fr] gap-3").children(
					h.dt.class("text-ink-3").children("Status"),
					h.dd.class("flex items-center gap-1.5").children(span.status === "error" ? [ErrorSign(h), h.span.attr("aria-hidden", "true").children("error")] : "ok", span.isRunning && RunningSign(h)),
				),
				fact("Duration", formatDuration(span.durationMs)),
				fact("Started", formatTimestamp(span.startTime)),
				fact("Kind", span.kind),
				fact("Scope", span.scopeName),
				fact("Span ID", span.spanId),
				fact("Parent ID", span.parentSpanId),
			),
			isAiCall &&
				h.p.class("px-4 pb-3").children(
					h.a.attr("href", AppRoute.AiCall.href({ params: { spanId: span.spanId } })).class("text-teal underline").children("Read the AI call"),
				),
			errors.length > 0 &&
				Section(h, `Errors (${errors.length})`, "span-errors").key("errors").children(
					h.ul.class("space-y-2").children(errors.map((error) =>
						h.li.key(error.eventId).children(
							h.p.class("line-clamp-3 wrap-anywhere").children(ErrorLink(h, error)),
							error.culprit !== null && h.p.class("truncate font-mono text-xs/5 text-ink-2").children(clip(error.culprit)),
							PageOrigin(h, error),
						)
					)),
				),
			span.warnings.length > 0 &&
				Section(h, "Warnings", "span-warnings").key("warnings").children(h.ul(span.warnings.map((warning, index) => h.li.key(`${index}`).class("text-warning wrap-anywhere").children(LongText(h, warning))))),
			Object.keys(span.tags).length > 0 && Section(h, `Attributes (${Object.keys(span.tags).length})`, "span-attributes").key("attributes").children(Attributes(h, span.tags)),
			span.events.length > 0 &&
				Section(h, `Events (${span.events.length})`, "span-events").key("events").children(
					h.ol.class("space-y-3").children(
						span.events.map((event, index) =>
							h.li.key(`${index}`).children(
								h.div.class("mb-1 flex gap-3").children(
									h.span.class("text-ink-3 tabular-nums").children(formatTimestamp(event.timestamp)),
									h.span.class("min-w-0 wrap-anywhere").children(LongText(h, event.name)),
								),
								Attributes(h, event.attributes),
							)
						),
					),
				),
			logs.length > 0 &&
				Section(h, `Logs (${logs.length})`, "span-logs").key("logs").children(SpanLogs(h, logs)),
		)
}

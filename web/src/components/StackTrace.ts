import type { Html } from "effect/ui/html"
import type { Exception, Frame, Limited, SourceLine } from "../errors.ts"
import { plural } from "../format.ts"
import { Chevron, clip, Entries, LongText, Missing, visible } from "./shared.ts"

/** Each line with its number. The one that failed is marked, and so is the place in it. */
const Source = <M>(h: Html.H<M>, lines: ReadonlyArray<SourceLine>, failedLine: number) =>
	h.ol.class("mt-1 rounded border border-line bg-panel py-1.5 font-mono text-xs/5 [tab-size:2]").children(
		lines.map(({ number, text, failed }, index) => {
			const isFailed = index === failedLine
			return h.li.key(`${index}`).attr("aria-current", isFailed ? "true" : undefined).class("grid grid-cols-[2.75rem_minmax(0,1fr)] gap-3 border-l-[3px] pr-3", isFailed ? "border-error bg-raised" : "border-transparent text-ink-2").children(
				h.span.class("text-right text-ink-3 tabular-nums select-none").children(`${number ?? ""}`),
				h.code.class("whitespace-pre-wrap wrap-anywhere").children(
					visible(text),
					failed !== undefined && [h.mark.class("bg-transparent font-medium text-error underline decoration-2 underline-offset-4").children(visible(failed[0])), visible(failed[1])],
				),
			)
		}),
	)

const FrameView = <M>(h: Html.H<M>, frame: Frame, isOpen: boolean) => {
	const { name, place, isApp, source, missingLines, failedLine, variables } = frame
	const head = [
		name !== null && h.span.class("font-mono text-xs/5 wrap-anywhere", isApp && "font-medium").children(clip(name)),
		h.span.class("font-mono text-xs/5 wrap-anywhere", name !== null && "text-ink-2").children(clip(place === "" && name === null ? "An unknown place" : place)),
	]
	const row = "flex flex-wrap items-baseline gap-x-3 py-1"
	if (source.length === 0 && variables.items.length === 0) return h.div.class(row, "pl-5").children(...head)
	return h.details.attr("open", isOpen ? "" : undefined).class("group/frame").children(
		h.summary.class("relative list-none rounded pl-5 hover:bg-raised/50 [&::-webkit-details-marker]:hidden").children(
			h.span.class("absolute top-2.5 left-1 text-ink-3 group-open/frame:rotate-90").children(Chevron(h, false)),
			h.div.class(row).children(...head),
		),
		h.div.class("mb-3 space-y-2 pl-5").children(
			source.length > 0 && Source(h, source, failedLine),
			Missing(h, missingLines, "lines"),
			variables.items.length > 0 && h.div.class("px-3").children(h.p.class("mb-1 text-ink-3").children("Variables"), Entries(h, variables)),
		),
	)
}

/** From where the error was thrown outwards. Frames of libraries are folded, unless there are no others. */
const Frames = <M>(h: Html.H<M>, { runs, missing }: Pick<Exception, "runs" | "missing">) => {
	const firstApp = runs.findIndex(({ isApp }) => isApp)
	return [
		h.ol.children(
			runs.map(({ isApp, frames }, index) =>
				h.li.key(`${index}`).children(
					isApp || runs.length === 1
						? h.ol.children(frames.map((frame, at) => h.li.key(`${at}`).children(FrameView(h, frame, at === 0 && index === Math.max(0, firstApp)))))
						: h.details.class("group/run").children(
							h.summary.class("relative w-fit list-none rounded py-1 pr-2 pl-5 text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden").children(
								h.span.class("absolute top-2.5 left-1 text-ink-3 group-open/run:rotate-90").children(Chevron(h, false)),
								`${plural(frames.length, "frame")} of libraries`,
							),
							h.ol.class("ml-2 border-l border-line pl-1").children(frames.map((frame, at) => h.li.key(`${at}`).children(FrameView(h, frame, false)))),
						),
				)
			),
		),
		h.div.class("pl-5").children(Missing(h, missing, "frames, the furthest from where it was thrown,")),
	]
}

/** Whether the heading of the page has all of the message. */
export const fitsHeading = (value: string) => value.length <= 200 && !value.includes("\n")

/** The exceptions of an error with their stacks. The first one is in the heading of the page. */
export const StackTrace = <M>(h: Html.H<M>, { items, missing }: Limited<Exception>) =>
	h.div.class("max-w-5xl space-y-6").children(
		items.map((exception, index) => {
			const { type, value, relation, runs, others, frameFields } = exception
			return h.div.key(`${index}`).children(
				h.div.class("mb-2 space-y-0.5").children(
					relation !== null && h.p.class("wrap-anywhere text-ink-2").children(`${relation.kind} ${clip(relation.type)}`),
					index > 0 && type !== null && h.h3.class("font-medium wrap-anywhere").children(clip(type)),
					value !== null && (index > 0 || !fitsHeading(value)) && h.div.class("whitespace-pre-wrap wrap-anywhere").children(LongText(h, value)),
				),
				runs.length === 0 ? h.p.class("text-ink-2").children("It was sent without a stack trace.") : Frames(h, exception),
				others.items.length + frameFields.length > 0 &&
					h.details.class("group/others pl-5").children(
						h.summary.class("relative -ml-5 w-fit list-none rounded py-1 pr-2 pl-5 text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden").children(
							h.span.class("absolute top-2.5 left-1 text-ink-3 group-open/others:rotate-90").children(Chevron(h, false)),
							"Other fields",
						),
						others.items.length > 0 && Entries(h, others),
						frameFields.length > 0 && h.p.class("mt-1 wrap-anywhere text-ink-2").children(`Of the frames, ${clip(frameFields.join(", "))} are only in the JSON of the event.`),
					),
			)
		}),
		missing > 0 && h.p.class("text-ink-2").children(`${missing.toLocaleString("en-US")} more causes are only in the JSON of the event.`),
	)

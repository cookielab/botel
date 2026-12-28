import { Effect, Option } from "effect"
import { HttpApiClientError } from "effect/http-api"
import type { AsyncResult } from "effect/reactivity"
import { AsyncResult as Result } from "effect/reactivity"
import { Command, type View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { GetAiCall, GetError, GetErrorGroup, GetErrorLinks, GetMetricSeries, GetOpenApi, GetTrace, ListAiCalls, ListAiGroups, ListErrorGroups, ListErrorServices, ListGroupErrors, ListLogs, ListMetricAttributes, ListMetrics, ListServices, ListTraceErrors, ListTraceLogs, ListTraces } from "../client.ts"
import type { AiCallSummary, ErrorEventItem, LogItem } from "../domain.ts"
import type { Entry, Limited } from "../errors.ts"
import { formatTimestamp } from "../format.ts"
import { AppRoute } from "../routes.ts"

/** Asks again for the logs with these filters. */
export class RefreshLogs extends Command.Service<RefreshLogs>()("RefreshLogs", { args: ListLogs.args, invalidates: (filters) => [ListLogs.entry(filters)] }) {
	static readonly layer = this.toLayer(() => Effect.void)
}

/** Asks again for everything that is on the page. */
export class Refresh extends Command.Service<Refresh>()("Refresh", {
	invalidates: () => [ListServices, ListTraces, GetTrace, ListTraceLogs, ListTraceErrors, ListErrorGroups, ListErrorServices, GetErrorGroup, GetError, GetErrorLinks, ListGroupErrors, ListLogs, ListAiCalls, ListAiGroups, GetAiCall, ListMetrics, ListMetricAttributes, GetMetricSeries, GetOpenApi],
}) {
	static readonly layer = this.toLayer(() => Effect.void)
}

/** What the two integrations of the AI SDK name the call of a tool. */
export const isToolCall = ({ operation }: Pick<AiCallSummary, "operation">) => operation === "toolCall" || operation === "execute_tool"

export const TextButton = <M>(h: Html.H<M>) =>
	h.button.attr("type", "button").class("rounded border border-line bg-panel px-2.5 py-1 text-ink-2 hover:bg-raised hover:text-ink")

/** All that a terminal could obey, except for tabs and line feeds, and what turns the direction of a text around. */
const HIDDEN = /\r\n|[\0-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g

/** `text` with the number of each character that nobody would see in its place, so that what is copied from the page has none of them. */
export const visible = (text: string) =>
	text.replace(HIDDEN, (hidden) => (hidden === "\r\n" ? "\n" : `[U+${hidden.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}]`))

/** Longer texts start folded, so that a prompt does not hide what comes after it. */
const FOLD = 1000

/**
 * A text from telemetry, of any length. The browser needs seconds to break 100 kB of Latin text into lines in the
 * bundled fonts, and milliseconds in one of the system, so long texts get that. Characters that the font lacks, such as
 * Chinese or emoji, can still take a second or more.
 */
export const LongText = <M>(h: Html.H<M>, text: string) =>
	text.length <= FOLD
		? visible(text)
		: h.details.class("font-[monospace]").children(
			h.summary.class("text-ink-2").children(`${visible(text.slice(0, 200))}… (${text.length.toLocaleString("en-US")} characters)`),
			visible(text),
		)

/** A name from telemetry for one line. The browser would measure all of a longer one, even if it shows only the start. */
export const clip = (name: string) => visible(name.length <= 300 ? name : `${name.slice(0, 300)}…`)

/** Whether a click follows a link here, and doesn't open it elsewhere. */
export const isPlain = ({ button, shift, ctrl, alt, meta }: Html.PointerPayload) => button === 0 && !shift && !ctrl && !alt && !meta

/** What a page shows in place of its content. `isPage` if the page has no other heading. */
export const Notice = <M, C extends View.Children<M> = []>(h: Html.H<M>, options: { readonly title: string; readonly isPage?: boolean; readonly children?: C }) =>
	h.div.class("max-w-prose px-4 py-12 md:px-6").children(
		(options.isPage === true ? h.h1 : h.h2).class("mb-1 text-base font-medium").children(options.title),
		h.div.class("space-y-3 text-ink-2").children(options.children),
	)

export const Loading = <M>(h: Html.H<M>, what: string) => h.p.class("late px-4 py-12 text-ink-2 md:px-6").attr("role", "status").children(`Loading ${what}…`)

type Failure = HttpApiClientError.HttpApiClientError | { readonly error: string } | string

/** What went wrong and what to do about it. */
export const explain = (error: Failure | undefined): string => {
	if (error instanceof HttpApiClientError.HttpApiClientError) {
		if (error.kind === "TransportError") return "Botel does not answer. The command botel status says whether it runs."
		if (error.status === 403) return `Botel is not known as ${globalThis.location?.hostname}. Open it at http://127.0.0.1 with its port, or add the name to BOTEL_TRUSTED_HOSTS and restart Botel.`
		if (error.status === 503) return "The database is busy, or this took it too long. Try again in a moment."
		if (error.status === 500) return "Botel failed to answer. The file daemon.log in its state directory may say why."
		return `Botel sent an answer that this page cannot use: ${error.message}. After an update of Botel, reload the page.`
	}
	if (typeof error === "string") return error
	return error?.error ?? "This page failed. Reload it."
}

/** Whether the server says that it doesn't have it, and not that it is too large. */
export const isNotFound = (error: Failure): boolean => typeof error === "object" && !("_tag" in error) && error.error.endsWith(" not found")

/** Draws the state of a query. A failed refresh keeps the data and says so. */
export const Loaded = <M, A, C extends View.Content<M, any>>(
	h: Html.H<M>,
	result: AsyncResult.AsyncResult<A, Failure>,
	options: { readonly what: string; readonly isPage?: boolean; readonly retry: M; readonly children: (value: A) => C },
) => {
	const problem = Option.getOrUndefined(Result.error(result))
	const value = Result.value(result)
	if (Option.isSome(value)) {
		return [
			Result.isFailure(result) &&
				h.p.key("stale").attr("role", "status").class("border-b border-line bg-raised px-4 py-2 text-warning md:px-6").children(
					`This is the last answer, because the newest request failed. ${explain(problem)}`,
				),
			options.children(value.value),
		]
	}
	if (!Result.isFailure(result)) return [Loading(h, options.what)]
	return [
		h.div.attr("role", "alert").children(
			Notice(h, {
				title: `Can't load ${options.what}`,
				isPage: options.isPage === true,
				children: [h.p(explain(problem)), TextButton(h).on("click", options.retry).children("Try again")],
			}),
		),
	]
}

/** Not a minus, which zooms out in the waterfall. */
export const Chevron = <M>(h: Html.H<M>, isOpen: boolean) =>
	h.svg.attrs({ viewBox: "0 0 8 8", width: "8", height: "8", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "aria-hidden": "true" })
		.children(h.path.attr("d", isOpen ? "M1 2.5l3 3 3-3" : "M2.5 1l3 3-3 3"))

export const ErrorSign = <M>(h: Html.H<M>) =>
	h.span.class("inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-error text-xs leading-none font-semibold text-page").children(
		h.span.attr("aria-hidden", "true").children("!"),
		h.span.class("sr-only").children("error"),
	)

export const RunningSign = <M>(h: Html.H<M>) => h.span.class("shrink-0 text-xs text-teal").children("running")

const SEVERITY_COLORS: Record<string, string> = { FATAL: "text-error", ERROR: "text-error", WARN: "text-warning" }

export const Severity = <M>(h: Html.H<M>, severity: string) =>
	h.span.class("font-medium", SEVERITY_COLORS[severity.toUpperCase()] ?? "text-ink-2").children(severity)

/** Keys and values. Both come from telemetry, so they only ever become text. */
export const Attributes = <M>(h: Html.H<M>, attributes: Readonly<Record<string, string>>) => Entries(h, { items: Object.entries(attributes), missing: 0 })

export const Entries = <M>(h: Html.H<M>, { items, missing }: Limited<Entry>) =>
	h.div.children(
		h.dl.class("space-y-1 font-mono text-xs/5").children(items.map(([key, value], index) =>
			h.div.key(`${index} ${key}`).class("grid gap-x-3 sm:grid-cols-[2fr_3fr]").children(
				h.dt.class("wrap-anywhere text-ink-2").children(LongText(h, key)),
				h.dd.class("whitespace-pre-wrap wrap-anywhere").children(LongText(h, value)),
			)
		)),
		Missing(h, missing, "entries"),
	)

/** Where a page sent an error from. It can use the name of any service, but not hide this. */
export const PageOrigin = <M>(h: Html.H<M>, { pageOrigin }: Pick<ErrorEventItem, "pageOrigin">) =>
	pageOrigin !== null && h.span.key("page").class("block max-w-full truncate text-xs text-ink-3").children(`From a page of ${clip(pageOrigin)}`)

/** Says how many entries of a list the page leaves out. */
export const Missing = <M>(h: Html.H<M>, count: number, what: string) =>
	count > 0 && h.p.class("mt-1 text-ink-2").children(`${count.toLocaleString("en-US")} more ${what} are only in the JSON of the event.`)

/** The type and message of an error in one line. */
export const nameOfError = ({ type, value }: Pick<ErrorEventItem, "type" | "value">) => clip([type, value].filter((part) => part !== null && part !== "").join(": ") || "An error without a message")

/** An error as a link to its page. */
export const ErrorLink = <M>(h: Html.H<M>, error: ErrorEventItem) =>
	h.a.attrs({ href: AppRoute.ErrorGroup.href({ params: { groupId: error.groupId }, search: { event: error.eventId } }), title: nameOfError(error) }).class("text-teal hover:underline").children(nameOfError(error))

export const Unhandled = <M>(h: Html.H<M>) => h.span.class("shrink-0 rounded-sm border border-error px-1 text-xs/4 text-error").children("unhandled")

/** The logs of one span. */
export const SpanLogs = <M>(h: Html.H<M>, logs: ReadonlyArray<LogItem>) =>
	h.ol.class("space-y-2").children(
		logs.map((log) =>
			h.li.key(log.id).children(
				h.div.class("flex gap-3").children(h.span.class("text-ink-3 tabular-nums").children(formatTimestamp(log.timestamp)), h.span.class("min-w-0 wrap-anywhere").children(Severity(h, clip(log.severityText)))),
				h.div.class("whitespace-pre-wrap wrap-anywhere").children(LongText(h, log.body)),
			)
		),
	)

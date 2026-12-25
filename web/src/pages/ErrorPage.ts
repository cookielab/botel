import { Effect, Layer, Option, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, Subscription, UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { BotelClient, GetError, GetErrorGroup, GetErrorLinks, ListGroupErrors } from "../client.ts"
import { fitsHeading, StackTrace } from "../components/StackTrace.ts"
import { clip, Entries, ErrorSign, explain, isNotFound, isPlain, Loaded, LongText, Missing, nameOfError, Notice, Refresh, Severity, TextButton, Unhandled } from "../components/shared.ts"
import type { ErrorDetail, ErrorEventItem, ErrorGroupItem } from "../domain.ts"
import { type Breadcrumb, breadcrumbsOf, entriesOf, type Entry, exceptionsOf, flatEntriesOf, type Limited, otherFieldsOf } from "../errors.ts"
import { formatDay, formatTimestamp } from "../format.ts"
import { AppRoute } from "../routes.ts"
import { isError } from "./ErrorsPage.ts"

const ErrorPageMessage = UiSchema.TaggedEnum({
	/** Goes to another error of the group and leaves the focus where it is. */
	Stepped: { event: Schema.String },
	ClickedMore: {},
	ClickedRefresh: {},
	/** The group has this many errors, up to this one. */
	ChangedGroup: { state: Schema.String },
})

/** Asks again for what is around the error, but not for the error. The list keeps as many pages as it has. */
class RefreshGroup extends Command.Service<RefreshGroup>()("RefreshGroup", { invalidates: () => [GetErrorLinks, ListGroupErrors] }) {
	static readonly layer = this.toLayer(() => Effect.void)
}

/** Breadcrumbs that are shown before the earlier ones fold. */
const CRUMBS = 20

const Breadcrumbs = <M>(h: Html.H<M>, { items, missing }: Limited<Breadcrumb>) => {
	const row = ({ time, category, level, message, data }: Breadcrumb, index: number) =>
		h.li.key(`${index}`).class("grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 border-b border-line/50 py-1.5 sm:grid-cols-[6rem_9rem_minmax(0,1fr)]").children(
			h.span.class("text-ink-3 tabular-nums").children(time === null ? "" : formatTimestamp(time)),
			h.span.class("flex min-w-0 gap-2").children(
				h.span.class("min-w-0 wrap-anywhere text-ink-2").children(clip(category)),
				level !== null && h.span.class("min-w-0 wrap-anywhere").children(Severity(h, clip(level))),
			),
			h.div.class("min-w-0 max-sm:col-span-2").children(
				message !== null && h.p.class("whitespace-pre-wrap wrap-anywhere").children(LongText(h, message)),
				data.items.length > 0 &&
					h.dl.class("flex flex-wrap gap-x-4 font-mono text-xs/5").children(data.items.map(([key, value], index) =>
						h.div.key(`${index}`).class("flex min-w-0 gap-x-1.5").children(h.dt.class("min-w-0 text-ink-3 wrap-anywhere").children(clip(key)), h.dd.class("min-w-0 whitespace-pre-wrap wrap-anywhere").children(LongText(h, value)))
					)),
				Missing(h, data.missing, "entries"),
			),
		)
	const earlier = items.length - CRUMBS
	return h.div.class("max-w-5xl").children(
		Missing(h, missing, "earlier breadcrumbs"),
		earlier > 0 && h.details.children(h.summary.class("w-fit py-2 text-teal hover:underline").children(`${earlier.toLocaleString("en-US")} earlier`), h.ol(items.slice(0, earlier).map(row))),
		h.ol(items.slice(Math.max(0, earlier)).map(row)),
	)
}

interface Part {
	readonly id: string
	readonly title: string
	readonly content: <M>(h: Html.H<M>) => View.Content<M>
}
const parts = new WeakMap<ErrorDetail["event"], ReadonlyArray<Part>>()

/** The parts of the page that come from the event. They are kept, because the group is asked for again and again. */
const partsOf = (event: ErrorDetail["event"]): ReadonlyArray<Part> => {
	const known = parts.get(event)
	if (known) return known
	const exceptions = exceptionsOf(event)
	const breadcrumbs = breadcrumbsOf(event)
	const rest = otherFieldsOf(event)
	const table = (id: string, title: string, entries: Limited<Entry>): ReadonlyArray<Part> =>
		entries.items.length === 0 ? [] : [{ id, title, content: (h) => h.div.class("max-w-5xl").children(h.lazy(Entries, entries)) }]
	const all: ReadonlyArray<Part> = [
		{ id: "stack", title: "Stack trace", content: (h) => h.lazy(StackTrace, exceptions) },
		...(breadcrumbs.items.length === 0 ? [] : [{ id: "breadcrumbs", title: `Breadcrumbs (${(breadcrumbs.items.length + breadcrumbs.missing).toLocaleString("en-US")})`, content: <M>(h: Html.H<M>) => h.lazy(Breadcrumbs, breadcrumbs) }]),
		...table("request", "Request", flatEntriesOf(event.request, "request")),
		...table("user", "User", flatEntriesOf(event.user, "user")),
		...table("tags", "Tags", entriesOf(event.tags, "tags")),
		...table("contexts", "Contexts", flatEntriesOf(event.contexts, "contexts")),
		...table("extra", "Extra", entriesOf(event.extra, "extra")),
		{ id: "rest", title: "Everything else", content: (h) => (rest.items.length === 0 ? h.p.class("text-ink-2").children("The event has no other fields.") : h.div.class("max-w-5xl").children(h.lazy(Entries, rest))) },
	]
	parts.set(event, all)
	return all
}

const timeOf = (time: Date) => `${formatDay(time)}, ${formatTimestamp(time)}`

export const ErrorPageNoDeps = Html.component({
	name: "ErrorPage",
	props: Schema.Struct({ route: AppRoute.subset(["ErrorGroup"]) }),
	model: Schema.Struct({
		/** What the group was like when it was first read. */
		seen: Schema.NullOr(Schema.String),
		hasChanged: Schema.Boolean,
	}),
	message: ErrorPageMessage,
	queries: {
		group: { query: GetErrorGroup, args: ({ props }) => ({ groupId: props.route.params.groupId }) },
		error: {
			query: GetError,
			args: ({ props, queries }) => {
				const eventId = props.route.search.event ?? Option.getOrUndefined(AsyncResult.value(queries.group))?.data[0]?.lastEventId
				return eventId === undefined ? undefined : { eventId }
			},
			// An event is too large for the history of the browser.
			restore: false,
		},
		// Only once the error itself can be out of date.
		links: {
			query: GetErrorLinks,
			args: ({ model, queries }) => {
				const error = Option.getOrUndefined(AsyncResult.value(queries.error))?.data
				return error !== undefined && (model.hasChanged || (error.traceId !== null && !error.isTraceStored)) ? { eventId: error.eventId } : undefined
			},
		},
		errors: { query: ListGroupErrors, args: ({ props }) => ({ groupId: props.route.params.groupId }), restore: false },
	},
}).make({
	init: () => ({ seen: null, hasChanged: false }),
	update: ($, message) =>
		ErrorPageMessage.match(message, {
			Stepped: ({ event }) => $.run(Router.patchSearch(AppRoute, $.props.route, { event }, { history: "push" }).pipe(Command.asNoop)),
			ClickedMore: () => $.loadMore("errors"),
			ClickedRefresh: () => $.reset("errors").run(Refresh.make()),
			ChangedGroup: ({ state }) => ($.model.seen === null ? $.evolve({ seen: state }) : $.model.seen === state ? $.model : $.evolve({ seen: state, hasChanged: true }).run(RefreshGroup.make())),
		}),
	subscriptions: ({ queries }) => {
		const group = Option.getOrUndefined(AsyncResult.value(queries.group))?.data[0]
		return [group !== undefined && Subscription.make("group", `${group.count} ${group.lastEventId}`, (state) => Stream.succeed(ErrorPageMessage.ChangedGroup({ state })))]
	},
	head: ({ queries }) => [Head.title(Option.match(AsyncResult.value(queries.error), { onNone: () => "Error", onSome: ({ data }) => nameOfError(data) }))],
	view: (h) => {
		const { params: { groupId }, search } = h.props.route
		const hrefOf = (event: string | undefined) => AppRoute.ErrorGroup.href({ params: { groupId }, search: { event } })
		const wanted = search.event ?? Option.getOrUndefined(AsyncResult.value(h.queries.group))?.data[0]?.lastEventId
		const link = (label: string, href: string) => h.a.attr("href", href).class("text-teal underline").children(label)

		/** It stays where it is without an address if there is no such error, so that it can keep the focus. */
		const step = (label: string, event: string | null) =>
			h.li.key(label).children(
				h.a.attrs(event === null ? { role: "link", tabindex: "0", "aria-disabled": "true" } : { href: hrefOf(event) })
					.on("click", (press) => (event !== null && isPlain(press) ? ErrorPageMessage.Stepped({ event }) : undefined), { preventDefault: true })
					.class("block rounded border border-line px-2.5 py-1", event === null ? "text-ink-3" : "bg-panel text-ink-2 hover:bg-raised hover:text-ink").children(label),
			)

		const header = (error: ErrorDetail, { count, unhandledCount, firstSeenAt, lastSeenAt }: ErrorGroupItem) => {
			const fact = (name: string, value: string) => h.div.key(name).class("flex min-w-0 gap-1.5").children(h.dt.class("text-ink-3").children(name), h.dd.class("min-w-0 wrap-anywhere tabular-nums").children(value))
			const { type, value, culprit, level, handled } = error
			const name = clip(type ?? value ?? "An error without a message")
			return h.header.class("flex items-start gap-4 px-4 pt-3 pb-3 md:px-6").children(
				h.div.class("min-w-0 flex-1").children(
					h.div.class("flex items-center gap-2").children(
						isError(level) ? ErrorSign(h) : h.span.class("max-w-20 shrink-0 truncate").children(Severity(h, clip(level))),
						h.h1.class(!fitsHeading(name) && "line-clamp-3", "text-base font-medium wrap-anywhere").attr("title", name).children(name),
						handled === false && Unhandled(h),
					),
					type !== null && value !== null && h.p.class(!fitsHeading(value) && "line-clamp-3", "max-w-prose wrap-anywhere").children(clip(value)),
					culprit !== null && h.p.class("font-mono text-xs/5 wrap-anywhere text-ink-2").children(clip(culprit)),
					h.dl.class("mt-1 flex flex-wrap gap-x-5 gap-y-0.5").children(
						fact("Service", clip(error.serviceName)),
						fact("Stored", count.toLocaleString("en-US")),
						unhandledCount > 0 && fact("Unhandled", unhandledCount.toLocaleString("en-US")),
						fact("First", timeOf(firstSeenAt)),
						fact("Last", timeOf(lastSeenAt)),
					),
				),
				TextButton(h).on("click", ErrorPageMessage.ClickedRefresh()).children("Refresh"),
			)
		}

		const facts = (error: ErrorDetail) => {
			const fact = (name: string, value: string | null) =>
				value !== null && h.div.key(name).class("flex min-w-0 gap-1.5 lg:justify-between lg:gap-4").children(h.dt.class("shrink-0 text-ink-3").children(name), h.dd.class("min-w-0 wrap-anywhere tabular-nums lg:text-right").children(clip(value)))
			const { transaction } = error.event
			return h.aside.attr("aria-label", "Facts of the error").class("border-b border-line px-4 py-3 md:px-6 lg:sticky lg:top-0 lg:order-1 lg:w-80 lg:shrink-0 lg:self-start lg:border-b-0 lg:px-5").children(
				h.dl.class("flex flex-wrap gap-x-5 gap-y-0.5 lg:block lg:space-y-1.5").children(
					fact("Level", error.level),
					fact("Caught", error.handled === null ? null : error.handled ? "yes" : "no"),
					fact("In", typeof transaction === "string" && transaction !== "" ? transaction : null),
					fact("Environment", error.environment),
					fact("Release", error.release),
					fact("From a page of", error.pageOrigin),
					fact("Trace ID", error.traceId),
					fact("Span ID", error.spanId),
				),
				h.p.class("mt-3 text-ink-3").children("For an agent or the terminal"),
				// The server made the ID of digits and letters, so a shell can take it.
				h.code.class("mt-0.5 block font-mono text-xs/5 select-all wrap-anywhere").children(`botel error ${error.eventId}`),
			)
		}

		const others = (selected: string) => {
			const row = (error: ErrorEventItem) =>
				h.li.key(error.eventId).class("relative flex flex-wrap gap-x-4 border-b border-line/50 py-1.5", error.eventId === selected ? "bg-raised" : "hover:bg-raised/50").children(
					h.a.attrs({ href: hrefOf(error.eventId), "aria-current": error.eventId === selected ? "true" : undefined }).class("w-40 shrink-0 pl-2 text-teal tabular-nums after:absolute after:inset-0").children(timeOf(error.timestamp)),
					h.span.class("min-w-0 flex-1 basis-60 truncate max-sm:pl-2").children(clip(error.value ?? error.type ?? "")),
					[error.environment, error.release, error.pageOrigin].filter((fact) => fact !== null).map((fact, index) => h.span.key(`${index}`).class("max-w-60 truncate text-ink-3 max-sm:pl-2").children(clip(fact))),
				)
			return Loaded(h, h.queries.errors, {
				what: "the errors of the group",
				retry: ErrorPageMessage.ClickedRefresh(),
				children: ({ items, more }) =>
					h.div.class("max-w-5xl").children(
						h.ol(items.map(row)),
						more._tag !== "End" &&
							h.div.class("flex flex-wrap items-center gap-4 pt-3").children(
								// It stays enabled while it loads, or it would lose the focus.
								TextButton(h).attr("aria-disabled", more._tag === "Loading" ? "true" : undefined).on("click", ErrorPageMessage.ClickedMore()).children(more._tag === "Loading" ? "Loading…" : "Load more"),
								more._tag === "Failed" && h.p.attr("role", "alert").class("text-warning").children(`Can't load more errors. ${explain(more.error)}`),
							),
					),
			})
		}

		const body = (error: ErrorDetail, group: ErrorGroupItem) => {
			const isNewest = group.lastEventId === error.eventId
			const sections = [
				...partsOf(error.event).map(({ id, title, content }) => ({ id, title, content: content(h) })),
				{ id: "group", title: `Errors of this group (${group.count.toLocaleString("en-US")})`, content: others(error.eventId) },
			]
			return h.div.class("flex flex-1 flex-col").children(
				header(error, group),
				h.div.class("flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 pb-3 md:px-6").children(
					group.count > 1 && h.nav.key("steps").attr("aria-label", "Other errors of the group").children(
						h.ul.class("flex gap-1.5").children(step("Newest", isNewest ? null : group.lastEventId), step("Newer", error.newerEventId), step("Older", error.olderEventId)),
					),
					h.p.key("time").attr("role", "status").class("text-ink-2 tabular-nums").children(timeOf(error.timestamp)),
					h.p.key("trace").class("sm:ml-auto").children(
						error.traceId === null
							? h.span.class("text-ink-2").children("It belongs to no trace")
							: error.isTraceStored
							? link("Show in the trace", AppRoute.Trace.href({ params: { traceId: error.traceId }, search: { span: error.spanId ?? undefined } }))
							: h.span.class("text-ink-2").children("Botel has no spans of its trace yet. SDKs send them after the error, and only if tracesSampleRate is set."),
					),
				),
				// Another error starts folded.
				h.div.key(error.eventId).class("flex flex-1 flex-col lg:flex-row").children(
					facts(error),
					h.div.class("min-w-0 flex-1 border-line lg:border-r").children(
						h.nav.attr("aria-label", "Parts of the error").class("sticky top-0 z-10 h-10 overflow-x-auto border-b border-line bg-page px-2 md:px-4").children(
							h.ul.class("flex h-full gap-1").children(
								sections.map(({ id, title }) =>
									h.li.key(id).class("shrink-0").children(h.a.attrs({ href: `#${id}`, rel: "external" }).class("flex h-full items-center px-2 text-ink-2 hover:text-ink focus-visible:-outline-offset-2").children(title))
								),
							),
						),
						sections.map(({ id, title, content }) =>
							h.section.key(id).id(id).attr("aria-labelledby", `${id}-title`).class("scroll-mt-10 border-b border-line px-4 py-5 md:px-6").children(
								h.h2.id(`${id}-title`).class("mb-2 text-base font-medium").children(title),
								content,
								id === "rest" && h.p.key("json").class("mt-3").children(h.a.attrs({ href: `/api/errors/events/${error.eventId}`, rel: "external" }).class("text-teal underline").children("Open the whole event as JSON")),
							)
						),
					),
				),
			)
		}

		const missing = (title: string, reason: string, ...links: ReadonlyArray<View.Input<typeof ErrorPageMessage.Type>>) =>
			Notice(h, {
				title,
				isPage: true,
				children: [h.p(reason), h.p.class("flex flex-wrap items-center gap-4").children(TextButton(h).on("click", ErrorPageMessage.ClickedRefresh()).children("Look again"), ...links, link("Go to the errors", AppRoute.Errors.href()))],
			})

		/** What is around the error by now. */
		const linksOf = ({ eventId }: ErrorDetail) => {
			const links = Option.getOrUndefined(AsyncResult.value(h.queries.links))?.data
			return links?.eventId === eventId ? { newerEventId: links.newerEventId, olderEventId: links.olderEventId, isTraceStored: links.isTraceStored } : {}
		}
		const shown = AsyncResult.value(h.queries.error)
		const failure = AsyncResult.error(h.queries.error)
		// The one before stays until the next one is here, but not if that fails.
		const isOther = Option.exists(shown, ({ data }) => data.eventId !== wanted)
		const isGone = Option.exists(failure, isNotFound) && (isOther || Option.isNone(shown)) || Option.exists(shown, ({ data }) => data.eventId === wanted && data.groupId !== groupId)
		const result: typeof h.queries.error = isOther && AsyncResult.isFailure(h.queries.error) ? AsyncResult.failure(h.queries.error.cause) : h.queries.error
		return h.div.class("flex flex-1 flex-col").children(
			Loaded(h, h.queries.group, {
				what: "the errors",
				isPage: true,
				retry: ErrorPageMessage.ClickedRefresh(),
				children: ({ data: [group] }) =>
					h.div.class("flex flex-1 flex-col").children(
						group === undefined
							? missing("Botel does not have this group of errors", "It may not have arrived yet, or it was deleted to make room for newer ones.")
							: isGone
							? missing("Botel does not have this error", "It was deleted to make room for newer ones, or it belongs to another group.", link("Show the newest one of the group", hrefOf(group.lastEventId)))
							: Loaded(h, result, { what: "the error", isPage: true, retry: ErrorPageMessage.ClickedRefresh(), children: ({ data }) => body({ ...data, ...linksOf(data) }, group) }),
					),
			}),
		)
	},
})

export const ErrorPage = ErrorPageNoDeps.pipe(
	Component.provide(Layer.mergeAll(GetErrorGroup.layer, GetError.layer, GetErrorLinks.layer, ListGroupErrors.layer).pipe(Layer.provide(BotelClient.layer), Layer.merge(Layer.merge(Refresh.layer, RefreshGroup.layer)))),
)

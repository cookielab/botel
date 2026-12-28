import { Clock, Layer, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { BotelClient, ListErrorGroups, ListErrorServices, ListServices } from "../client.ts"
import { ServiceNav } from "../components/ServiceNav.ts"
import { clip, ErrorSign, Loaded, Notice, Refresh, Severity, TextButton, Unhandled } from "../components/shared.ts"
import type { ErrorGroupItem } from "../domain.ts"
import { formatRelativeTime, formatTimestamp, plural } from "../format.ts"
import { AppRoute } from "../routes.ts"

const ErrorsPageMessage = UiSchema.TaggedEnum({ ClickedRefresh: {}, Ticked: { now: Schema.Number } })

const RANGES = [
	{ range: undefined, label: "24 hours", during: "in the last 24 hours" },
	{ range: "7d", label: "7 days", during: "in the last 7 days" },
	{ range: "all", label: "All", during: "stored" },
] as const

/** What the SDKs call an error. Anything else is a message that somebody sent on purpose. */
export const isError = (level: string) => level === "error" || level === "fatal"

/** h.lazy reuses the row while the group, service column and both displayed ages stay the same. */
const GroupRow = <M>(h: Html.H<M>, group: ErrorGroupItem, showService: boolean, last: string, first: string) => {
	const cell = "border-b border-line/50 px-2 py-2 align-top"
	const time = (date: Date, ago: string) => h.time.attrs({ datetime: date.toISOString(), title: date.toString() }).children(ago)
	const { groupId, type, value, culprit, level, count, unhandledCount, pageOrigin } = group
	const title = clip(type ?? value ?? "An error without a message")
	return h.tr.key(groupId).class("relative hover:bg-raised/50 has-focus-visible:bg-raised").children(
		h.td.class(cell, "pl-4 md:pl-6").children(
			h.div.class("flex items-center gap-2").children(
				isError(level) ? ErrorSign(h) : h.span.class("max-w-20 shrink-0 truncate").children(Severity(h, clip(level))),
				// The link covers the whole row.
				h.a.attrs({ href: AppRoute.ErrorGroup.href({ params: { groupId }, search: { event: group.lastEventId } }), title }).class("truncate font-medium after:absolute after:inset-0").children(title),
				unhandledCount > 0 && Unhandled(h),
			),
			type !== null && value !== null && h.p.class("line-clamp-2 wrap-anywhere").children(clip(value)),
			culprit !== null && h.p.class("truncate font-mono text-xs/5 text-ink-2").children(clip(culprit)),
			h.p.class("flex flex-wrap gap-x-3 text-xs text-ink-3", pageOrigin === null && "lg:hidden").children(
				showService && h.span.key("service").class("max-w-full truncate lg:hidden").children(clip(group.serviceName)),
				pageOrigin !== null && h.span.key("page").class("max-w-full truncate").children(`From a page of ${clip(pageOrigin)}`),
			),
		),
		showService && h.td.key("service").class(cell, "hidden truncate text-ink-2 lg:table-cell").children(clip(group.serviceName)),
		h.td.key("times").class(cell, "text-right tabular-nums").children(
			count.toLocaleString("en-US"),
			unhandledCount > 0 && unhandledCount < count && h.div.class("text-xs text-error").children(`${unhandledCount.toLocaleString("en-US")} unh.`, h.span.class("sr-only").children("andled")),
		),
		h.td.key("last").class(cell, "pr-4 text-right whitespace-nowrap text-ink-2 tabular-nums sm:pr-2").children(time(group.lastSeenAt, last)),
		h.td.key("first").class(cell, "hidden pr-4 text-right whitespace-nowrap text-ink-2 tabular-nums sm:table-cell md:pr-6").children(time(group.firstSeenAt, first)),
	)
}

const ErrorsPageNoDeps = Html.component({
	name: "ErrorsPage",
	props: Schema.Struct({ route: AppRoute.subset(["Errors"]) }),
	/** The time, for how long ago each error came. 0 until the first tick. */
	model: Schema.Struct({ now: Schema.Number }),
	message: ErrorsPageMessage,
	queries: {
		// First, because the requests take turns.
		groups: {
			query: ListErrorGroups,
			args: ({ props }) => props.route.search,
			// The groups of another service would mislead.
			dropPrevious: true,
		},
		services: { query: ListServices, args: () => ({}) },
		/** Without a filter the groups themselves already name the services. */
		older: {
			query: ListErrorServices,
			args: ({ props: { route: { search: { service, range } } } }) => service === undefined || range === undefined ? undefined : { range },
		},
	},
}).make({
	init: () => ({ now: 0 }),
	update: {
		ClickedRefresh: ($) => $.run(Refresh.make()),
		Ticked: (_, { now }) => ({ now }),
	},
	subscriptions: () => [
		Subscription.make("clock", Stream.tick("1 second").pipe(Stream.mapEffect(() => Clock.currentTimeMillis), Stream.map((now) => ErrorsPageMessage.Ticked({ now })))),
	],
	head: ({ props }) => [Head.title(props.route.search.service === undefined ? "Errors" : `Errors of ${clip(props.route.search.service)}`)],
	view: (h, { now }) => {
		const { search } = h.props.route
		const { service, range } = search
		const { during } = RANGES.find((one) => one.range === range)!
		const older = range === undefined ? [] : service === undefined
			? AsyncResult.getOrElse(h.queries.groups, () => ({ data: [] })).data.map(({ serviceName }) => serviceName)
			: AsyncResult.getOrElse(h.queries.older, () => ({ data: [] })).data
		const link = (label: string, href: string) => h.a.attr("href", href).class("text-teal underline").children(label)

		const table = (groups: ReadonlyArray<ErrorGroupItem>) => {
			const head = "sticky top-0 z-10 h-9 border-b border-line bg-page px-2 text-left font-normal text-ink-3"
			const ago = (time: Date) => (now === 0 ? formatTimestamp(time).slice(0, 8) : formatRelativeTime(time, now))
			return h.table.class("w-full table-fixed border-separate border-spacing-0").children(
				h.caption.class("sr-only").children("Groups of errors, the one with the latest error first. Each row links to its latest error"),
				h.thead(h.tr(
					h.th.attr("scope", "col").class(head, "pl-4 md:pl-6").children("Error"),
					service === undefined && h.th.key("service").attr("scope", "col").class(head, "hidden w-40 lg:table-cell").children("Service"),
					h.th.key("times").attr("scope", "col").class(head, "w-14 text-right sm:w-20").children("Times"),
					h.th.key("last").attr("scope", "col").class(head, "w-20 pr-4 text-right sm:w-24 sm:pr-2").children("Last"),
					h.th.key("first").attr("scope", "col").class(head, "hidden w-24 pr-4 text-right sm:table-cell md:pr-6").children("First"),
				)),
				h.tbody(groups.map((group) => h.lazy(GroupRow, group, service === undefined, ago(group.lastSeenAt), ago(group.firstSeenAt)))),
			)
		}

		const nothing = () =>
			service === undefined && range === "all"
				? Notice(h, {
					title: "No errors yet",
					children: [
						h.p("Botel shows the errors that a Sentry SDK sends. Give it the DSN ", h.code(`http://my_app@${globalThis.location?.host ?? "127.0.0.1:27686"}/1`), " with the name of your application. They appear here on their own."),
						h.p("Spans that failed are on the page of their trace, and logs of errors among the logs."),
						h.p(link("Read the API reference", AppRoute.Docs.href())),
					],
				})
				: Notice(h, {
					title: service === undefined ? `No errors ${during}` : `No errors of ${clip(service)} ${during}`,
					children: [
						h.p("Errors come from applications with a Sentry SDK. Spans that failed are on the page of their trace."),
						h.p.class("flex flex-wrap gap-x-4 gap-y-1").children(
							range !== "all" && h.span.key("all").children(link("Show errors of any age", AppRoute.Errors.href({ search: { service, range: "all" } }))),
							service !== undefined && h.span.key("services").children(link("Show the errors of all services", AppRoute.Errors.href({ search: { range } }))),
						),
					],
				})

		return h.div.class("flex flex-1 flex-col md:flex-row").children(
			ServiceNav(h, { services: AsyncResult.map(h.queries.services, ({ data }) => ({ data: [...new Set([...data, ...older])].sort() })), selected: service, hrefOf: (service) => AppRoute.Errors.href({ search: { ...search, service } }) }),
			h.section.class("min-w-0 flex-1").children(
				h.div.class("flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-2 md:px-6").children(
					h.h1.class("max-w-full truncate text-base font-medium").children(clip(service ?? "All services")),
					AsyncResult.isSuccess(h.queries.groups) &&
						h.p.key("count").attr("role", "status").class("text-ink-3").children(
							h.queries.groups.value.meta.truncated ? `The ${plural(h.queries.groups.value.data.length, "group")} with the latest errors` : `${plural(h.queries.groups.value.data.length, "group")} ${during}`,
						),
					h.nav.key("ranges").attr("aria-label", "Time").class("ml-auto").children(
						h.ul.class("flex").children(RANGES.map((one) =>
							h.li.key(one.label).children(
								h.a.attr("href", AppRoute.Errors.href({ search: { ...search, range: one.range } })).attr("aria-current", one.range === range ? "true" : undefined)
									.class("block rounded px-2 py-1", one.range === range ? "bg-raised font-medium text-ink" : "text-ink-2 hover:bg-raised/50 hover:text-ink").children(one.label),
							)
						)),
					),
					TextButton(h).key("refresh").on("click", ErrorsPageMessage.ClickedRefresh()).children("Refresh"),
				),
				Loaded(h, h.queries.groups, {
					what: "the errors",
					retry: ErrorsPageMessage.ClickedRefresh(),
					children: ({ data }) => (data.length > 0 ? table(data) : nothing()),
				}),
			),
		)
	},
})

export const ErrorsPage = ErrorsPageNoDeps.pipe(
	Component.provide(Layer.mergeAll(ListServices.layer, ListErrorGroups.layer, ListErrorServices.layer).pipe(Layer.provide(BotelClient.layer), Layer.merge(Refresh.layer))),
)

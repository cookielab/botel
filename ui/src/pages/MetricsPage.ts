import { Clock, Effect, Layer, Option, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Query, Router, Subscription, UiSchema } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import { BotelClient, GetMetricSeries, isRefusal, ListMetricAttributes, ListMetrics, ListServices } from "../client.ts"
import { MetricChart } from "../components/MetricChart.ts"
import { ServiceNav } from "../components/ServiceNav.ts"
import { clip, explain, isPlain, Loaded, Notice, Refresh, TextButton } from "../components/shared.ts"
import type { MetricAttributeItem, MetricItem, MetricSeriesItem } from "../domain.ts"
import { formatRelativeTime, plural } from "../format.ts"
import { DEFAULT_RANGE, filterText, identityOf, parseFilters, RANGE_NAMES, RANGES, typeOf, viewOf, viewsOf } from "../metrics.ts"
import { AppRoute } from "../routes.ts"

const MetricsPageMessage = UiSchema.TaggedEnum({
	SelectedGroup: { by: Schema.String },
	/** Whose values are offered as a filter. */
	SelectedKey: { key: Schema.String },
	SelectedValue: { value: Schema.String },
	SelectedView: { show: Schema.String },
	SelectedRange: { range: Schema.Literals(RANGE_NAMES) },
	ChoseGroup: { group: Schema.String },
	/** As the address has it. */
	RemovedFilter: { text: Schema.String },
	ClickedRefresh: {},
	Ticked: { now: Schema.Number },
})

/** A failed refresh still shows the last successful answer. */
const lastSuccess = <A, E>(result: AsyncResult.AsyncResult<A, E>) =>
	AsyncResult.isFailure(result) ? Option.getOrUndefined(result.previousSuccess) : AsyncResult.isSuccess(result) ? result : undefined

/** The next boundary in formatRelativeTime. Future points stay "just now" through their first second. */
const nextChange = (point: number, now: number) => {
	const age = now - point
	if (age < 1000) return point + 1000
	const unit = age < 60_000 ? 1000 : age < 3_600_000 ? 60_000 : age < 86_400_000 ? 3_600_000 : 86_400_000
	return now + unit - (age % unit)
}

const tickAt = (at: number) => Stream.fromEffect(Effect.gen(function* () {
	let now = yield* Clock.currentTimeMillis
	while (now < at) {
		yield* Effect.sleep(at - now)
		now = yield* Clock.currentTimeMillis
	}
	const visibility = yield* Query.Visibility
	if (!visibility.get()) {
		yield* Effect.callback<void>((resume) => {
			const unsubscribe = visibility.subscribe((visible) => {
				if (!visible) return
				unsubscribe()
				resume(Effect.void)
			})
			return Effect.sync(unsubscribe)
		})
		now = yield* Clock.currentTimeMillis
	}
	return MetricsPageMessage.Ticked({ now })
}))

/** Where the focus goes when the link that had it goes away with its filter or chart. */
const FilterSelect = Html.ref("MetricsPage.filter", "select")

const MetricsPageNoDeps = Html.component({
	name: "MetricsPage",
	props: Schema.Struct({ route: AppRoute.subset(["Metrics"]) }),
	model: Schema.Struct({
		/** The last clock tick. A newer answer brings its own time. */
		now: Schema.Number,
		key: Schema.String,
	}),
	message: MetricsPageMessage,
	queries: {
		// First, because the requests take turns.
		series: {
			query: GetMetricSeries,
			args: ({ props: { route: { search: { name, show: _, ...search } } } }) => (name === undefined ? undefined : { ...search, name }),
			// The lines of another metric or filter would mislead.
			dropPrevious: true,
			restore: false,
		},
		metrics: {
			query: ListMetrics,
			args: ({ props: { route: { search: { name, service } } } }) => (name === undefined ? { service } : undefined),
			dropPrevious: true,
		},
		services: { query: ListServices, args: () => ({}) },
		attributes: {
			query: ListMetricAttributes,
			args: ({ props: { route: { search: { name, show: _, by: __, ...search } } } }) => (name === undefined ? undefined : { ...search, name }),
		},
		values: {
			query: ListMetricAttributes,
			args: ({ model: { key }, props: { route: { search: { name, show: _, by: __, ...search } } } }) => (name === undefined || key === "" ? undefined : { ...search, name, key }),
			dropPrevious: true,
		},
	},
}).make({
	init: () => ({ now: 0, key: "" }),
	update: ($, message) => {
		const { search } = $.props.route
		const show = (changes: Partial<typeof search>) => Router.patchSearch(AppRoute, $.props.route, changes, { history: "push" }).pipe(Command.asNoop)
		const focusFilters = HtmlCommand.Focus.make({ ref: FilterSelect }).pipe(Command.asNoop)
		// These don't follow their links, because the router would send the focus to the top of the page.
		return MetricsPageMessage.match(message, {
			SelectedRange: ({ range }) => $.run(show({ range: range === DEFAULT_RANGE ? undefined : range })),
			ChoseGroup: ({ group }) => $.run(show({ by: undefined, attr: [...(search.attr ?? []), filterText(search.by!, group)] })).run(focusFilters),
			RemovedFilter: ({ text }) => $.run(show({ attr: search.attr?.filter((other) => other !== text) })).run(focusFilters),
			SelectedGroup: ({ by }) => $.run(show({ by: by || undefined })),
			SelectedKey: ({ key }) => $.evolve({ key }),
			SelectedValue: ({ value }) => $.evolve({ key: "" }).run(show({ attr: [...(search.attr ?? []), filterText($.model.key, value.slice(1))] })),
			SelectedView: ({ show: view }) => $.run(show({ show: view || undefined })),
			ClickedRefresh: () => $.run(Refresh.make()),
			Ticked: ({ now }) => $.evolve({ now }),
		})
	},
	subscriptions: ({ props, model, queries }) => {
		const answer = lastSuccess(queries.metrics)
		if (props.route.search.name !== undefined || !answer) return []
		const now = Math.max(model.now, answer.timestamp)
		let next = Infinity
		for (const metric of answer.value.data) {
			const at = nextChange(Date.parse(metric.lastPointAt), now)
			if (at < next) next = at
		}
		// Staggered points can cross hundreds of boundaries a second. Keep the one-second cadence.
		return [next < Infinity && Subscription.make("clock", Math.max(now + 1000, next), tickAt)]
	},
	head: ({ props: { route: { search: { name, service } } } }) => [
		Head.title(`${name === undefined ? "Metrics" : clip(name)}${service === undefined ? "" : ` of ${clip(service)}`}`),
	],
	view: (h, { now: tick, key }) => {
		const { search } = h.props.route
		const { service, name, by, attr = [], range = DEFAULT_RANGE } = search
		const link = (label: string, href: string) => h.a.attr("href", href).class("text-teal underline").children(label)
		const refresh = () => h.div.class("ml-auto").children(TextButton(h).on("click", MetricsPageMessage.ClickedRefresh()).children("Refresh"))

		// --- All metrics

		const table = (metrics: ReadonlyArray<MetricItem>) => {
			const now = Math.max(tick, lastSuccess(h.queries.metrics)?.timestamp ?? 0)
			const head = "sticky top-0 z-10 h-9 border-b border-line bg-page px-2 text-left font-normal text-ink-3"
			const cell = "border-b border-line/50 px-2 py-2 align-top"
			// Clip the text without making thousands of scroll containers in a full catalog.
			const ellipsis = "overflow-clip text-ellipsis whitespace-nowrap"
			return h.table.class("w-full table-fixed border-separate border-spacing-0").children(
				h.caption.class("sr-only").children("The metrics. Each row links to its chart"),
				h.thead(h.tr(
					h.th.attr("scope", "col").class(head, "pl-4 md:pl-6").children("Metric"),
					service === undefined && h.th.attr("scope", "col").class(head, "hidden w-40 md:table-cell").children("Service"),
					h.th.attr("scope", "col").class(head, "hidden w-32 sm:table-cell").children("Type"),
					h.th.attr("scope", "col").class(head, "hidden w-28 sm:table-cell").children("Unit"),
					h.th.attr("scope", "col").class(head, "hidden w-20 text-right sm:table-cell").children("Series"),
					h.th.attr("scope", "col").class(head, "w-24 pr-4 text-right md:pr-6").children("Last point"),
				)),
				h.tbody(metrics.map((metric) => {
					const lastPointAt = new Date(metric.lastPointAt)
					return h.tr.key(identityOf(metric)).class("relative hover:bg-raised/50 has-focus-visible:bg-raised").children(
						h.td.class(cell, "pl-4 md:pl-6").children(
							// The link covers the whole row.
							h.a.attrs({ href: AppRoute.Metrics.href({ search: { service: metric.serviceName, name: metric.name } }), title: clip(metric.name) }).class("block font-medium wrap-anywhere after:absolute after:inset-0 sm:overflow-clip sm:text-ellipsis sm:whitespace-nowrap").children(clip(metric.name)),
							metric.description !== null && h.p.class(ellipsis, "text-ink-2").children(clip(metric.description)),
							h.p.class("flex flex-wrap gap-x-3 text-xs text-ink-3 md:hidden").children(
								service === undefined && h.span.class("truncate").children(clip(metric.serviceName)),
								h.span.class("shrink-0 sm:hidden").children(typeOf(metric)),
								metric.unit !== null && h.span.class("max-w-1/3 shrink-0 truncate sm:hidden").children(clip(metric.unit)),
							),
						),
						service === undefined && h.td.class(cell, ellipsis, "hidden text-ink-2 md:table-cell").children(clip(metric.serviceName)),
						h.td.class(cell, "hidden text-ink-2 sm:table-cell").children(typeOf(metric)),
						h.td.class(cell, ellipsis, "hidden text-ink-2 sm:table-cell").children(clip(metric.unit ?? "")),
						h.td.class(cell, "hidden text-right text-ink-2 tabular-nums sm:table-cell").children(metric.seriesCount.toLocaleString("en-US")),
						h.td.class(cell, "pr-4 text-right whitespace-nowrap text-ink-2 tabular-nums md:pr-6").children(
							h.time.attrs({ datetime: metric.lastPointAt, title: lastPointAt.toString() }).children(formatRelativeTime(lastPointAt, now)),
						),
					)
				})),
			)
		}

		const list = () => h.section.class("min-w-0 flex-1").children(
			h.div.class("flex min-h-12 items-center gap-4 px-4 py-2 md:px-6").children(
				h.h1.class("truncate text-base font-medium").children(clip(service ?? "All services")),
				AsyncResult.isSuccess(h.queries.metrics) &&
					h.p.class("shrink-0 text-ink-3").children(
						h.queries.metrics.value.meta.truncated
							? `The first ${plural(h.queries.metrics.value.data.length, "metric")}${service === undefined ? ". Choose a service" : ""}`
							: `${plural(h.queries.metrics.value.data.length, "metric")} in 24 hours`,
					),
				refresh(),
			),
			Loaded(h, h.queries.metrics, {
				what: "the metrics",
				retry: MetricsPageMessage.ClickedRefresh(),
				children: ({ data }) =>
					data.length > 0
						? table(data)
						: service === undefined
						? Notice(h, {
							title: "No metrics yet",
							children: [
								h.p("Botel shows the metrics of the last 24 hours. Send some with an OpenTelemetry exporter for OTLP over HTTP, as JSON or protobuf, to the path ", h.code("/v1/metrics"), " of this address. They appear here on their own."),
								h.p(link("Read the API reference", AppRoute.Docs.href())),
							],
						})
						: Notice(h, {
							title: `No metrics of ${clip(service)}`,
							children: [h.p("The service has sent none in the last 24 hours."), h.p(link("Show all metrics", AppRoute.Metrics.href()))],
						}),
			}),
		)

		// --- One metric

		const one = (name: string) => {
			const filters = parseFilters(attr)
			const without = (index: number) => AppRoute.Metrics.href({ search: { ...search, attr: filters.flatMap(({ text }, other) => (other === index ? [] : [text])) } })
			const keysOf = <E>(result: AsyncResult.AsyncResult<{ readonly data: ReadonlyArray<MetricAttributeItem> }, E>) => AsyncResult.getOrElse(result, () => ({ data: [] as ReadonlyArray<MetricAttributeItem> })).data
			const attributes = keysOf(h.queries.attributes)
			const keys = attributes.map(({ key }) => key)
			const values = keysOf(h.queries.values)[0]
			const unread = [h.queries.attributes, h.queries.values].map((result) => (Option.isSome(AsyncResult.value(result)) ? undefined : Option.getOrUndefined(AsyncResult.error(result)))).find((error) => error !== undefined)
			const series = AsyncResult.getOrElse(h.queries.series, () => undefined)

			const select = (label: string, selected: string, options: ReadonlyArray<{ readonly id: string; readonly label: string }>, choose: (value: string) => typeof MetricsPageMessage.Type) =>
				// With a key, because some come and go, and another one would take over the element and its focus.
				h.label.key(label).class("flex min-w-0 items-center gap-2 text-ink-2").children(
					label,
					(label === "Filter by" ? h.select.ref(FilterSelect) : h.select).class("max-w-48 min-w-0 rounded border border-line bg-panel px-2 py-1 text-ink").value(selected).on("change", ({ value }) => choose(value)).children(
						options.map(({ id, label }) => h.option.key(id).attr("value", id).children(clip(label))),
					),
				)
			const named = (names: ReadonlyArray<string>) => names.map((name) => ({ id: name, label: name }))

			const viewSelect = (metrics: ReadonlyArray<MetricSeriesItem>) => {
				// Metrics with the same name can have other types. Each chart takes the view that it has.
				const views = new Map(metrics.flatMap((metric) => viewsOf(metric, by !== undefined)).map((view) => [view.id, view]))
				const first = new Set(metrics.map((metric) => viewOf(metric, by !== undefined, undefined).id))
				const selected = search.show !== undefined && views.has(search.show) ? search.show : first.size > 1 ? "" : [...first][0]!
				return select("Show", selected, [...(first.size > 1 ? [{ id: "", label: "What fits each" }] : []), ...views.values()], (show) => MetricsPageMessage.SelectedView({ show }))
			}

			const wider = RANGE_NAMES[RANGE_NAMES.indexOf(range) + 1]
			const rangeLink = (other: typeof range) => link(`Show ${RANGES[other].label}`, AppRoute.Metrics.href({ search: { ...search, range: other } }))
			const shorter = RANGE_NAMES[RANGE_NAMES.indexOf(range) - 1]

			const nothing = () =>
				Notice(h, {
					title: "No points in this time",
					children: [
						h.p(`${service === undefined ? "No service has" : `${clip(service)} has not`} sent this metric${filters.length > 0 ? " with these attributes" : ""} in the last ${RANGES[range].label.replace(/^1 /, "")}.`),
						h.p.class("flex flex-wrap gap-x-4 gap-y-1").children(
							wider !== undefined && rangeLink(wider),
							filters.length > 0 && link("Remove the filters", AppRoute.Metrics.href({ search: { ...search, attr: undefined } })),
							link(service === undefined ? "Show all metrics" : "Show the metrics of the service", AppRoute.Metrics.href({ search: { service } })),
						),
					],
				})

			const charts = (metrics: ReadonlyArray<MetricSeriesItem>, meta: { readonly from: string; readonly to: string; readonly step: number; readonly truncated: boolean }) =>
				h.div.children(
					meta.truncated && h.p.class("border-b border-line px-4 py-2 text-ink-2 md:px-6").children("There are more metrics with this name than these. Choose a service to see its own."),
					metrics.map((metric) => {
						const fact = (name: string, value: string) => h.div.key(name).class("flex min-w-0 gap-1.5").children(h.dt.class("text-ink-3").children(name), h.dd.class("min-w-0 truncate").children(clip(value)))
						return h.section.key(identityOf(metric)).attr("aria-label", `${clip(metric.serviceName)}, ${typeOf(metric)}${metric.unit === null ? "" : `, ${clip(metric.unit)}`}${metric.temporality === null ? "" : `, ${metric.temporality}`}`).class("border-b border-line px-4 py-4 last:border-b-0 md:px-6").children(
							metric.description !== null && h.p.class("mb-1 max-w-prose wrap-anywhere text-ink-2").children(clip(metric.description)),
							h.dl.class("mb-4 flex flex-wrap gap-x-5 gap-y-0.5").children(
								(service === undefined || metrics.length > 1) && fact("Service", metric.serviceName),
								fact("Type", typeOf(metric)),
								metric.unit !== null && fact("Unit", metric.unit),
								metrics.length > 1 && metric.temporality !== null && fact("Temporality", metric.temporality),
								// The number is that of all series, also with a filter.
								filters.length === 0 && fact("Series", metric.seriesCount.toLocaleString("en-US")),
							),
							metric.groups.length > 0
								? MetricChart(h, { key: identityOf(metric), props: { metric, meta, route: h.props.route }, onEmit: { ChoseGroup: ({ group }) => MetricsPageMessage.ChoseGroup({ group }) } })
								: h.p.class("text-ink-2").children(`${plural(metric.skippedPoints, "point")} arrived in this time, but none had a finite number as its value.`),
						)
					}),
				)

			const error = Option.getOrUndefined(AsyncResult.error(h.queries.series))
			const drawable = (series?.data ?? []).filter(({ groups }) => groups.length > 0)
			return h.section.class("min-w-0 flex-1").children(
				h.div.class("px-4 pt-2 md:px-6").children(
					h.a.attr("href", AppRoute.Metrics.href({ search: { service } })).class("text-teal hover:underline").children(service === undefined ? "All metrics" : `Metrics of ${clip(service)}`),
				),
				h.div.class("flex min-h-10 items-center gap-4 px-4 pb-2 md:px-6").children(h.h1.class("min-w-0 text-base font-medium wrap-anywhere").children(clip(name)), refresh()),
				h.div.class("flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-line px-4 pb-3 md:px-6").children(
					h.nav.attr("aria-label", "Time").children(
						h.ul.class("-mx-2 flex flex-wrap").children(RANGE_NAMES.map((other) =>
							h.li.key(other).children(
								h.a.attrs({ href: AppRoute.Metrics.href({ search: { ...search, range: other === DEFAULT_RANGE ? undefined : other } }), "aria-current": other === range ? "true" : undefined })
									.on("click", (press) => (isPlain(press) ? MetricsPageMessage.SelectedRange({ range: other }) : undefined), { preventDefault: true })
									.class("block rounded px-2 py-1", other === range ? "bg-raised font-medium text-ink" : "text-ink-2 hover:bg-raised/50 hover:text-ink")
									.children(RANGES[other].label),
							)
						)),
					),
					drawable.length > 0 && viewSelect(drawable),
					select("Group by", by ?? "", [{ id: "", label: "Nothing" }, ...named(by === undefined || keys.includes(by) ? keys : [by, ...keys])], (by) => MetricsPageMessage.SelectedGroup({ by })),
					select("Filter by", key, [{ id: "", label: "Attribute" }, ...named(keys.filter((key) => !filters.some((filter) => filter.key === key)))], (key) => MetricsPageMessage.SelectedKey({ key })),
					key !== "" && select("is", "", [
						{ id: "", label: AsyncResult.isFailure(h.queries.values) && values === undefined ? "Unknown" : values === undefined ? "Loading…" : values.valueCount > values.values.length ? `One of the ${values.values.length} most frequent values` : "Value" },
						// The server cuts longer ones, and only a whole one matches. The sign tells an empty value from none.
						...(values?.values ?? []).filter(({ value }) => value.length < 500).map(({ value }) => ({ id: `=${value}`, label: value === "" ? "empty" : value })),
					], (value) => MetricsPageMessage.SelectedValue({ value })),
					filters.length > 0 && h.ul.attr("aria-label", "Filters").class("flex min-w-0 flex-wrap gap-2").children(filters.map(({ text, key, value }, index) =>
						h.li.key(`${index}`).class("min-w-0").children(
							h.a.attrs({ href: without(index), "aria-label": `Remove the filter ${clip(key)} = ${clip(value)}`, title: clip(value) }).on("click", (press) => (isPlain(press) ? MetricsPageMessage.RemovedFilter({ text }) : undefined), { preventDefault: true }).class("flex items-center gap-2 rounded border border-line bg-panel px-2 py-1 hover:bg-raised").children(
								h.span.class("max-w-64 truncate").children(h.span.class("text-ink-2").children(`${clip(key)} = `), clip(value)),
								h.span.attr("aria-hidden", "true").class("text-ink-3").children("×"),
							),
						)
					)),
					unread !== undefined && h.p.attr("role", "status").class("w-full text-warning").children(`Can't read the attributes. ${explain(unread)}`),
				),
				isRefusal(error) && series === undefined
					? h.div.attr("role", "alert").children(
						Notice(h, {
							title: "This is too much to read at once",
							children: [
								h.p(`${clip(error.error)} The page doesn't ask again by itself.`),
								h.p.class("flex items-center gap-4").children(shorter !== undefined && rangeLink(shorter), TextButton(h).on("click", MetricsPageMessage.ClickedRefresh()).children("Try again")),
							],
						}),
					)
					: Loaded(h, h.queries.series, {
						what: "the metric",
						retry: MetricsPageMessage.ClickedRefresh(),
						children: ({ data, meta }) => {
							const found = data.filter(({ groups, skippedPoints }) => groups.length > 0 || skippedPoints > 0)
							return found.length > 0 ? charts(found, meta) : nothing()
						},
					}),
			)
		}

		return h.div.class("flex flex-1 flex-col md:flex-row").children(
			ServiceNav(h, { services: h.queries.services, selected: service, hrefOf: (service) => AppRoute.Metrics.href({ search: { ...search, service } }) }),
			name === undefined ? list() : one(name),
		)
	},
})

export const MetricsPage = MetricsPageNoDeps.pipe(
	Component.provide(Layer.mergeAll(ListServices.layer, ListMetrics.layer, GetMetricSeries.layer, ListMetricAttributes.layer).pipe(Layer.provide(BotelClient.layer), Layer.merge(Refresh.layer))),
)

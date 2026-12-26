import { Layer, Schema } from "effect"
import { Component, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { NavigationLinks } from "effect/ui/kit"
import { BotelClient } from "./client.ts"
import { Notice } from "./components/shared.ts"
import { AiCallPage } from "./pages/AiCallPage.ts"
import { AiCallsPage } from "./pages/AiCallsPage.ts"
import { DocsPage } from "./pages/DocsPage.ts"
import { ErrorPage } from "./pages/ErrorPage.ts"
import { ErrorsPage } from "./pages/ErrorsPage.ts"
import { LogsPage } from "./pages/LogsPage.ts"
import { MetricsPage } from "./pages/MetricsPage.ts"
import { TraceDetailPage } from "./pages/TraceDetailPage.ts"
import { TracesPage } from "./pages/TracesPage.ts"
import { AppRoute } from "./routes.ts"

const AppMessage = UiSchema.TaggedEnum({ ChangedRoute: { route: AppRoute } })

export const App = Html.component({
	name: "App",
	props: Schema.Struct({ route: AppRoute }),
	model: Schema.Struct({ route: AppRoute }),
	message: AppMessage,
}).make({
	init: ($) => ({ route: $.props.route }),
	update: (_, { route }) => ({ route }),
	subscriptions: ({ model }) => [Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route }))],
	head: () => [Head.titleTemplate((title) => `${title} - Botel`), HtmlHead.lang("en")],
	view: (h, { route }) => {
		const links = [
			{ label: "Traces", href: AppRoute.Traces.href(), active: route._tag === "Traces" || route._tag === "Trace" },
			{ label: "Errors", href: AppRoute.Errors.href(), active: route._tag === "Errors" || route._tag === "ErrorGroup" },
			{ label: "Logs", href: AppRoute.Logs.href(), active: route._tag === "Logs" },
			{ label: "Metrics", href: AppRoute.Metrics.href(), active: route._tag === "Metrics" },
			{ label: "AI calls", href: AppRoute.AiCalls.href(), active: route._tag === "AiCalls" || route._tag === "AiCall" },
			// A phone has no room for the second word.
			{ label: ["API", h.span.class("max-sm:sr-only").children("\u00a0reference")], href: AppRoute.Docs.href(), active: route._tag === "Docs" },
		]
		return h.div.class("flex min-h-dvh flex-col").children(
			// External, or the router would scroll there without moving the focus.
			h.a.attrs({ href: "#main", rel: "external" }).class("absolute -top-12 left-2 z-20 rounded bg-panel px-3 py-2 text-teal focus:top-1").children("Skip to content"),
			h.header.class("flex h-12 shrink-0 items-center gap-2 border-b border-line bg-panel px-4 sm:gap-5 md:px-6").children(
				h.span.class("text-base font-semibold text-teal").children("Botel"),
				NavigationLinks(h, {
					view: (navigation) =>
						navigation.root(h.nav.attr("aria-label", "Main").class("self-stretch")).children(
							navigation.list(h.ul.class("flex h-full sm:gap-1")).children(
								links.map(({ label, href, active }) =>
									navigation.item(h.li.key(href)).children(
										navigation.link({
											element: h.a.attr("href", href).class(
												"flex h-full items-center border-b-2 px-1 whitespace-nowrap sm:px-2",
												active ? "border-teal font-medium text-ink" : "border-transparent text-ink-2 hover:text-ink",
											),
											active,
										}).children(label),
									)
								),
							),
						),
				}),
			),
			h.main.id("main").attr("tabindex", "-1").class("flex flex-1 flex-col outline-none").children(
				AppRoute.match(route, {
					Traces: (route) => TracesPage(h, { key: AppRoute.printPath(route), props: { route } }),
					Trace: (route) => TraceDetailPage(h, { key: AppRoute.printPath(route), props: { route } }),
					Errors: (route) => ErrorsPage(h, { key: AppRoute.printPath(route), props: { route } }),
					ErrorGroup: (route) => ErrorPage(h, { key: AppRoute.printPath(route), props: { route } }),
					Logs: (route) => LogsPage(h, { key: AppRoute.printPath(route), props: { route } }),
					Metrics: (route) => MetricsPage(h, { key: AppRoute.printPath(route), props: { route } }),
					AiCalls: (route) => AiCallsPage(h, { key: AppRoute.printPath(route), props: { route } }),
					AiCall: (route) => AiCallPage(h, { key: AppRoute.printPath(route), props: { route } }),
					Docs: (route) => DocsPage(h, { key: AppRoute.printPath(route) }),
					NotFound: () => Notice(h, { title: "There is no such page", isPage: true, children: [h.a.attr("href", AppRoute.Traces.href()).class("text-teal underline").children("Go to the traces")] }),
				}),
			),
		)
	},
}).pipe(Component.provide(BotelClient.layer))

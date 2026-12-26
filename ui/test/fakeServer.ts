import { Effect, Layer } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { TestClock } from "effect/testing"
import { type Renderer, Router } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { App } from "../src/App.ts"
import { AppRoute } from "../src/routes.ts"

/** The answer of a list route. With a cursor there are more. */
export const list = (data: ReadonlyArray<unknown>, nextCursor: string | null = null) => ({ data, meta: { limit: 100, lookback: "1d", returned: data.length, truncated: nextCursor !== null, nextCursor } })

export type Answer = Response | Effect.Effect<Response>
/** Answers with `routes`, and everything else as the server does if it has nothing. Counts the requests by path, and keeps their addresses and the paths that only a refresh asked for. */
export const fakeServer = (routes: Record<string, (url: URL) => Answer> = {}) => {
	const requests: Record<string, number> = {}
	const asked: Array<URL> = []
	const refreshed: Array<string> = []
	const answers: Record<string, (url: URL) => Answer> = {
		"/api/services": () => Response.json({ data: ["mail", "shop"] }),
		...routes,
	}
	const client = HttpClient.make((request, url) =>
		Effect.suspend(() => {
			requests[url.pathname] = (requests[url.pathname] ?? 0) + 1
			asked.push(url)
			if (request.headers["x-botel-refresh"] !== undefined) refreshed.push(url.pathname)
			const answer = answers[url.pathname]?.(url) ?? Response.json({ error: "Trace not found" }, { status: 404 })
			return Effect.map(Effect.isEffect(answer) ? answer : Effect.succeed(answer), (response) => HttpClientResponse.fromWeb(request, response))
		})
	).pipe(HttpClient.mapRequestInput(HttpClientRequest.prependUrl("http://botel.test")))
	return { requests, asked, refreshed, layer: Layer.succeed(HttpClient.HttpClient, client) }
}

/** The filters of each request for `path`, in their order. */
export const filtersOf = (server: ReturnType<typeof fakeServer>, path: string) =>
	server.asked.filter(({ pathname }) => pathname === path).map(({ searchParams }) => [...searchParams].filter(([name]) => name !== "limit" && name !== "lookback").map(([, value]) => value).join(" "))

/** Opens the app at `url` and runs `steps`. `address` is what the address bar shows. */
export const open = <E>(
	url: string,
	server: ReturnType<typeof fakeServer>,
	steps: (play: Effect.Success<ReturnType<typeof mount>>, address: () => string) => Effect.Effect<void, E, Router.Router | TestHost.TestHost | Renderer.Renderer>,
) => {
	const history = Router.memoryHistory(url)
	return mount().pipe(
		Effect.flatMap((play) => steps(play, () => history.current().url)),
		Effect.scoped,
		Effect.provide(Layer.merge(Router.memory({ routes: AppRoute, history }), server.layer).pipe(Layer.provideMerge(TestHost.layer()), Layer.provideMerge(TestClock.layer()))),
		Effect.runPromise,
	)
}
const mount = () => HtmlPlay.make(App, Router.props(AppRoute))

export const text = (value: string | RegExp) => ({ name: value })
/** Goes where a link leads. The browser's router follows the click itself, which `browser.test.ts` checks. */
export const follow = (play: Effect.Success<ReturnType<typeof mount>>, name: string) =>
	Effect.flatMap(Router.Router, (router) => router.navigate(HtmlLocator.getByRole(play.root.container, "link", { name }).attrs!.href!)).pipe(Effect.andThen(TestHost.settle))
export const heading = (name: string) => HtmlLocator.role("heading", text(name))
export const busy = () => Response.json({ error: "the database is busy" }, { status: 503 })


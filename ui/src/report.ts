/** Reports the errors, page loads and clicks of the web app to the Botel that serves it. The page loads this before the app, and only if Botel observes itself. */
import * as Sentry from "@sentry/browser"

/** An app that fails in a loop says so this often until it is loaded again. */
const MOST_ERRORS = 20
let errorCount = 0

/** The SDK says `production` if nobody names an environment, and Botel knows none. */
const known = <E extends { environment?: string }>({ environment: _, ...event }: E) => event

/** What the page asks for again to stay up to date. Botel doesn't record it. */
const REFRESH = "botel.refresh"

const client = Sentry.init({
	dsn: `${location.protocol}//botel_web@${location.host}/1`,
	// The server adds its version to the address of this file.
	release: `botel@${new URL(import.meta.url).searchParams.get("version")}`,
	// Reports about reports count in no metric of Botel.
	transportOptions: { headers: { "x-botel-self": "1" } },
	sendClientReports: false,
	tracesSampleRate: 1,
	// Without a page load or click there is no span then, so what a page asks for again and again makes none.
	traceLifecycle: "static",
	tracePropagationTargets: [],
	integrations: (defaults) => [
		...defaults.filter(({ name }) => name !== "BrowserSession"),
		// Every trace and error that somebody opens would have a name of its own. And a quick Back is no redirect, or its requests
		// would be in the trace of the page before.
		Sentry.browserTracingIntegration({ enableInp: false, detectRedirects: false, beforeStartSpan: (span) => ({ ...span, name: span.name.replace(/^(\/\w+)\/.+/, `${span.op} $1/{id}`) }) }),
	],
	beforeSend: (event) => (++errorCount > MOST_ERRORS ? null : known(event)),
	beforeSendTransaction: (event) => {
		const spans = event.spans ?? []
		// The selected span is in the address, so each key in a waterfall is a navigation.
		if (event.contexts?.trace?.op === "navigation" && !spans.some(({ op, data }) => op === "http.client" && !data[REFRESH])) return null
		// The server records its requests itself, and the steps of a connection to this machine say nothing.
		return { ...known(event), spans: spans.filter(({ op }) => op !== "http.client" && !op?.startsWith("browser.")) }
	},
})

// Botel's span of a request goes below the page load or click that caused it.
client?.on("beforeOutgoingRequestSpan", (span, { input }) => {
	const page = Sentry.getActiveSpan()?.spanContext()
	if (!page || !Array.isArray(input)) return
	if (input[1]?.headers?.["x-botel-refresh"]) span.setAttribute(REFRESH, true)
	else input[1] = { ...input[1], headers: { ...input[1]?.headers, "x-botel-page-span": `00-${page.traceId}-${page.spanId}-01` } }
})

// Effect UI catches what fails in a view, and logs `[time] ERROR (#1):`, where that was, and the stack as a text.
const { log } = console
console.log = (...parts: ReadonlyArray<unknown>) => {
	log(...parts)
	const [title, where, stack] = parts
	if (typeof title !== "string" || typeof stack !== "string" || !/^\[[\d:.]+\] (ERROR|FATAL) /.test(title)) return
	const [, name = "Error", message = String(where)] = /^(\w+): (.*)/.exec(stack) ?? []
	Sentry.captureException(Object.assign(new Error(message), { name, stack }), { mechanism: { type: "effect", handled: false }, captureContext: { extra: { where } } })
}

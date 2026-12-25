# Botel for apps with a Sentry SDK

Botel is a local store for errors, traces, logs and metrics. A Sentry SDK sends them to it instead of to Sentry, and you read them in the browser, on the command line, or let a coding agent read them. You need no account.

You need a Botel that runs. `botel start` starts one, and prints its address as `url`: `http://127.0.0.1:27686`, unless you changed it.

## The DSN

An app that has a Sentry SDK needs only another DSN:

```text
http://shop@127.0.0.1:27686/1
```

`shop` is the name of the service in Botel. SDKs allow letters, digits and `_` in it. The number at the end means nothing, but SDKs want one.

## A page and a service in one trace

This is a whole app: a page with two buttons, and a service that refuses the larger order. It needs Node.js 22 or newer. Put these four files into an empty directory.

`index.html` is the page:

```html
<!doctype html>
<title>Shop</title>
<button value="20">Buy for 20</button>
<button value="500">Buy for 500</button>
<script type="module" src="/page.js"></script>
```

`page.js` runs in it:

```js
import * as Sentry from "@sentry/browser"

const service = "http://localhost:4000"

Sentry.init({
  dsn: "http://shop_page@127.0.0.1:27686/1",
  // Page loads, clicks that change the address, and requests become spans.
  integrations: [Sentry.browserTracingIntegration()],
  tracesSampleRate: 1,
  // Requests to these addresses carry the trace to the service.
  tracePropagationTargets: [service],
})

for (const button of document.querySelectorAll("button")) {
  button.onclick = () =>
    Sentry.startSpan({ name: "buy", op: "ui.action", attributes: { amount: Number(button.value) } }, async () => {
      const answer = await fetch(`${service}/orders?amount=${button.value}`, { method: "POST" })
      // Nobody catches this, so the SDK reports it.
      if (!answer.ok) throw new Error(`no receipt for the order of ${button.value}`)
    })
}
```

`instrument.mjs` starts the SDK of the service. It has to run before everything else:

```js
import * as Sentry from "@sentry/node"

Sentry.init({
  dsn: "http://shop_service@127.0.0.1:27686/1",
  tracesSampleRate: 1,
})
```

`service.mjs` is the service:

```js
import { createServer } from "node:http"
import * as Sentry from "@sentry/node"

// The page has another origin, so the browser asks first whether it may send the headers with the trace.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "sentry-trace, baggage",
}

function charge(amount) {
  if (amount > 100) throw new Error(`card declined for ${amount}`)
}

createServer((request, response) => {
  if (request.method === "OPTIONS") return response.writeHead(204, cors).end()
  const amount = Number(new URL(request.url, "http://localhost").searchParams.get("amount"))
  try {
    Sentry.startSpan({ name: "charge card", attributes: { "payment.amount": amount } }, () => charge(amount))
    response.writeHead(200, cors).end()
  } catch (error) {
    // What you catch yourself you have to report yourself.
    Sentry.captureException(error)
    response.writeHead(500, cors).end()
  }
}).listen(4000)
```

Install the SDKs, and Vite to serve the page. Then run the service in one terminal and the page in another:

```sh
npm install @sentry/browser@11 @sentry/node@11 vite@8
node --import ./instrument.mjs service.mjs
```

```sh
npx vite --port 5173 --strictPort
```

Open <http://localhost:5173> and click both buttons. The SDKs send within about 5 seconds.

## Look at it

**In the browser**, open <http://127.0.0.1:27686/errors>. There are two errors: "no receipt" from the page and "card declined" from the service. Open the second one. It shows the line in `service.mjs`, and **Show in the trace** opens its span `charge card`. A few rows above is the span `buy`, which is the click in the page that caused it.

**On the command line**, the answers are JSON:

```sh
botel errors
botel error <event-id>
botel traces shop_page
botel trace <trace-id>
```

`botel errors` prints the ID of the latest error of each group as `lastEventId`, and `botel error` its `traceId`. That trace has the spans of both services.

**A coding agent** gets the same through `botel mcp`. Register it once with `claude mcp add --scope user botel -- botel mcp` or `codex mcp add botel -- botel mcp`.

## In your own app

- **The page needs all four options** of `Sentry.init` above. Without `browserTracingIntegration` it sends errors, but no trace.
- **A service on another origin has to allow `sentry-trace` and `baggage`**, as above. Otherwise the browser blocks the request itself. Name in `tracePropagationTargets` only services that do.
- **A service with OpenTelemetry** reads `traceparent`. Add `propagateTraceparent: true` to the `Sentry.init` of whoever calls it, and `traceparent` to the headers that it allows. It sends its own spans to `http://127.0.0.1:27686/v1/traces`. The other way round, `@sentry/node` reads only `sentry-trace`, so a caller with OpenTelemetry begins another trace there.
- **Logs** need the option `enableLogs: true` and are sent with `Sentry.logger.info("...")`. One that is written while a request is handled belongs to its trace. The page of the trace shows it under **Logs**, and so does `botel trace-logs <trace-id>`. `Sentry.metrics.count("orders", 1)` sends a metric.
- **A name that a DSN can't have**, such as `web-shop`, is another option. It wins over the one in the DSN, which stays as it is. Tags are for errors and transactions, and attributes for the rest: `initialScope: { tags: { "service.name": "web-shop" }, attributes: { "service.name": "web-shop" } }`.
- **A short script** has to call `await Sentry.close()` at its end, or what waits is lost.
- **SDKs for other languages** take the same DSN. We have tested the one for Python.
- **Use it only in development.** Read the DSN from the environment, so that production keeps its own.
- Sessions, replays, profiles, attachments and source maps are not stored. In a minified build, stack traces have the names and lines of that.

## What personal data arrives

**The SDKs send personal data by default, and Botel stores it as it is.** It stays in the database on your machine until it expires, after a week unless you changed that. This is what they sent in a test, a `POST` with an error and with tracing on:

| SDK | By default | With the settings below |
|---|---|---|
| `@sentry/browser` 11 | The address with its query, the user agent | The user agent, on the spans of web vitals such as `Largest contentful paint` |
| `@sentry/browser` 10 | The same | The user agent |
| `@sentry/node` 11 | Cookies and all other headers, the address with its query, the IP address of the caller, the user agent, the name of the machine | The user agent |
| `@sentry/node` 10 | The same and the body of the request. A cookie named `sid` was not hidden | The body, the IP address, the user agent |
| `sentry-sdk` 3.1 for Python | Cookies and all other headers, the body, the address with its query, the IP address, the user agent, the name of the machine, local variables, the arguments of the command | The user agent and the arguments, on spans |
| `sentry-sdk` 2.78 for Python | The same, but cookies only if a local variable has them | Nothing of that |

The body was JSON, and Python sent it with Flask. Otherwise the SDKs hide what looks like a password or a token, by its name only. Error messages, breadcrumbs, and what the app sets itself, such as with `setUser`, are always sent.

Add these to the options that you have:

```js
Sentry.init({
  // ...
  dataCollection: { userInfo: false, cookies: false, httpHeaders: false, urlQueryParams: false, httpBodies: [], stackFrameVariables: false },
  // Only for @sentry/node: replaces the name of the machine.
  serverName: "dev",
})
```

```python
from sentry_sdk.integrations.argv import ArgvIntegration
off = {"mode": "off"}
sentry_sdk.init(
    # ...
    server_name="dev", disabled_integrations=[ArgvIntegration()],
    data_collection={"user_info": False, "cookies": off, "http_headers": {"request": off}, "url_query_params": off, "http_bodies": [], "stack_frame_variables": False},
)
```

To see all that an error has, run `botel whole-error <event-id>`. Look at the attributes of the spans too, with `botel trace <trace-id>`.

## If something is missing

- **Nothing arrives.** Compare the address in the DSN with the `url` of `botel status`. Then look at the requests to `/api/1/envelope/` in the network panel of the browser. For a service, add `debug: true` to `Sentry.init`.
- **The answer is 403.** Only pages on `localhost` and private addresses may send. For a page on `https://shop.test`, set `BOTEL_TRUSTED_HOSTS=shop.test` and run `botel restart`. No page can read anything from Botel.
- **The page may not connect.** If it has a content security policy, add `http://127.0.0.1:27686` to its `connect-src`.
- **An error comes only once.** SDKs drop one that is the same as the one before.
- **In a container**, `127.0.0.1` is the container. Use an address under which it reaches the machine, such as `host.docker.internal`. Botel listens on other addresses than `127.0.0.1` only with `BOTEL_OTEL_HOST=0.0.0.0`, and then the whole network can read it.

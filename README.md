# Botel

A local OpenTelemetry store for development, rewritten from [Motel](https://github.com/kitlangton/motel) in [Blood](https://github.com/anomalyco/blood). It stores traces, logs and metrics sent over OTLP or by Sentry's SDKs, and the errors of the latter. Traces, logs and the calls to language models are shown in the browser and in the terminal, and errors and metrics in the browser. Everything can be queried over HTTP, through MCP and on the command line, which has only the spans of calls to language models.

## Build and run

You need [Mise](https://mise.jdx.dev), Clang 16 or newer, and Linux (arm64 or x86-64-v3) or macOS 15 on arm64. Linux also needs LLD. Mise installs the rest.

```sh
mise trust
mise run build
mkdir -p ~/.local/bin && ln -s "$PWD/build/botel" ~/.local/bin/botel
botel start
```

The first build compiles SQLite, which takes about a minute. The link is for the commands below, which expect `botel` in your `PATH`, so `~/.local/bin` must be in it.

`botel start` runs one server in the background for all projects on the machine and returns once it stores telemetry. If it already runs, `start` only says so. If it runs at another address than the settings want, `start` fails, and `botel restart` moves it. `botel status` describes it, `botel stop` stops it and `botel restart` does both. They print JSON, except that `botel restart` opens the terminal interface if it has a terminal. `botel server` runs in the foreground instead, until Ctrl-C. The other commands don't start a second server beside it and don't stop it.

### Send telemetry

Point your OpenTelemetry exporters for OTLP over HTTP, with JSON or protobuf, at `http://127.0.0.1:27686/v1/traces`, `/v1/logs` and `/v1/metrics`. Most SDKs do that with two variables:

```sh
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:27686
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
```

Bodies may be compressed with gzip. gRPC and exponential histograms are not supported. [The guide for Blood apps](docs/blood-apps.md) has a complete one in Blood, and [the skill for agents](skills/botel-debug/SKILL.md) has examples for others, also for calls of the AI SDK.

### Use a Sentry SDK

Use this DSN. The name before the `@` becomes the name of the service. SDKs allow letters, digits and `_` in it, and any number at the end:

```js
Sentry.init({ dsn: "http://shop@127.0.0.1:27686/1" })
```

Its errors, transactions, spans, logs and metrics are stored, and everything else, such as sessions and replays, is discarded. Errors are grouped and have [pages of their own](#in-the-browser). All the rest is shown with what comes over OTLP.

**One trace from a page to its services** needs this in the page:

```js
const name = { "service.name": "web-shop" }
Sentry.init({
  dsn: "http://web_shop@127.0.0.1:27686/1",
  tracesSampleRate: 1,
  // The services that it calls, and the header that OpenTelemetry reads.
  tracePropagationTargets: ["http://localhost:4000"],
  propagateTraceparent: true,
  // A name that a DSN can't have. SDKs send tags with errors and transactions, and attributes with the rest.
  initialScope: { tags: name, attributes: name },
})
```

- A service on another origin has to allow the headers `traceparent`, `sentry-trace` and `baggage` in its answer to the preflight (`Access-Control-Allow-Headers`).
- `@sentry/node` needs `propagateTraceparent: true` too if it calls services with OpenTelemetry. The other way round, it reads only `sentry-trace`, so a caller with OpenTelemetry begins another trace there.

Pages on `localhost` and on private addresses may send. For a page on another host, such as `https://shop.test`, set `BOTEL_TRUSTED_HOSTS=shop.test`. No page can read anything from Botel, except its own.

**The SDKs send personal data by default, and Botel stores it as it is.** It stays in the database on your machine until it expires. This is what they sent in a test, a `POST` with an error and with tracing on:

| SDK | By default | Turned off as below |
|---|---|---|
| `@sentry/browser` 11 | The address with its query, the user agent | Nothing of that |
| `@sentry/browser` 10 | The same | The user agent |
| `@sentry/node` 11 | Cookies and all other headers, the address with its query, the IP address of the caller, the user agent, the name of the machine | The user agent |
| `@sentry/node` 10 | The same and the body of the request. A cookie named `sid` was not hidden | The body, the IP address, the user agent |
| `sentry-sdk` 3.1 for Python | Cookies and all other headers, the body, the address with its query, the IP address, the user agent, the name of the machine, local variables, the arguments of the command | The user agent and the arguments, on spans |
| `sentry-sdk` 2.78 for Python | The same, but cookies only if a local variable has them | Nothing of that |

The body was JSON, and Python sent it with Flask. Otherwise the SDKs hide what looks like a password or a token, by its name only.

```js
// serverName replaces the name of the machine in @sentry/node.
Sentry.init({ dsn, serverName: "dev", dataCollection: { userInfo: false, cookies: false, httpHeaders: false, urlQueryParams: false, httpBodies: [], stackFrameVariables: false } })
```

```python
from sentry_sdk.integrations.argv import ArgvIntegration
off = {"mode": "off"}
sentry_sdk.init(
    dsn=dsn, server_name="dev", disabled_integrations=[ArgvIntegration()],
    data_collection={"user_info": False, "cookies": off, "http_headers": {"request": off}, "url_query_params": off, "http_bodies": [], "stack_frame_variables": False},
)
```

What the application sets itself, such as with `setUser`, is always sent.

### In the browser

Open <http://127.0.0.1:27686>. The page lists the traces of each service and draws them as a waterfall. The arrow keys move through the spans, `+`, `-` and `0` zoom, and the address keeps what you see. **Errors** lists what failed and how often. An error has its stack traces with source lines and variables, what happened before it, and a link to its trace. **Logs** searches the logs of all services, **Metrics** draws counters, gauges, histograms and summaries over time, and **AI calls** shows the prompts, answers and tool calls that the AI SDK reports.

### In the terminal

`botel` without a command starts the server if necessary and lists the newest traces of a service. `Enter` goes to the waterfall of a trace and to a span, and `Esc` back. A call to a language model opens as a conversation: `h` and `l` fold a message, `Enter` shows all of it, and `v` shows the attributes instead. `Tab` shows the logs of the service, `[` and `]` change the service, `/` and `f` filter, `y` copies, `o` opens the browser and `?` shows all keys.

### Queries

Programs read the same data over HTTP:

```sh
curl http://127.0.0.1:27686/api/services
curl http://127.0.0.1:27686/api/traces
curl http://127.0.0.1:27686/api/traces/<trace-id>
curl http://127.0.0.1:27686/api/logs
curl http://127.0.0.1:27686/api/spans/<span-id>/logs
curl 'http://127.0.0.1:27686/api/traces/search?operation=checkout&status=error&attr.tenant=acme'
curl 'http://127.0.0.1:27686/api/spans/search?parentOperation=checkout&attrContains.db.statement=users'
curl 'http://127.0.0.1:27686/api/traces/stats?groupBy=operation&agg=p95_duration'
curl 'http://127.0.0.1:27686/api/ai/calls?model=gpt-5.4&text=refund'
curl http://127.0.0.1:27686/api/metrics
curl 'http://127.0.0.1:27686/api/metrics/series?name=http.server.request.duration&groupBy=attr.http.route'
curl http://127.0.0.1:27686/api/errors
curl 'http://127.0.0.1:27686/api/errors/events?groupId=<group-id>'
curl http://127.0.0.1:27686/api/errors/events/<event-id>/brief
```

`/docs` describes every route, `/openapi.json` does the same for programs, and `/api/docs` lists the documents for agents. The server reads all of them and the pages from the directory `web` beside its executable, so keep the two together.

The same data on the command line, as JSON:

```sh
botel services
botel traces <service> 10
botel trace <trace-id>
botel search-spans <service> checkout parent=order attr.tenant=acme
botel search-logs <service> "rate limit" attrContains.url=/api
botel trace-stats operation p95_duration <service>
botel facets traces attribute_keys
botel errors <service> lookback=7d
botel error <event-id>
botel metrics
botel metric-series http.server.request.duration <service> groupBy=attr.http.route lookback=6h
```

`botel help` lists all commands. They read the database file, so they also work while the server is stopped, except `span`. `""` as the service means all. `botel instructions` prints a text that tells an agent how to debug with Botel.

### MCP

`botel mcp` gives coding agents 26 tools for traces, logs, metrics, errors and calls to language models. Register it once, with the full path if `botel` isn't in your `PATH`:

```sh
claude mcp add --scope user botel -- botel mcp
codex mcp add botel -- botel mcp
```

It asks the server that `botel start` launched, also if that starts or moves later. If several servers run, it takes the one whose work directory contains that of the agent. `BOTEL_URL` in its environment names one instead: `claude mcp add --scope user botel -e BOTEL_URL=http://127.0.0.1:27700 -- botel mcp`. If that is a name and no address, such as `http://host.docker.internal:27686`, the server needs `BOTEL_TRUSTED_HOSTS=host.docker.internal`.

`skills/botel-debug` is a skill for coding agents. It explains how to debug an application with Botel. Copy the directory to where your agent looks for skills.

### Data and updates

The state directory, `~/.local/state/botel` by default, holds the database, the log `daemon.log`, and the list of running servers in `instances`. After an update of Botel run `botel restart`, because `botel start` keeps the old server if it still runs. The new one may have to upgrade a large database, which takes minutes. `start` and `restart` wait for that and say so. If you interrupt it, the server goes on.

### Botel in Botel

With `BOTEL_OTEL_ENABLED=1`, Botel records its own requests, their SQL statements, its logs and metrics as the service `botel`. The metrics say what it receives, stores and refuses, how long requests take and wait, and how much memory and disk it uses. Run `botel restart` with it if a server already runs. The pages don't record what they ask for only to stay up to date. If `BOTEL_OTEL_EXPORTER_ENDPOINT` names another server, it also gets the addresses of the requests, with the IDs and the texts that somebody searched for.

### Development

`mise run ci` runs every check, the same way CI does. It downloads a browser for the tests of the pages, which on Linux needs [some libraries](https://playwright.dev/docs/browsers#install-system-dependencies). `pnpm dev` in `web/` serves the pages while you change them, with the data of the server at `BOTEL_URL`, by default the one on port 27686. `mise run archive` packs an archive for machines without a compiler, which must be [built on Debian 13](docs/toolchain.md#archive). `mise run bench` measures ingest and search, and tests retention over a hundred rounds.

## Settings

| Variable | Default |
|---|---|
| `BOTEL_OTEL_BASE_URL` | `http://127.0.0.1:27686` |
| `BOTEL_OTEL_HOST` | The host in the base URL. Must be an IPv4 address or `localhost` |
| `BOTEL_OTEL_PORT` | The port in the base URL |
| `BOTEL_OTEL_DB_PATH` | `telemetry.sqlite` in the state directory |
| `BOTEL_OTEL_TRACE_LOOKBACK_MINUTES` | `1440`. How far back `/api/services`, the query commands and the terminal interface look |
| `BOTEL_OTEL_SERVICE_NAME` | `botel-otel-tui`. The service that query commands ask about if they get none, and that the terminal interface opens with instead of the last one |
| `BOTEL_OTEL_TRACE_LIMIT` | `100`. Most traces that a query command prints and the terminal interface lists |
| `BOTEL_OTEL_LOG_LIMIT` | `80`. Most spans or logs that a query command prints, and most logs of a service in the terminal interface |
| `BOTEL_OTEL_RETENTION_HOURS` | `168`. Older logs, traces, errors and points of metrics are deleted. The age of a trace counts from its last span, and points go up to ten minutes later |
| `BOTEL_OTEL_MAX_DB_SIZE_MB` | `1024`. Above it, the oldest logs, traces, errors and points of metrics are deleted. First goes what web pages have sent, until it has an eighth, then metrics of services beyond a half and their errors beyond a quarter. The write-ahead log beside the database is not part of it |
| `BOTEL_OTEL_RETENTION_TRACE_BATCH` | `100`. Most traces deleted in one transaction |
| `BOTEL_OTEL_RETENTION_LOG_BATCH` | `5000`. Most logs deleted in one transaction |
| `BOTEL_OTEL_RETENTION_INTERVAL_SECONDS` | `10`. Pause between two rounds of cleaning up |
| `BOTEL_OTEL_ENABLED` | Off. `1` makes the server record its own requests, logs and metrics |
| `BOTEL_OTEL_EXPORTER_ENDPOINT` | This server. Another OTLP server for them, such as `http://127.0.0.1:4318`, with an IPv4 address or `localhost` |
| `BOTEL_TRUSTED_HOSTS` | None. Host names with commas between them, such as `shop.test,devbox`. Their pages may send with a Sentry SDK, and Botel can be opened and queried under these names. Without it, Botel answers queries only under an IP address or `localhost`. `null` stands for pages without a host, such as files. Name only hosts that you control |
| `BOTEL_RUNTIME_DIR` | The state directory: `$XDG_STATE_HOME/botel`, or `~/.local/state/botel`. Another one, with another port, gives a second, separate daemon |
| `BOTEL_URL` | The server that `botel mcp` asks. By default it finds one that runs. If it has a name instead of an address, set `BOTEL_TRUSTED_HOSTS` for the server |

The server creates the database and its directory. It upgrades a database from an older Botel, and refuses one that another program or a newer Botel made.

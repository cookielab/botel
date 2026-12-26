# Botel

Botel is a local OpenTelemetry and Sentry telemetry store for development and coding agents. It ships as one native executable backed by SQLite, rewritten from [Motel](https://github.com/kitlangton/motel) in [Blood](https://github.com/anomalyco/blood).

Botel collects traces, logs, metrics, Sentry errors, and AI SDK calls over OTLP/HTTP or a Sentry DSN without a separate database or collector stack.

| Interface | What it includes |
|---|---|
| Web UI (`http://127.0.0.1:27686`) | Trace waterfalls, grouped Sentry errors with stack traces, log search, metric charts, AI SDK conversations, and API docs |
| Terminal UI (`botel`) | Live trace list, trace waterfalls, span attributes, AI SDK conversations, and service logs |
| MCP server (`botel mcp`) | 26 tools for coding agents to query traces, spans, logs, metrics, errors, and AI calls |
| CLI (`botel <command>`) | JSON queries for services, traces, spans, logs, metrics, facets, and errors that read SQLite directly |
| HTTP API (`/api/*`) | Query endpoints documented at `/docs` and `/openapi.json` |

## Quick start

### Run with Docker

Multi-arch images for `amd64` and `arm64` are published to `cookielab/botel`, `public.ecr.aws/cookielab/botel`, and `ghcr.io/cookielab/botel`. Tag the image with a [release version](https://github.com/cookielab/botel/releases), since there is no `latest` tag:

```sh
docker run -d --name botel \
  -p 127.0.0.1:27686:27686 \
  -v botel:/data \
  cookielab/botel:0.0.1
```

Open <http://127.0.0.1:27686> in your browser, run CLI commands against the container, or register it as an MCP server:

```sh
docker exec botel botel services
claude mcp add --scope user botel -- docker exec -i botel botel mcp
```

Botel has no authentication, so bind the published port to `127.0.0.1`. Other containers on the same Docker network can send telemetry to `http://botel:27686`. To query Botel under that hostname too, pass `-e BOTEL_TRUSTED_HOSTS=botel`. The container runs `botel server`, so the terminal UI cannot attach to it.

### Build from source

Building from source requires [Mise](https://mise.jdx.dev), Clang 16 or newer, LLD, and Linux on `arm64` or `x86-64-v3`. Blood also builds for macOS 15 on `arm64`, though Botel has not been tested there. Mise installs Blood, Node.js, pnpm, and SQLite.

```sh
mise trust
mise run build
mkdir -p ~/.local/bin && ln -s "$PWD/build/botel" ~/.local/bin/botel
botel start
```

The first build compiles SQLite from source and takes about a minute. Keep `build/web` next to the `botel` executable, because the server loads the web UI, OpenAPI schema, and agent docs from `web` beside its binary. Ensure `~/.local/bin` is in your `PATH`.

## Sending telemetry

### OpenTelemetry over OTLP/HTTP

Point OTLP/HTTP exporters at `http://127.0.0.1:27686/v1/traces`, `/v1/logs`, and `/v1/metrics`. Most SDKs read these two environment variables:

```sh
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:27686
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
```

Botel accepts JSON and protobuf payloads, with or without gzip compression. gRPC and exponential histograms are not supported.

See [the Blood apps guide](docs/blood-apps.md) for a complete Blood example, and [the agent debug skill](skills/botel-debug/SKILL.md) for Effect and AI SDK examples.

### Sentry SDKs

Configure any Sentry SDK with a Botel DSN. The value before `@` becomes the service name, using letters, digits, and `_`, and the path takes any numeric project ID:

```js
Sentry.init({ dsn: "http://shop@127.0.0.1:27686/1" })
```

Botel stores errors, transactions, spans, logs, and metrics, and discards other envelope items such as sessions and replays. Errors are grouped and shown under **Errors** in the web UI. Transactions, spans, logs, and metrics appear alongside OTLP data.

Browser pages on `localhost`, `*.localhost`, `[::1]`, and private IPv4 addresses can send Sentry envelopes directly. To allow a page on another host, such as `https://shop.test`, set `BOTEL_TRUSTED_HOSTS=shop.test`. Cross-origin pages cannot read data from Botel.

See [the Sentry apps guide](docs/sentry-apps.md) for a browser-to-service distributed trace setup and details on personal data that Sentry SDKs send by default. Botel stores payloads as sent in your local SQLite file until they expire.

### AI SDK calls

Botel detects [AI SDK](https://ai-sdk.dev) spans automatically from `ai.*` attributes and AI SDK 7 `gen_ai.operation.name` spans. Prompts, responses, tool calls, and token usage are indexed for the web UI, terminal UI, HTTP API, and MCP tools. See [the agent debug skill](skills/botel-debug/SKILL.md#calls-to-language-models) for AI SDK 7 setup and `sessionId` tagging.

## Coding agents

### MCP server

`botel mcp` serves 26 MCP tools over stdio for inspecting traces, spans, logs, metrics, errors, AI calls, and built-in docs. Register it once with your coding agent, using the full path to `botel` if it is not in your `PATH`:

```sh
claude mcp add --scope user botel -- botel mcp
codex mcp add botel -- botel mcp
```

By default, `botel mcp` locates the running `botel start` daemon automatically, even if the daemon starts or restarts on a different port later. When several daemons run on the same machine, it picks the one whose working directory contains the agent's working directory.

To point `botel mcp` at a specific server, set `BOTEL_URL`:

```sh
claude mcp add --scope user botel -e BOTEL_URL=http://127.0.0.1:27700 -- botel mcp
```

If `BOTEL_URL` uses a hostname instead of an IP address, such as `http://host.docker.internal:27686`, add that hostname to `BOTEL_TRUSTED_HOSTS` on the server.

### Agent debugging skill

[`skills/botel-debug`](skills/botel-debug) provides a structured debugging workflow for coding agents. Copy that directory into the folder where your agent loads skills. You can also run `botel instructions` to print agent debugging instructions, or query `/api/docs` on a running server.

## Inspecting telemetry

### Web UI

Open <http://127.0.0.1:27686> in a browser:

- **Traces.** Per-service trace list and span waterfall. Move through spans with arrow keys, zoom with `+`, `-`, and `0`, and copy the URL to share the exact view.
- **Errors.** Grouped Sentry exceptions with occurrence counts, stack traces with source lines and local variables when available, breadcrumbs, and links to the parent trace.
- **Logs.** Full-text and attribute search across all services.
- **Metrics.** Time-series charts for counters, gauges, histograms, and summaries, with attribute filtering and grouping.
- **AI calls.** Prompts, model responses, tool calls, and token statistics for AI SDK spans.
- **API reference.** Route documentation at `/docs` and machine-readable OpenAPI schema at `/openapi.json`.

### Terminal UI

Run `botel` with no arguments, or `botel tui`, to open the terminal interface. It starts the background server if needed and shows the newest traces for a service.

| Key | Action |
|---|---|
| `Enter` / `Esc` | Open trace waterfall, span, or full AI message, and navigate back |
| `h` / `l` | Collapse or expand spans and AI conversation messages |
| `v` | Switch between conversation view and raw attributes on an AI span |
| `Tab` | Switch between traces and service logs |
| `[` / `]` | Switch service |
| `/` / `f` | Filter traces or spans, including `:error` and `:ai <words>`, or filter by span attribute |
| `y` / `c` | Copy IDs, attribute values, or messages, or copy agent instructions |
| `o` / `O` | Open the current trace or the web UI in the browser |
| `?` | Show all keyboard shortcuts |

The terminal UI exits with an error if a foreground `botel server` is already running on the same configuration, because it will not stop or replace a foreground server. Stop `botel server` with Ctrl-C first, or use the web UI and CLI commands instead.

### Command line

CLI query commands print formatted JSON and read the SQLite database directly, so they work even while the server is stopped, except `botel span`. Pass `""` as the service name to query all services. For AI SDK calls, the CLI queries their underlying spans through `search-spans` and `trace`. Run `botel help` to list every command.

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

### HTTP API

All query routes are available over HTTP, documented at `/docs`, `/openapi.json`, and `/api/docs`:

```sh
# Services, traces, and spans
curl http://127.0.0.1:27686/api/services
curl http://127.0.0.1:27686/api/traces
curl http://127.0.0.1:27686/api/traces/<trace-id>
curl 'http://127.0.0.1:27686/api/traces/search?operation=checkout&status=error&attr.tenant=acme'
curl 'http://127.0.0.1:27686/api/spans/search?parentOperation=checkout&attrContains.db.statement=users'
curl 'http://127.0.0.1:27686/api/traces/stats?groupBy=operation&agg=p95_duration'

# Logs
curl http://127.0.0.1:27686/api/logs
curl http://127.0.0.1:27686/api/spans/<span-id>/logs

# AI calls
curl 'http://127.0.0.1:27686/api/ai/calls?model=gpt-5.4&text=refund'

# Metrics
curl http://127.0.0.1:27686/api/metrics
curl 'http://127.0.0.1:27686/api/metrics/series?name=http.server.request.duration&groupBy=attr.http.route'

# Errors
curl http://127.0.0.1:27686/api/errors
curl 'http://127.0.0.1:27686/api/errors/events?groupId=<group-id>'
curl http://127.0.0.1:27686/api/errors/events/<event-id>/brief
```

## Server lifecycle and storage

One background daemon serves all projects on the machine:

| Command | Behavior |
|---|---|
| `botel start` | Starts the background daemon, waits until it accepts telemetry, and prints JSON. Reports the existing server if already running. Fails if a server runs at a different address than configured. |
| `botel status` | Prints server status, URL, PID, database path, and log path as JSON. |
| `botel stop` | Stops the background daemon and prints JSON. |
| `botel restart` | Restarts the background daemon with the current binary and settings. Opens the terminal UI when attached to a terminal, otherwise prints JSON. |
| `botel server` | Runs the server in the foreground until Ctrl-C. Daemon commands do not start a second server beside it and do not stop it. |

The state directory defaults to `~/.local/state/botel`, or `$XDG_STATE_HOME/botel` when set. It stores the SQLite database `telemetry.sqlite`, the daemon log `daemon.log`, and the `instances` registry of running daemons.

The server creates the database and its directory automatically. It upgrades databases from older Botel versions and refuses databases created by other programs or newer Botel versions.

After updating Botel, run `botel restart`, because `botel start` leaves an older running daemon in place. Upgrading a large database may take several minutes. `start` and `restart` report progress while waiting, and the server finishes the upgrade even if you interrupt the command.

## Configuration

| Variable | Default | Description |
|---|---|---|
| `BOTEL_OTEL_BASE_URL` | `http://127.0.0.1:27686` | Base server URL. Falls back to `BOTEL_OTEL_QUERY_URL`, then `BOTEL_OTEL_COLLECTOR_URL`, for Motel compatibility. |
| `BOTEL_OTEL_HOST` | Host in base URL | Bind address. Must be an IPv4 address or `localhost`. |
| `BOTEL_OTEL_PORT` | Port in base URL | Bind port. |
| `BOTEL_OTEL_DB_PATH` | `<state_dir>/telemetry.sqlite` | Path to the SQLite database file. |
| `BOTEL_RUNTIME_DIR` | `$XDG_STATE_HOME/botel` or `~/.local/state/botel` | State directory for the database, logs, and daemon registry. Set a distinct directory and port to run a second isolated daemon. |
| `BOTEL_URL` | Auto-discovered | Target server URL for `botel mcp` and `pnpm dev` in `ui/`. If set to a hostname rather than an IP address, add it to `BOTEL_TRUSTED_HOSTS` on the server. |
| `BOTEL_TRUSTED_HOSTS` | Empty | Comma-separated hostnames, such as `shop.test,devbox`, whose browser pages may send Sentry envelopes and under which Botel may be queried. Without this, Botel accepts queries only by IP address or `localhost`. Use `null` for pages without a host, such as local files. Add only hosts you control. |
| `BOTEL_OTEL_TRACE_LOOKBACK_MINUTES` | `1440` | Lookback window in minutes for `/api/services`, the terminal UI, and CLI commands for services, traces, spans, facets, and metric lists. Log commands have no lookback limit; error commands and `metric-series` accept `lookback=`. |
| `BOTEL_OTEL_SERVICE_NAME` | `botel-otel-tui` | Default service for CLI query commands when omitted, and initial service opened by the terminal UI instead of the last viewed service. |
| `BOTEL_OTEL_TRACE_LIMIT` | `100` | Maximum traces returned by CLI query commands and listed in the terminal UI. |
| `BOTEL_OTEL_LOG_LIMIT` | `80` | Maximum spans or logs returned by CLI query commands, and maximum logs per service in the terminal UI. |
| `BOTEL_OTEL_RETENTION_HOURS` | `168` | Age limit in hours before logs, traces, errors, and metric points are deleted. Trace age counts from the last span, and metric points expire up to 10 minutes past the cutoff. |
| `BOTEL_OTEL_MAX_DB_SIZE_MB` | `1024` | Database size cap in MB, excluding the write-ahead log. When exceeded, Botel evicts browser-sent telemetry down to 12.5% of the cap, then service metrics down to 50%, then service errors down to 25%, then the oldest remaining data. |
| `BOTEL_OTEL_RETENTION_TRACE_BATCH` | `100` | Maximum traces deleted in a single maintenance transaction. |
| `BOTEL_OTEL_RETENTION_LOG_BATCH` | `5000` | Maximum logs deleted in a single maintenance transaction. |
| `BOTEL_OTEL_RETENTION_INTERVAL_SECONDS` | `10` | Delay in seconds between retention and cleanup runs. |
| `BOTEL_OTEL_ENABLED` | Off | Set to `1` to record Botel's own requests, SQL statements, logs, and metrics. |
| `BOTEL_OTEL_EXPORTER_ENDPOINT` | This server | Alternative OTLP/HTTP endpoint for Botel's self-observation telemetry, such as `http://127.0.0.1:4318`. Must use `http://` with an IPv4 address or `localhost`. |

## Self-observation

Set `BOTEL_OTEL_ENABLED=1` and run `botel restart` to record Botel's own activity:

- The server reports its HTTP requests, SQL statements, logs, and metrics under service `botel`. Its metrics track ingest volume, refusals, request latency, queue wait time, memory use, and disk use.
- The web UI reports its errors, page loads, and clicks under service `botel_web`, correlated with the API requests they trigger. Background polling requests are excluded.

Self-observation records request URLs, including trace IDs and search text. If `BOTEL_OTEL_EXPORTER_ENDPOINT` points to another server, those request URLs are sent there and `botel_web` reporting is disabled.

## Development

- `mise run ci` runs type checks, linting, unit tests, the build, smoke tests, and Playwright web tests. On Linux, Playwright requires [system libraries](https://playwright.dev/docs/browsers#install-system-dependencies).
- `pnpm dev` in `ui/` runs the frontend dev server against the Botel instance at `BOTEL_URL`, defaulting to `http://127.0.0.1:27686`.
- `mise run bench` benchmarks ingest and search and tests retention over 100 rounds.
- `mise run bench:stacks` compares Botel, Motel, Grafana LGTM, Jaeger, OpenObserve, VictoriaLogs, VictoriaTraces and VictoriaMetrics on Linux with Docker Compose and cgroup v2. Use `mise run bench:stacks mixed` to compare total CPU and RAM for Botel, LGTM and the three Victoria services running together, and `mise run bench:stacks concurrent` to measure their latency while spans, logs and metrics are written and read at the same time. Each run saves its CSV and Markdown report under `build/bench-stacks/`. See [write percentiles, read latency, CPU and RAM](docs/bench-stacks.md).
- `mise run release:archive` builds a portable archive for machines without a compiler. Archives must be [built on Debian 13](docs/toolchain.md#archive).

See [docs/architecture.md](docs/architecture.md) for system design and [docs/toolchain.md](docs/toolchain.md) for toolchain, sanitizer, and release details.

## License

[MIT](LICENSE). Rewritten from [Motel](https://github.com/kitlangton/motel).

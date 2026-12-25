# Delivery plan

Merged from two independent plans, by Opus 5.6 and Astra 6.3. It had 24 chunks. Eleven were added on the way, so here are 35, by phase. Each chunk is one pull request into `main`, built in the shared checkout after the previous one has merged.

## Rules for every chunk

- Write or update the chunk's spec in `docs/specs/` before the code. Check the result against it at the end.
- `blood check`, `blood lint`, `blood test` and `blood build` pass. Once `web/` exists, so do its typecheck, tests and production build.
- Run the built binary end to end and put the commands and output in the pull request. UI changes include screenshots.
- Ported tests keep Motel's names. `docs/parity.md` accounts for all 192 upstream declarations: ported, adapted or dropped with a reason.
- Tests are never skipped because a tool is missing. A missing tool fails CI.
- The Forgejo `docker` runner is amd64, so CI covers amd64. The build machine covers arm64: the author runs all gates there before pushing.
- Two reviewers, Opus 5.6 and Astra 6.3, at most five rounds. Merge by fast-forward when CI is green and no valid finding is open.
- Routes, commands and navigation appear only when they work.

## Phase 1: Motel port

| ID | Delivers | Needs | Done when |
|---|---|---|---|
| 1.1 | Package, pinned tools, the static SQLite library, `botel server` with `/api/health`, environment config, Forgejo CI | | CI prints its architecture. The binary answers health on arm64 and amd64 |
| 1.2a | The `sqlite` package: FFI binding, one writer and several readers, the `sql.Db` layer, deadlines | 1.1 | Its tests pass, also with AddressSanitizer. Readers answer while another process holds the write lock, and the writer waits for it |
| 1.2b | First slice: JSON traces in, summaries and trace detail out. Database access that does not block HTTP. `web/` with the API contract and the end-to-end tests | 1.2a | An OpenTelemetry JS app exports a trace and `curl` reads it back, also after a restart. Health answers during a slow query and while the writer waits for a lock |
| 1.3 | Logs, protobuf for both signals, ID normalisation, basic `/api/logs`, larger body limit | 1.2 | `otlp.test.ts` passes. JSON and protobuf give equal results, including nested key-value lists. OpenTelemetry JS exporters work in both encodings |
| 1.4 | Retention by age and size, orphan cleanup, summary reconciliation, full-text indexes and their reclaim, ingest benchmarks. With them, Motel's cache, memory map, WAL size and `temp_store = MEMORY` settings and its `PRAGMA optimize` | 1.3 | Index size stays bounded over 100 replace rounds and live rows survive the cap. Reclaim never fails an ingest request |
| 1.5 | Trace and span search, trace stats, attribute filters, cursors, `openapi.json` generated from the contract, search benchmark | 1.4 | `httpListPolicy.test.ts` and the matching store tests pass. Paging returns every trace once |
| 1.6 | Log search and stats, logs per trace and span, facets | 1.5 | The log, severity, stats and facet tests pass |
| 1.7 | AI calls, AI text search, docs endpoints, `botel-debug` skill | 1.6 | `domain.test.ts` and the AI tests pass. A real AI SDK call with a mock model appears in `/api/ai/calls` |
| 1.7b | AI SDK 7's default `gen_ai` spans are listed as AI calls | 1.7 | An app on version 7 with the `OpenTelemetry` integration shows its calls with model, tokens, prompt, response and tool calls, and none twice |
| 1.8 | Managed daemon: `start`, `status`, `stop`, `restart`, lock, registry, identity check | 1.3 | `daemon.test.ts` passes. Two simultaneous starts leave one daemon. Unrelated processes are never signalled |
| 1.8b | A new database survives being created: by two servers at once, and by one that is killed. Repair of those that did not | 1.8 | 200 races of two servers and 500 kills leave no database that the next start cannot open. Other programs' files are refused and unchanged |
| 1.9 | Query CLI, `instructions`, `endpoints`, MCP server with all 19 tools | 1.7, 1.8 | Every command runs while the server writes. A real MCP client calls every tool |
| 1.10 | Web UI: shell, trace list, trace detail with waterfall, API reference at `/docs` | 1.5 | Playwright opens a real trace served by the Botel binary |
| 1.10b | Blood 0.0.20, which fixes memory-safety bugs in the ownership checker | 1.10 | `mise run ci` passes from a fresh clone. The benchmarks lose nothing that matters. Databases of both versions open with the other one |
| 1.11 | Web UI: logs and AI calls | 1.7b, 1.10 | Playwright follows a log and an AI call to their trace |
| 1.12 | TUI: startup, trace list, services, sort, filter, themes, help, remembered state | 1.7, 1.8 | `filterParser`, `serviceSelection`, `cachedLoader` and `traceSortNav.repro` pass headless. One pseudo-terminal run starts, navigates and quits cleanly |
| 1.13 | TUI: waterfall, span detail, service logs, attribute picker, copy and open | 1.12 | `waterfallNav`, `waterfallFilter` and the other repro suites pass |
| 1.13b | Blood 0.0.21 | 1.13 | `mise run ci` passes from a fresh clone. The benchmarks lose nothing that matters. Databases of both versions open with the other one |
| 1.14 | TUI: AI transcript | 1.7b, 1.13 | All 28 `aiChatModel` tests pass. Fixtures render without overflow at 80 and 160 columns |
| 1.15 | The store stays within its limits: traces that never finish expire too, one request cannot write gigabytes, and the files stay near the size limit under load | 1.14 | A database full of traces without an end recovers by itself and keeps new data. A small request that would store gigabytes gets 413. The write-ahead log stops growing while clients read and write without a pause |
| 1.15b | No request can use up the memory of the machine: huge traces, nested JSON, many tiny messages, unfinished uploads, large answers and slow searches | 1.15 | Under a limit of 1.4 GB, each of them leaves the server running and says how to ask for less. Honest requests work as before |

## Phase 2: Blood ecosystem

| ID | Delivers | Needs | Done when |
|---|---|---|---|
| 2.1 | Botel observes itself: spans through `otel`, logs through `log.otlp`, gzip request bodies. Off by default, as in Motel | 1.9 | A query to Botel shows up in Botel with its database span. Telemetry settles when activity stops. A dead exporter slows nothing |
| 2.1b | Search finds words with accents and in every language | 2.1 | `München`, `žluťoučký` and `naïve` are found through the API, web app, CLI, MCP and terminal. ASCII searches return what they did |
| 2.2 | Guide for Blood apps, installable archive with binary and web assets per architecture | 1.11, 1.14, 2.1 | A new Blood app that follows only the guide sends a trace and a log. The archive runs in a clean container on both architectures |

## Phase 3: metrics

| ID | Delivers | Needs | Done when |
|---|---|---|---|
| 3.1 | `/v1/metrics` in JSON and protobuf, storage, retention, and a list of the metrics that exist | 1.9, 2.1 | OpenTelemetry JS and Effect export real metrics, and the database holds every value that was sent. A million series stay within bounded memory. Metrics don't push out traces and logs |
| 3.1b | Queries for series over time, with filters and a key to group by, over HTTP, CLI and MCP | 3.1 | Queries return hand-computed values, including a counter reset and both temporalities |
| 3.2 | Metrics page: the metrics of a service, and a chart of one over time with filters and a key to group by | 1.11, 3.1b | Playwright shows the request rate and the p95 of an application with the real SDK changing under load |
| 3.2b | Botel's own metrics | 2.1, 3.2 | Playwright shows Botel's own ingest rate changing under load |
| 3.3 | Corrections from the check on amd64: shorter waits for writers beside a slow query, percentiles within the known values, and tests that don't depend on how busy the machine is | 3.2b, 4.1 | Beside a constant metrics query, one log waits much shorter than the 1.4 to 2.0 s of before, and the spec says what remains and why |

Types are gauge, sum, explicit histogram and summary. Effect's exporter emits summaries, so they are included. Exponential histograms are rejected through OTLP `partialSuccess`, so the sender can see it.

Queries are metric discovery, and series over time with exact attribute filters and one group-by key. Gauges give last, average, minimum and maximum. Sums give increase and rate. Histograms give count, average and p50, p95 and p99. Summaries give their own quantiles.

Not included: PromQL, scraping, alerts, saved dashboards, exemplars, metrics in the TUI.

## Phase 4: Sentry

| ID | Delivers | Needs | Done when |
|---|---|---|---|
| 4.1 | Envelope endpoint, DSN parsing, compressed bodies, CORS on this route only, errors with grouping, errors API | 1.9, 2.1 | Real SDKs report handled and unhandled errors, one of them from a real browser page. Bad envelopes fail safely. Query endpoints stay closed to other origins |
| 4.2 | Sentry transactions, spans, logs and metrics mapped into the existing stores | 3.1b, 4.1 | A browser page using Sentry calls a Node service using OTLP, and both appear in one trace with the error on its span |
| 4.2b | Blood 0.0.22 | 4.2 | `mise run ci` passes from a fresh clone. The benchmarks lose nothing that matters. Databases of both versions open with the other one |
| 4.3 | Errors in the web UI, CLI and MCP, with the way to their trace and back | 1.11, 4.2 | Playwright goes from an error of a real page to the line in the code and to the trace with the request that failed. An agent with only the MCP tools and the skill finds the cause of an error |
| 4.3b | Botel's web UI reports to Botel. A guide for Sentry apps, and a check that the project is complete | 4.3 | Playwright throws an error in the web UI and finds it on the errors page |
| 4.4 | Blood 0.0.23, which fixes loops that 0.0.21 and 0.0.22 compiled wrong | 4.3b | `mise run ci` passes from a fresh clone. The benchmarks lose nothing that matters. Databases of both versions open with the other one. It is known whether such a loop was in Botel |

- Stored items: `event`, `transaction`, `span`, `log`, `trace_metric`. Every other type is accepted, counted and discarded.
- Tested with `@sentry/browser` and `@sentry/node` 11.29.0 in both `stream` and `static` trace modes, because version 11 streams spans by default, and with `@sentry/browser` 10.78.2 for the previous major version.
- Services lose nothing because of web pages, as long as they need at most three quarters of the size limit, see [4.2](specs/4.2-sentry-telemetry.md#what-limits-a-web-page).
- Not included: `/store/`, source maps, issue states, alerts, releases, users, replay and profiling.

## What "1:1" means

Same endpoints, JSON shapes, commands, keys and tests. Names change to `botel`, `BOTEL_*` and `botel_*`. The port stays 27686, so apps set up for Motel keep working. Botel never adopts a running Motel or opens its database.

| Part | Decision |
|---|---|
| Store | Same tables and results. Search indexes, page reclaim and database access differ where the engine requires it |
| HTTP API, daemon, CLI, MCP, AI calls, docs endpoints | As they are |
| `/trace/<id>` | The web UI serves it, replacing Motel's plain HTML page |
| TUI | As it is, on Blood's `tui`, but conversations can be read without opening each message. Repro tests always run |
| Web UI | Same pages, rewritten in Effect UI and UI Kit |
| Agent skill | Renamed. Gains a Blood reference in 2.2 |
| Benchmarks | Ingest and search kept. Cold start dropped, because it measures Bun |
| Release scripts | npm publishing dropped. 2.2 builds and checks an archive |

Phase 1 uses Blood's own packages from the start, so phase 2 replaces nothing.

## Risks and where they are settled

| Risk | Settled in |
|---|---|
| The SQLite C library building on both architectures | 1.1 |
| Memory safety of the FFI layer | 1.2a |
| Database access from HTTP | 1.2b |
| Growth of the full-text index under retention | 1.4 |
| Reading the database from a second process during writes | 1.9 |
| Effect UI is experimental | 1.10 |
| `tui` matching Motel's behaviour | 1.12 |
| Telemetry feedback loops | 2.1 |
| Sentry wire formats differing by SDK and version | 4.1, 4.2 |

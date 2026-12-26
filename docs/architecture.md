# Architecture

Merged from two independent designs, by Opus 5.6 and Astra 6.3. Both built and ran prototypes on arm64 with Blood 0.0.19. Neither saw the other's work, and both chose the same SQLite engine and the same way to reach it from HTTP.

Botel is one native executable, one SQLite file and a directory of web assets. The server is the only writer.

```text
OTLP exporters ──┐                        ┌── one writer connection ──┐
Sentry SDKs ─────┼── reactor ── worker ───┤                           ├── telemetry.sqlite
Web UI, MCP ─────┘      │        pool     └── reader connections ─────┘        │
                 health, static files                                          │
CLI and TUI ─────────────────────────────── read-only connections ─────────────┘
```

## 1. SQLite engine

**The SQLite C library, linked statically, behind Blood's `sql.Db` service.** The local package `sqlite` holds the FFI binding, a small connection pool and the `sql.Db` layer. The prototype took about 310 lines.

The same program and schema on both engines, with 12,800 spans:

| Step | C library | `bsqlite`, trusted mode |
|---|---|---|
| Ingest | 1.7 s | 11.8 s |
| Pages used | 7,384 | 13,319 |
| Operation search, 100 rows | 1.4 ms | 6.3 ms |
| Full-text `merge`, `incremental_vacuum` | work | unsupported |

- Motel's size cap counts pages in use. `bsqlite` cannot merge its full-text index, so dead entries would push out live data. With the C library, both prototypes stayed bounded over 100 replacement rounds and passed `integrity_check`.
- Queries, row decoding and transactions still use Blood's `sql` package. Moving to `bsqlite` later replaces one layer and the reclaim code.
- SQLite 3.55.0. `pkg/sqlite/vendor/sqlite3.c` is the unchanged amalgamation, and Blood compiles it as one of the `c_sources` of `sqlite`.
- Blood 0.0.23 doesn't cache the object of `sqlite3.c`, although it caches those of other C files. Its search for `__DATE__` and `__TIME__` gives up on a file that contains the words `ignored` and `diagnostic` and an `#ifdef` between the arguments of a call. So a build compiles SQLite twice and `blood test` four times. With nothing changed, a build takes 10 s instead of 1 s, and `blood test` 27 s instead of 8 s (arm64, Debian 13 in Docker).
- Flags: `-O2 -DSQLITE_THREADSAFE=2 -DSQLITE_ENABLE_FTS5 -DSQLITE_DQS=0 -DSQLITE_OMIT_LOAD_EXTENSION`.

Rejected: `bsqlite`, for the reasons above. The system library, because versions differ and every machine would need its headers. A static library that a Mise task makes from a download, because it needs a task, a cache in CI and a library made by hand for AddressSanitizer, which Blood does by itself.

## 2. Database access from HTTP

- The reactor thread answers health, OpenAPI, docs and static files. It never touches the database.
- `http.WorkerPool` runs every database route. `sqlite.File` is a `shareable` service that owns the connections. A `sql.Db` layer borrows one for the length of a request and rolls back anything left open, so query functions only declare `needs { sql.Db }`. A query function whose statements must agree with each other runs them in one read transaction, because telemetry arrives in between.
- Telemetry has one worker for bodies of over 1 MB and one for the others, and queries have up to four with a reader each. So queries and telemetry never wait for each other, and a small request only for the batch that is being written. The writer is one connection.
- A request waits up to 250 ms for a reader, then gets `503`. One with over 1 MB of OTLP waits up to 5 s for the writer. Smaller ones and envelopes wait as long as it takes. Queries have an 8 s deadline, enforced by SQLite's progress handler.
- Ingest decodes and validates before it takes the writer, and serialises the response after it lets go. A large one of OTLP that waited over 5 s for its worker gets `503`. The others wait, because exporters lose what is refused until they give up, and Sentry's SDKs don't send it again.
- The socket opens before the database is ready. Requests for database routes wait in the worker queue until the schema is in place, as in Motel. If setup fails, the server exits with a clear message.

Measured: health stayed at 0.6 ms median during four 6.7 s queries, and ingest at 1 ms. Ingest behind 12 slow queries waited 1.8 s, which we accept for a local tool.

Rejected: a database task fed by channels, as in Motel. It needs a message type for every query.

## 3. Packages

```text
package.blood  workspace.blood  mise.toml
src/        package botel
  main  config  domain  filters  series (parameters of a metric over time)
  query (the query commands)  client (HTTP of the commands and MCP)  instructions
  otlp/       JSON and protobuf decoding, ID normalisation
  store/      schema, ingest, maintenance, queries
  server/     routes, reactor routes, worker
  daemon/  mcp/  tui/
  sentry/     envelope parsing and mapping (4.1), errors in short (4.3)
  telemetry/  self-observation (2.1)
pkg/        helper packages
  sqlite/     FFI, pool, sql.Db layer
  bsqlite/    fork of Blood's bsqlite, a workspace of its own that Botel does not use yet
bench/      package bench: ingest and retention benchmarks
ui/         pnpm package: API contract, app, end-to-end tests
```

- `server`, `query` and `tui` use `store`, which uses `domain` and `sql`. `otlp` and `sentry` both produce the same ingest records. `store` never sees HTTP, and decoders never build SQL.
- `sqlite` is its own package because the `ffi` grant covers a whole package. `ui` is its own because it uses another toolchain, and `bench` because a Blood package has one program. Nothing else earns a boundary.
- Directories appear when their first chunk needs them.

Blood limits: outside `main` and tests, only a package with an `ffi` field can provide layers that reach C, so `botel` has an empty one. Layer steps must call plain functions.

## 4. Data model

Phase 1 keeps Motel's tables: `spans`, `span_attributes`, `logs`, `log_attributes`, `trace_summaries` and `maintenance`. These differences are deliberate:

| Change | Reason |
|---|---|
| All three full-text indexes use external content. Ingest adds a batch with one statement, and triggers remove deleted rows | Motel's layout scans the index for each batch. A 250-span request over 20,000 spans took 916 ms, against 10 ms. Triggers that add rows made ingest up to four times slower, because FTS5 writes to disk after every statement |
| Add `logs(timestamp_ms DESC, id DESC)`, `spans(start_time_ms DESC)` and `trace_summaries(ended_at_ms)` | Unfiltered lists and age retention scan the table today |
| Drop `idx_span_attributes_trace_span`, `idx_log_attributes_log_id` and `idx_logs_severity_time` | The primary keys cover the first two. Every search by severity ignores case |
| The indexes on attributes hold the first 64 characters of a value, and the one on span status only errors | Motel's hold whole values, so prompts are stored twice, and all spans |
| Add indexes on `spans` for AI calls and for their children, and one with the first 201 characters of prompts and responses | Motel reads all spans of the time for a list of calls, and whole prompts for their previews |
| `merge` passes its budget through `rank` | Motel sends `merge=100`, SQLite rejects it and Motel ignores the error, so its indexes are never merged |

The plans are in the specs of [1.4](specs/1.4-retention-search-indexes.md#query-plans), [1.5](specs/1.5-search.md#query-plans), [1.6](specs/1.6-logs-facets.md#query-plans), [1.7](specs/1.7-ai-docs.md#query-plans) and [1.7b](specs/1.7b-gen-ai.md#query-plans).

Metrics, since [3.1](specs/3.1-metrics-store.md):

- `metrics` has a row for each resource, scope and metric, with type, unit, temporality and the attributes of the resource. `metric_series` has one for each set of attributes of such a metric. A million series would store the resource a million times otherwise.
- `metric_points(period, series_id, time_ms, variant, start_time_ms, value, count, sum, min, max, distribution_json)` has no `rowid`, and its first four columns are the key. A period is ten minutes. So the oldest points are next to each other, and deleting them frees whole pages. That took 44 bytes per point instead of 77 with an index on series and time and one on time.
- `distribution_json` holds histogram buckets or summary quantiles. Rates, resets and percentiles are computed in Blood, per series first and then per group.
- Queries read the points of one group of series after the other, in chunks, and keep only the steps of the answer. They end after 8 s in all. The spec of [3.1b](specs/3.1b-metric-queries.md) says what an increase, a rate and a percentile are.
- A point that is sent again is stored once. Others of the same series and millisecond get a `variant` of their own, made from what they hold. A decoder can add a tag to that. Sentry's does, because its SDKs can count twice in one millisecond.

Errors, since [4.1](specs/4.1-sentry-errors.md):

- `error_events(event_id PRIMARY KEY, fingerprint, trace_id, span_id, service_name, timestamp_ms, level, type, value, culprit, handled, environment, release, bytes, payload_json, page_origin)`, indexed by fingerprint and time, by time, by service and time, and by trace and span. `payload_json` is the event as it was sent, `bytes` an estimate of what the row takes, and `page_origin`, since [4.3](specs/4.3-errors.md), the origin of the page that sent it.
- Groups are a `GROUP BY fingerprint`. The fingerprint is a hash of the service and of the application's own if set, otherwise of the exception types and the path through the code of the application, otherwise of the message. The spec of [4.1](specs/4.1-sentry-errors.md#groups) says what follows from it. With only the top frame, all errors that one helper throws would be one group.

Transactions, spans, logs and metrics of Sentry, since [4.2](specs/4.2-sentry-telemetry.md):

- They become the records that the OTLP decoders make, in the shared tables. The spec has every field.
- `page_bytes` of `spans`, `trace_summaries`, `logs` and `error_events` is about what a row takes if a page in a browser has sent it, and 0 otherwise. Metrics and series of pages have negative IDs, so that their points are next to each other in each period.
- A trace is called after its earliest root. Motel's lists take the first name of the alphabet, but a page has a root for each interaction.

Rules for all tables:

- Bind every value. Only names chosen by the program may enter SQL text. Bind the time from `std.sys.Clock`.
- `std.SecureMap` for maps keyed by telemetry.
- `PRAGMA user_version` tracks the schema. Each version adds to the one before, and the server upgrades an older file when it opens it. It decides under the write lock what is missing, and commits all of it with the new version number. `application_id` marks a Botel file, and Botel refuses any other non-empty database.
- `auto_vacuum = INCREMENTAL` is set before the first table is created.

Maintenance runs every 10 s in short transactions until nothing is left to do: expired rows and series without points, compacting the full-text indexes, the size cap, orphans, then `incremental_vacuum` and a checkpoint. It borrows the writer without the 8 s deadline, and so do schema upgrades. The write-ahead log is emptied between the steps too once it is long, and four times a second between two passes, because SQLite does that only while nobody reads. The spec of [3.3](specs/3.3-corrections.md) says how long writers can wait for that. The indexes are compacted once enough was deleted, because entries of deleted rows count as size. Pages in use are `page_count - freelist_count`.

Which traces go, since [1.15](specs/1.15-store-limits.md):

- A span runs until it has an end. One that ends before it starts has ended, and its duration is 0.
- The age of a trace is the time since its last sign of life, the latest start or end of its spans. That decides for the age limit and for the size limit, whether the trace has finished or not.
- So a running trace that still gets spans goes last, and one that never ends cannot push out newer data. Motel protects every trace with an open span for ever.
- Logs go by their own time, never with their trace, because a trace that looks finished may still be running.
- Over the size limit, what is dated more than 14 hours ahead, the largest offset of a time zone, goes before all else.

Points of metrics go by the same rules, in periods of ten minutes. Over the size limit, metrics that have more than half of it lose their oldest points before other live data, because an application that sends a thousand series fills that half in a day. Errors go by their own time. Those beyond a quarter of the limit go first too, because an application can send them without a pause. **What pages in a browser have sent goes before all else**, errors too, until pages have an eighth of the limit. The half and the quarter count only what services have sent. So a service loses nothing because of pages up to three quarters of the limit. A page makes room in the request that it sends.

Each step chooses, counts and deletes in one write transaction, because two servers may use the same file.

Rejected: one generic table for all signals. It would rewrite phase 1 and lose the useful indexes.

## 5. HTTP surface

- The routes that read the database are one `@derive(http.Api)` service with worker bodies. Handlers read dynamic `attr.<key>` parameters from the raw query through `@http.request`, next to their typed parameters.
- The three OTLP routes and the one for envelopes take raw bodies up to 32 MB, everything else 1 MiB. They are registered by hand, because a worker route of `http.Api` cannot exceed the limit of the whole server. A request may hold 1 million messages, because tiny ones take over a hundred times their size in memory. What it would store, with the attributes of the resource for every span, log and metric, may count 320 MB. That keeps it from holding the writer for much more than 5 s. More gets 413, but of an envelope only the items beyond the limit are refused, and the answer is 200.
- They accept gzip, and envelopes deflate, zstd and brotli too. The limits count the unpacked body, which needs room before it is unpacked.
- JSON and protobuf decode into the same records with one recursive value decoder. Blood's `otel` decoder is not used for ingest, because it drops nested key-value lists.
- What a request for metrics has that cannot be stored, such as exponential histograms, is left out and reported through `partialSuccess`.
- A protobuf request gets a protobuf answer. Motel's JSON answer makes Blood's `otel` exporter fail. A body that cannot be decoded gets 400, as OTLP asks. Errors are JSON, except those that the HTTP server makes by itself, such as the 413 for a body that is too long and the 400 for a URL with a broken escape.
- Parameters are lenient where Motel is lenient: `limit=0` and `lookback=zz` use the default, but `limit=abc` is a `400`. Errors keep Motel's `{"error": "..."}` shape.
- A substring has at most 200 characters and is searched in the first 300,000 of a value, because no deadline ends its comparison with one value. Words for the full-text index have no limit. Words in scripts without spaces, such as Japanese, are substrings.
- CORS is enabled on the Sentry envelope route only, and only for pages on this machine, in private networks, or on hosts in `BOTEL_TRUSTED_HOSTS`. Every request is checked at its head: pages of other origins reach no other route, except that a link may open a page of the web app, and neither does a name that isn't known, because DNS rebinding could make it point here. See [4.1](specs/4.1-sentry-errors.md#what-a-web-page-may-do).
- `ui/src/api.ts` is Motel's Effect `HttpApi` definition. It types the web client and generates `openapi.json`, because Blood's renderer leaves out schemas and descriptions. A Blood test compares its paths and parameters with the server's routes, and the end-to-end tests call the binary through the same client.
- The binary finds its web files in the directory `web` beside its own executable, after following symlinks: `build/web` in the repository, and the same layout in the archive that `mise run release:archive` packs, see [2.2](specs/2.2-blood-apps.md).

- The pages of the web app are fixed paths that all answer with `index.html`, and every other unknown path is a 404. A Botel that observes itself adds one script to it, see [section 9](#9-self-observation). Assets come from a list that the server reads at the start, so a request never becomes a path in the file system. A content security policy keeps the page from loading anything from elsewhere.

Rejected: an OpenAPI renderer in Blood, because the contract already exists in the form the web app needs.

### What bounds the memory

Since [1.15b](specs/1.15b-memory-limits.md). In one measurement the server stayed at 1.21 GB with all of this at once. A similar mix in the review reached 1.4 GB.

| What | Bound | Above it |
|---|---|---|
| Bodies that arrive or wait | 128 MB together, and 32 MB more for those of up to 1 MB | 503 at the head |
| Decoding and storing | One large and one small request at a time. The worst of OTLP took 0.5 GB, and the worst envelope [725 MB](specs/4.2-sentry-telemetry.md#measured) | A large one of OTLP waits 5 s, then 503. An envelope waits |
| Spans and logs for one answer | 100 MB as JSON, which take 300 MB while the answer is made | 422 |
| What one statement returns, such as names | 128 MB as JSON. Over 20 MB one at a time, and spans and logs over 16 MB | 422, or 503 after 2 s |
| What SQLite sorts and groups for a reader | About 2 MB. The rest goes to files | |
| Answers that clients haven't read | 128 MB together, and what the system holds for each of 200 connections from their first byte to their last answer | 503 for queries. More connections are closed |
| Points of a metric | 20,000 or 20 MB at a time, the steps of one group, and 100,000 series | 422 |
| Values built from stored JSON | 250,000 for each text | It stays a text |

Layers around the sockets count what arrives and what clients haven't read, because `http` doesn't say. Spans and logs are measured before they leave SQLite. Freed memory goes back to the system before each large piece of work, because each thread keeps its largest block. The CLI and the terminal have the same limits for reading, each in its own process.

## 6. Processes

| Process | Database | Finds the server by |
|---|---|---|
| `botel server` | Only writer | |
| `botel start`, `status`, `stop` | None | Registry, then the identity in `/api/health` |
| CLI queries | Read-only, direct | Not needed, except `span`, which uses HTTP as in Motel |
| TUI | Read-only, direct | Starts the daemon first |
| `botel mcp` | None | `BOTEL_URL`, or the registry by work directory, then the identity in `/api/health`. Again for every call |

- The daemon is `botel server` in a session of its own. Every server registers itself in `instances/<pid>.json` in the state directory, also one in the foreground, which the commands never signal.
- `start` and `stop` take turns through a kernel lock on `daemon.lock`. It cannot be stale, because it goes with the process that holds it.
- A process is identified by its PID, user and start time, checked again before every signal. An instance ID, which only `start` gives, ties the entry to the server that answers health.
- `start` returns once an empty request is stored. While the server upgrades a database, it waits and says so.
- Read-only opens never create a file or change the schema.

The details are in the specs of [1.8](specs/1.8-daemon.md) and [1.9](specs/1.9-cli-mcp.md).

Rejected: CLI and TUI over HTTP. The CLI would stop working when the daemon is down. A lock file with a PID, as in Motel, because it can be stale.

## 7. Clients

- CLI and TUI call `store` and share `domain` types. TUI queries run in forked tasks and drop results that arrive after the selection has changed. Its structure is in the spec of [1.12](specs/1.12-tui.md#structure).
- MCP passes the server's JSON through, as tool text and as structured content.
- An error can have 32 MB, so agents get a brief of at most about 50 KB, over HTTP, MCP and on the command line. `src/sentry/brief.blood` makes it. The web app reads the whole event in `ui/src/errors.ts`, because it shows everything. Both take the same frames for those of the application as the groups do.
- The web app uses Effect UI queries over the contract in `api.ts`, and polls to refresh. At most two of its requests wait for the server at a time, and a 503 is tried again. A query for a metric that got a 422 is not repeated by itself. Charts are plain SVG, see [3.2](specs/3.2-web-metrics.md).

## 8. Tests and CI

| Level | Covers | Runs with |
|---|---|---|
| Blood | Decoders, list policy, waterfall, AI transcript, and the store on a real temporary file | `blood test` |
| TUI | Ported repro suites on `tui.TestApp` | `blood test` |
| End to end | The built binary with OpenTelemetry JS, Sentry SDKs and an MCP client, and in a pseudo-terminal | Vitest in `ui/` |
| Browser | Real pages served by the binary | Playwright |

One Mise task, `ci`, runs everything. GitHub Actions runs it in one job on amd64. That job also packs the archive, and a second one uses it in a container without a compiler or Node.js. The author runs the same task on arm64 before pushing. Caches are keyed by architecture, tool versions and lockfiles. Split the job when it becomes too slow.

## 9. Self-observation

Off by default, since [2.1](specs/2.1-self-observation.md). The worker handler opens a span per API request, and a `sql.Db` wrapper adds a child span per statement. Logs go from `std.Log` through `log.otlp`. Metrics use our own OTLP encoder, since [3.2b](specs/3.2b-own-metrics.md). A background task sends everything to the configured address, by default Botel itself, through bounded queues that drop when full. The address has no name to look up, because nothing can cancel that when the server stops.

The web app reports its errors, page loads and clicks with the Sentry SDK, since [4.3b](specs/4.3b-own-errors.md), always to the server that it is from. The SDK is a file of its own, `ui/src/report.ts`, which only the page of a Botel that observes itself in its own database loads. A header of the app names the page load or click that caused a request, and the span of the request goes below it. A `traceparent` is ignored, because Botel doesn't have the spans of other clients.

What stops loops:

1. Ingest routes, health and maintenance never create spans or logs. Ingest is only counted.
2. What the web app asks for only to keep a page up to date carries `X-Botel-Refresh` and isn't recorded.
3. Export requests and the reports of the web app carry an `X-Botel-Self` header, and those count in no metric. No header gives any rights.
4. Metrics are cumulative and go all together, once a minute, and every 10 s only while something is counted. Sending only what has changed would make an idle Botel look like one that has stopped.
5. Exporter failures go to stderr, never to `std.Log`.
6. The web app makes spans only for page loads and clicks, so what an open page asks for makes none. It reports at most 20 errors until it is loaded again.

Rejected: writing Botel's own telemetry straight into the store, because it would skip the path every other app uses.

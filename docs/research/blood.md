# Blood, as it matters to Botel

Researched 2026-12-22 against Blood 0.0.19 (`anomalyco/blood` at `dd1c870d`, release packages at `2d107f13`), Motel 0.2.8 (`kitlangton/motel` at `31186212`) and `effect` 4.2.1.

"Probed" means we ran it on this project's arm64 machine. Everything else cites the upstream file it came from.

## Toolchain

- Blood compiles to native code and needs Clang 16+. Prebuilt toolchains exist for `linux-arm64` and `linux-x86_64`, which are our two targets. (`README.md`)
- Default builds need Armv8.2 with dot product, or x86-64-v3. `BLOOD_CPU=generic` lowers that. (`skills/blood/SKILL.md`)
- It is pre-alpha with no backward compatibility before 1.0, so the compiler version must be pinned. First-party packages are fetched at the version matching the compiler and recorded in `package.lock`. (`docs/guide/packages.md`)
- TLS and cryptography are unaudited. Botel serves plain HTTP on loopback by default and does not depend on them for protection.
- Inner loop: `blood test`. Finish gate: `blood check`, `blood lint`, `blood build`.
- Probed: a package using `http`, `sql`, `sql.sqlite`, `proto` and `tui` locks, builds and passes a SQL test outside the Blood repository. The first `blood test` took 27 s using most of 8 cores, and the next dev build 2.4 s. Project caches reached 335 MB.

## Language points that shape the design

- No imports. Names are full paths, `namespace a.b` sits at the top of each file, and packages are declared in `package.blood`.
- Services and layers are built in: `needs { S }`, `fails { E }`, `provide { L } { .. }`. This replaces Effect's `Context`/`Layer`, so Motel's services map across directly.
- Packages get no host access unless granted: `caps` on each `Dep`, `grants` for transitive ones.
- Closures are second-class: they cannot be stored in locals or fields.
- Probed on 0.0.23: `if x is .Some(y) { y.push(..) }` is refused if `x` is used afterwards, because `y` is a copy. Then change a clone and assign that: `let z = y.clone()`, change `z`, then `x = .Some(z)`.
- Probed: a C pointer declared as a handle struct stops the program with `assertion_failed` when C returns null, also through an out-parameter. Declare it as `Option` where null is possible.
- Probed on 0.0.23: a forked task cannot use `std.sys.Env` or another service that isn't `shareable`, also through a function that it calls. Read the environment before.
- Probed on 0.0.23: a layer for a `shareable` service can own a channel, as `File.Open` in `pkg/sqlite/pool.blood` does, but it cannot borrow one through a parameter. The layer of a service that isn't `shareable` can, and one task can use it.
- Probed on 0.0.23: `match` doesn't copy the payload of an enum that the function owns, also when an arm returns it. A payload of a borrowed one can be read, and the compiler asks for a `.clone()` to keep it.
- Probed on 0.0.23: cancelling a task ends a request of `http.ClientFetch` that waits for an answer, and since 0.0.23 also `std.sys.Net.connect`, but not `std.sys.Dns`, which is `getaddrinfo` and can take 10 s. `log.otlp` allows 5 s for connecting and has no setting for it, but a layer around `std.sys.Net` can shorten that.
- No way to embed files in a binary was found, so web assets ship beside it.
- A package can compile and link C sources through its `ffi` field. (`docs/guide/ffi.md`)
- `Map` is not safe against hostile keys. Use `std.SecureMap` for keys that come from telemetry.
- Task scopes are structured. Background work lives in a `scope` owned by `main`. (`docs/guide/concurrency.md`)

## First-party packages to use

| Need | Package | Notes |
|---|---|---|
| HTTP server and client | `http` | `@derive(http.Api)` gives router, client and OpenAPI. The `App` handler runs on one reactor thread. `WorkerHandler` is a `shareable` service and `sql.Db` is not, so a worker handler cannot declare it. It can provide `sql.Db` itself from a `shareable` connection pool, which both prototypes did. Bodies are limited to 1 MiB by default and are not decompressed. |
| SQL | `sql` | Typed queries over the `sql.Db` service. Botel provides that service from the SQLite C library, not from `sql.sqlite`. See [architecture](../architecture.md#1-sqlite-engine). |
| Protobuf | `proto` | Wire codec, no `.proto` parser in the package. |
| Tracing SDK | `otel` | Traces only. It has a bounded queue, and the program must run the task that sends. |
| Log export | `log.otlp` | Sends `std.Log` records over OTLP. `drain_once` sends a batch from a task of ours. `with_worker` has its own, which can go on for 5 s after its end. |
| Metrics primitives | `metrics` | Prometheus-style counters, gauges, histograms. There is no OTLP metrics exporter, so that one is ours to write. |
| Terminal UI | `tui`, `terminal` | Has a headless `TestApp`. Needs `allow_ffi`. `tui.run` is the whole loop, and `terminal` restores the screen after signals, a suspension and traps. The rest is in the spec of [1.12](../specs/1.12-tui.md). |
| MCP | `mcp` | Built on `jsonrpc` |
| gzip, zstd, deflate | `std.compress` | Sentry envelopes and OTLP bodies arrive compressed. `http.decode_content` unpacks with a limit. |

## What `bsqlite` cannot do that Motel does

These results led to the choice of the SQLite C library. [bsqlite-gaps.md](bsqlite-gaps.md) has what Botel itself still misses on Blood 0.0.23, as a brief for work on Blood; `json_each` and `temp_store = FILE` work there now.

Each construct was run through `apps/bsqlite` built from the checkout.

| Motel uses | Result | Replacement |
|---|---|---|
| `fts5(x UNINDEXED, ...)` for operations and log bodies | Unsupported | External-content FTS5 over the real table, joined by `rowid`. Probed: works with triggers, prefix `MATCH`, `AND` and deletes. |
| FTS5 `merge`, `optimize`, `rebuild`, `delete-all` | Unsupported | No merge command. Backfill is not needed because Botel has no older databases. Index growth under retention must be measured. |
| `auto_vacuum = INCREMENTAL`, `incremental_vacuum` | Unsupported | Freed pages are reused. `VACUUM MAIN` works and is an explicit user action. |
| `PRAGMA optimize`, `ANALYZE` | Unsupported | Check plans on real query shapes. |
| `temp_store`, `journal_size_limit` | Unsupported | Drop them. |
| `json_each` | Unsupported | Decode in Blood. `json_extract` works. |

Probed and working: the full Motel table and index schema, `ON CONFLICT DO UPDATE`, the trace summary aggregation, `INSERT OR REPLACE ... SELECT`, grouped attribute filters with `HAVING COUNT(DISTINCT)`, `LIKE ... COLLATE NOCASE`, `RETURNING`, partial indexes, WAL, `wal_checkpoint(RESTART|TRUNCATE)`, `VACUUM MAIN`. Stock `sqlite3` opened a `bsqlite` WAL database and `integrity_check` returned `ok`.

### The full-text index grows under retention

Measured on arm64 with 4,000 live log rows, replacing 2,000 per round, through an external-content index and triggers:

| Rounds | `bsqlite` pages in use | `bsqlite` time | SQLite pages in use | SQLite time |
|---|---|---|---|---|
| 10 | 733 | 3.6 s | 186 | 0.5 s |
| 30 | 896 | 11.5 s | 190 | 2.8 s |
| 60 | 1,382 | 22.8 s | 426 | 2.3 s |

The six runs shared the machine, so the times are only rough. A second run by a separate agent over 100 rounds gave 1,942 pages against 328. Motel's size cap counts pages in use, so dead index pages would make it evict live data. Dropping and refilling the index took 0.3 s for 4,000 rows and brought it back to 282 pages.

Other traps:

- Orphan cleanup as Motel writes it (`rowid IN (SELECT ... NOT EXISTS correlated ... LIMIT)`) is unsupported. `LEFT JOIN ... IS NULL` and `NOT IN` both work.
- `'now'` and `CURRENT_TIMESTAMP` return a fixed date. Always bind the time from `std.sys.Clock`.
- `sql.sqlite.Open` uses `synchronous = NORMAL`, the same as Motel.
- Grouping uses a fixed hash key. Telemetry is untrusted input, so treat this as a known limit.

## Motel in one paragraph

About 22,500 lines, of which `TelemetryStore.ts` is 2,555. A Bun HTTP server on `127.0.0.1:27686` accepts OTLP JSON and protobuf for traces and logs, a writer worker stores them in SQLite, a read-only worker answers queries, and a managed daemon with a lock and an instance registry is shared by all projects. On top sit a CLI, an MCP server, an OpenTUI terminal UI and a React web UI. There are 192 test declarations; `telemetry.test.ts` (58) covers the store, `waterfallNav.test.ts` (41) the span tree navigation, `aiChatModel.test.ts` (28) the AI transcript, `daemon.test.ts` (14) the daemon.

## Frontend

"Effect UI + UI Kit" is part of the `effect` package since 4.2: `effect/ui`, `effect/ui/html` and `effect/ui/kit`. The older `@effect/ui` packages and the `Effect-TS/ui` repository are superseded.

- Components are Schemas for props, model, messages and events, plus pure `init`, `update` and `view`. Side effects are `Command`s.
- The kit is unstyled: we bring the markup and CSS.
- Guides and examples ship in the package under `ai-docs/src/90_ui`. Read those before writing UI code.
- Every module is marked experimental, so pin the exact `effect` version.

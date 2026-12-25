# Botel and Motel over HTTP

Run `mise run bench-motel` from the repository root. The task builds Botel,
uses Bun 1.5.0 through Mise and fetches [Motel 0.2.8](https://www.npmjs.com/package/@kitlangton/motel/v/0.2.8)
through npm. Both comparisons use the [same lockfile](../bench/motel/package-lock.json)
to keep the two Effect dependencies compatible with Motel's Bun adapter.
No global installation or running server is needed.

## Results

Each cell shows the **median** and the range across five runs. Higher
throughput and lower latency are better.

| Measurement | Botel | Motel |
|---|---:|---:|
| Log ingest, logs/s | **23,850** (16,893–24,753) | **17,100** (12,354–17,932) |
| Span ingest, spans/s | **17,408** (15,539–17,556) | **1,163** (1,137–1,201) |
| Log search, ms | **5.66** (5.49–7.43) | **6.60** (6.32–10.27) |
| Span search, ms | **5.21** (5.12–5.48) | **17.59** (17.16–17.94) |
| Span search with service, ms | **5.11** (4.98–5.39) | **5,087.33** (4,847.33–5,283.62) |

### Why the service filter matters

Both span queries returned the same 100 IDs in the same order. During a pilot
I checked the SQLite plan for [Motel's candidate query](https://github.com/kitlangton/motel/blob/31186212365f705ba539c4befbf34a9b9e4bbcfe/src/services/TelemetryStore.ts#L1493-L1564)
using Bun's SQLite. Without the service filter it started with the full-text
matches and looked up each span by ID. With the filter it walked the
service and time index first, scanning the full-text index inside that loop.
The large gap applies to that query plan on this dataset.

## Workload

[The benchmark](../bench/motel.mts) starts one server at a time, alternating
which goes first. Every process gets a fresh SQLite database under `build/`.
A single Node client sends the same uncompressed OTLP/HTTP JSON to each
server on loopback, one request at a time. Timing starts just before
`fetch` and ends after reading the response body. It excludes server startup,
payload generation, response parsing and checks.

- **Ingest** runs first for logs, then for spans. Each signal gets four warm-up
  batches and 16 timed batches of 512 records. Throughput divides 8,192
  records by the sum of the 16 request times.
- **Search** runs on all 10,240 logs and 320 traces of 32 spans, including
  warm-ups. Every ninth log contains `target`. Each trace has one
  `search.target` child of `request.root`. All records belong to `bench-api`.
- **Checks** cover the server PID and database path, each response status
  and insert count, the newest 100 matching log bodies or span IDs in order,
  and the final row counts in both SQLite tables.

| Query | Parameters besides `limit=100` | Warm-ups | Timed requests per run |
|---|---|---:|---:|
| `/api/logs/search` | `body=target&service=bench-api` | 3 | 11 |
| `/api/spans/search` | `operation=search.target&parentOperation=request.root` | 3 | 11 |
| `/api/spans/search` | Same query with `&service=bench-api` | 1 | 3 |

The last query takes several seconds on Motel, so both servers get fewer
repetitions. Each run reports the median latency of its timed requests.

## Machine and versions

Measured on 2026-12-25 on a Radxa ROCK 5B running Linux 6.18.68 arm64,
with the databases on XFS on NVMe. This board has two types of CPU core.
`taskset -c 4-7 mise run bench-motel` kept both servers and the client on
the four Cortex-A76 cores. Omit `taskset` on other machines.

- Botel 0.0.1 at `83edbf3`, built with Blood 0.0.23 and SQLite 3.55.0
- Motel 0.2.8 on Bun 1.5.0 with SQLite 3.54.1
- Node.js 26.15.1 as the client

These numbers describe a single client and a small, warm database. Different
batch sizes, concurrent exporters, protobuf, larger databases or another
SQLite version can change the results.

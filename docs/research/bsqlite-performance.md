# How far bsqlite is from C SQLite

[The goal](../specs/bsqlite-performance.md) is at most twice the time of C
SQLite 3.55.0 at `115fa293`. We ran the same Botel benchmark binary with
each shared library on a shared AMD EPYC 7742 on 2026-12-26. All six
workload medians met the goal. The narrowest margins were on retention
and metric ingest. Individual runs can still exceed 2×.

| Workload | Before | After | SQLite in C | Ratio now |
|---|---:|---:|---:|---:|
| 8,000 logs | 2,095 ms | 438.2 ms | 234.2 ms | 1.87× |
| 6,400 spans | 4,014 ms | 471.5 ms | 245.5 ms | 1.92× |
| 8,000 metric points | 167 ms | 80.78 ms | 41.26 ms | 1.96× |
| 10 rounds of ingest and retention | 31.7 s | 11.66 s | 5.94 s | 1.96× |
| Find 100 spans among 12,000 | 21.51 ms | 4.66 ms | 2.89 ms | 1.61× |
| One pass through all store reads | 5,873 ms | 478.5 ms | 327.4 ms | 1.46× |

The table uses elapsed time. Ingest and span search exclude setup.
Earlier reports included inserting 12,000 spans and building the full-text
indexes in the search time, and summed SQL time across three passes for
reads. We measured both baselines again with the same timers as the fork.

Individual statements still exceed the target. In a separate replay, 33 of
47 read queries with literal values took more than twice as long as in C.
The largest gaps were the two AI call lists. Listing calls took 39.6 ms
versus 2.4 ms, and filtering by text took 45.5 ms versus 3.6 ms. These
are medians of nine runs including preparation and fetching the result.
All 18,276 rows matched in order, storage class and value.

## Before and after the switch

On 2026-12-27 Botel moved to the fork with [a driver without C](../specs/5.12-bsqlite-driver.md).
We compared the last version on SQLite in C with the first on bsqlite. For
ingest and search, both ran `mise run bench` in turn on one pinned core of a
shared machine. Values are medians of three runs.

| Workload | SQLite in C | bsqlite | Ratio |
|---|---:|---:|---:|
| 8,000 logs | 228 ms | 464 ms | 2.0× |
| 6,400 spans | 236 ms | 491 ms | 2.1× |
| 8,000 metric points | 39 ms | 74 ms | 1.9× |
| Find 100 spans among 12,000 | 2.7 ms | 4.7 ms | 1.8× |
| The whole benchmark with 100 rounds of retention, one run | 67 s | 139 s | 2.1× |

For reads, both servers had copies of one database with as many spans, logs
and metric points each. Values are medians of 15 requests for 16,000 of each
(42 MB) and of 3 for 160,000 (425 MB). All answers were equal except for the
current time in metric series.

| Route | C, 42 MB | bsqlite, 42 MB | C, 425 MB | bsqlite, 425 MB |
|---|---:|---:|---:|---:|
| `/api/services` | 1.0 ms | 22 ms | 2.0 ms | 256 ms |
| `/api/traces/search` by attribute | 1.3 ms | 31 ms | 11 ms | 288 ms |
| `/api/traces/search` by operation | 9.1 ms | 24 ms | 104 ms | 305 ms |
| `/api/logs` by attribute | 2.3 ms | 14 ms | 6.3 ms | 282 ms |
| `/api/ai/calls` with a text | 4.9 ms | 51 ms | 30 ms | 366 ms |
| `/api/ai/stats` | 10 ms | 73 ms | 107 ms | 739 ms |
| `/api/metrics/series` | 38 ms | 88 ms | 326 ms | 581 ms |
| `/api/facets` of attribute keys | 216 ms | 153 ms | 2,314 ms | 1,529 ms |
| One trace, span or page of logs | 0.4–1 ms | 0.4–1.2 ms | 0.5–1.2 ms | 0.5–1.4 ms |
| All 24 routes | 318 ms | 531 ms | 3,159 ms | 4,701 ms |
| Private memory at its peak | 17 MiB | 77 MiB | 33 MiB | 262 MiB |
| Start until the first answer | 10 ms | 24 ms | 30 ms | 103 ms |

The first five routes and the statistics grow with the database where C uses
an index. They are the next thing to improve. The memory goes to the list of
attribute keys, which C sorted in files.

## Prepared statements

A separate run timed each prepared statement with Botel's bound values.
Times sum all calls to step and finalize for that statement, including
the warmup. They exclude preparation and binding. We counted only outer
calls so a statement that uses FTS5 does not pay twice for nested SQL.

| Operation | Calls | bsqlite | SQLite in C | Ratio |
|---|---:|---:|---:|---:|
| Create a metric series | 6,000 | 22.5 ms | 12.1 ms | 1.86× |
| Look up a metric series | 48,000 | 112.2 ms | 43.1 ms | 2.61× |
| Insert a metric point | 48,000 | 131.1 ms | 58.0 ms | 2.26× |
| Read the last inserted rowid | 48,000 | 24.4 ms | 7.6 ms | 3.20× |
| Delete attributes by log ID | 27 | 1,528.1 ms | 378.2 ms | 4.04× |
| Delete spans by trace ID | 9 | 238.2 ms | 58.3 ms | 4.09× |

The engines scheduled different amounts of FTS maintenance and incremental
vacuum during retention. Both kept the new rows, dropped expired rows,
stayed within 10 MiB and passed the final integrity check. One outlier with
equal call counts was the upsert of `uncompacted_bytes` in the maintenance
table. Its 36 calls took 119 ms in bsqlite and 0.32 ms in C.

## What was slow

Most of the gain came from choosing better indexes and reading fewer rows.

- `ORDER BY … LIMIT` read all rows unless an index answered the whole query.
  It now reads the front of an index, also below a `LEFT JOIN` or a filter
  with a subquery.
- A subquery correlated on one column read its whole table, even for 20 rows.
- `rowid IN (…)`, `max(rowid)` and joins on a complete key scanned.
- Joins used no index as soon as a condition had a `LIKE` or a function.
- Correlated subqueries were planned again for each row, and ran again for the
  same outer values.
- `INSERT … SELECT` and delete triggers made one FTS5 segment for each row.
- Each insert into a table with indexes took a savepoint and two searches.
- The schema was read again after every commit of another connection.
  Index and FTS creation also loaded the same catalog twice.
- A scalar maximum in `INSERT … VALUES` forced metric series through the
  general write path. The insert now reuses the descent to the last rowid.
- The shim crossed into Blood separately for each bound value and repeated
  change count. It now batches eligible bindings with the first step and
  reuses both change counters until a write can change them.
- Span search planned an ordered lookup and a recursive join separately for
  every result. It now walks the matching index in order and processes up to
  32 queued keys at a time for simple recursive joins.
- Retention copied entire records to evaluate filters on stored values.

- An index that covers the query was read to its end, although `ORDER BY …
  LIMIT`, `min` or `max` needed only its first entries. `EXISTS` collected
  many matching entries before it looked at the first, and a comparison with
  NULL read the whole table.

## Reads over the API

On 2026-12-27 we timed Botel's read routes with Blood 0.0.25. The server ran
on a database of 16,000 spans, 16,000 logs and 16,000 metric points, with
each shared library in turn. Each value is the median of 15 requests. The
answers were equal except for the current time in metric series.

| Route | bsqlite before | bsqlite now | SQLite in C |
|---|---:|---:|---:|
| `/api/services` | 45.8 ms | 17.3 ms | 1.5 ms |
| `/api/ai/calls` with a text | 87.6 ms | 89.2 ms | 9.2 ms |
| `/api/ai/stats` | 78.8 ms | 79.4 ms | 12.3 ms |
| `/api/ai/calls` | 43.4 ms | 43.8 ms | 5.1 ms |
| `/api/metrics/series` | 25.5 ms | 25.2 ms | 9.9 ms |
| `/api/logs` by attribute | 24.4 ms | 24.0 ms | 4.7 ms |
| `/api/traces/search` by attribute | 24.2 ms | 24.4 ms | 2.6 ms |
| All 23 routes | 410 ms | 384 ms | 98 ms |

These routes are further from C than the workloads above.

## What upstream has

We merged Blood's `bsqlite` at `4fb78423`, 73 commits after our import, into
a copy of the fork on 2026-12-27 and did not keep the result.

- Botel got no faster. All read routes took 404 ms, compared with 402 ms
  before in the same run, and ingest and retention stayed the same. The fork
  already has its own versions of what upstream made faster for our queries.
- 14 more of the engine's tests failed. We looked at each failed assertion but
  not further. Some count page reads or expect a certain plan, and one expects
  a query to be refused that the fork can run.
- Upstream now keeps the bound query of a prepared statement. The fork's fast
  path for `min` and `max` clears the filter of that query, so the second run
  of `SELECT min(period) … WHERE period > ?` ignored its condition. Whoever
  merges this has to restore the filter in `read_extreme`.

The merge also brings fixes that we don't have, such as the checks of WAL
headers, recovery of an interrupted `PERSIST` journal and `REINDEX` of tables
without a rowid. They are a reason to merge later. Speed is not.

On 2026-12-31 we merged [Blood 0.0.27](../specs/5.16-bsqlite-0.0.27.md) and
kept it. Ingest and search stayed within about 1%. On a database with 160,000
spans, logs and metric points each, all 28 reads took 2,137 ms instead of
2,279 ms. With 16,000 of each they took the same 277 ms. The largest loss was
`/api/ai/stats` on the small database, 3%.

The one engine change of 0.0.28 streams the lookup of words in the full-text
index. We took [only that part](../specs/5.17-fts5-token-lookup.md) on the same
day. Searches with 160,000 spans and logs each, one core, medians of four
requests, and the peak of private memory over twelve:

| Search | Before | After | Memory before | Memory after |
|---|---:|---:|---:|---:|
| Logs, five common words | 309 ms | 220 ms | 97 MiB | 66 MiB |
| Logs, one rare and three common words | 171 ms | 109 ms | 113 MiB | 61 MiB |
| Logs, `session_id` | 79 ms | 48 ms | 86 MiB | 53 MiB |
| Spans, `db.query select_user` | 66 ms | 44 ms | 44 MiB | 36 MiB |
| AI calls, four names and words | 199 ms | 152 ms | 91 MiB | 87 MiB |
| AI calls, one word | 107 ms | 101 ms | 94 MiB | 91 MiB |

With prompts of 5,000 words, `session_id` takes 10 MiB more, 96 instead of 86.
Upstream's version was no faster for Botel, and its shared budget made
`user_id` fail in 600,000 short logs that all have it.

On 2027-01-01 we merged [Blood 0.0.29](../specs/5.19-bsqlite-0.0.29.md). Ingest,
search and retention stayed the same. After a commit of another program, a
connection now reads only the new frames of the WAL. With such a commit before
each request, storing 20 logs in a database of 20,000 takes 1.9 ms instead of
4.1 ms, and the server needs 2.4 ms of CPU per round instead of 4.4 ms.

## What is left

- **`EXISTS` for each row of a CTE** reads all matching rows of the inner
  table once. The planner decides before the CTE has rows, so it cannot know
  that there are only a few. This is most of what `/api/services` still takes.

- **Recursive queries in a column.** The AI call lists still plan complex
  recursive queries for each outer row, including those for the tool count
  and the beginning of the answer.
- **Metric ingest.** Looking up series and inserting points still cost more
  than twice as much in some runs. A shortcut that stopped at a unique
  match missed replacement rows and malformed successor entries in the
  engine tests. We discarded it.
- **A writer verifies the whole database** when it opens it and after every
  commit of another connection. That took 95 ms for 44 MB against 0.4 ms
  in C, or about 2 s per GB in the fork. `DELETE` and `UPDATE` also prove an
  index against its table before they rely on it. Trusted mode skips both
  checks and opened the same file in 0.7 ms. These measurements keep
  verification on.
- **Deletes** of many rows take four to five times as long as in C. They still
  use a savepoint and find each index entry from the root.
- **`UNION`** collects all rows of each part before it drops duplicates.
- **A correlated lookup with a range or a computed key** is not compiled.
- **DDL** still rebuilds the schema for each new object. Reusing the catalog
  during index creation reduced instructions for six metric runs including
  setup by 7.7%. The timer for ingest excludes setup.

## How to measure again

The benchmark used the store at `a19bbdb` with ten retention rounds and a
local read driver. Build the shim with `pkg/bsqlite/compat/build.sh`, compile
`sqlite/vendor/sqlite3.c` at `115fa293` with that commit's package flags and
link the benchmark of `eb51f97` to `libsqlite3.so.0` as
`pkg/bsqlite/test-store.sh` does there. Switch engines with `LD_LIBRARY_PATH`.

Pin both processes to the same CPU and alternate which runs first. Report
the median of five runs per engine. For retention, use three runs of ten
rounds each, including the final integrity check. For reads, take the median
of three passes per run over separate copies of the same fresh fixture.
It contains 16,000 logs, 16,000 spans including AI traffic and 16,000 metric
points. Refresh the fixture within an hour so the metric series filter still
finds data.

Check the result with the original SQLite CLI using
[test-interop.sh](../../pkg/bsqlite/test-interop.sh). In addition to alternating
writes, rebuilding indexes and reloading a dump, the CLI checked the
benchmark files after retention and after killing a writer with an active
WAL. All 195 store tests passed. The same 29 distinct engine tests failed
as at the start.

### Measurement pitfalls

- **Queries with values written in.** The first version of the compiled lookups
  refused statements with parameters, so it did nothing for Botel, and
  measurements with literals did not show it. Measure prepared statements.
- **A fast path that is never taken.** Generated queries returned the right
  rows because most of them did not use the new code. Build a copy that fails
  in the new path and count how many queries fail.
- **Runs at the same time.** They slow each other down, and two runs on one
  database file fail with `database is locked`, in C too.
- **Peak RSS counts the database file.** Each connection maps the file, so RSS
  grows by its size with every reader that a request reaches, up to 1.9 GiB
  for 560 MB. Compare private memory, `RssAnon`.
- **A machine that changes its speed.** On an RK3588 the latency of the shared
  cache rises from 16 to 44 ns for seconds at a time, and ingest takes up to
  10% longer. Six runs in turn suggested a loss that didn't exist. A busy
  loop on one core of each other cluster kept the latency low. Counting
  instructions showed that both versions did the same work.

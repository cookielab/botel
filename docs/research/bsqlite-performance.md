# How far bsqlite is from C SQLite

Measured on 2026-12-26 on an AMD EPYC 7742 that other jobs were using too. The
same Botel binary ran on two shared libraries, so only the engine differs:
the fork, and Botel's vendored SQLite 3.55.0 as compiled at `115fa293`.
[The spec](../specs/bsqlite-performance.md) asks for at most twice the time.

| Workload | Before | After | SQLite in C | Ratio now |
|---|---:|---:|---:|---:|
| Ingest of 8,000 logs | 2,095 ms | 489 ms | 232 ms | 2.1 |
| Ingest of 6,400 spans | 4,014 ms | 511 ms | 246 ms | 2.1 |
| Ingest of 8,000 metric points | 167 ms | 120 ms | 43 ms | 2.8 |
| Ten rounds of ingest and retention | 31.7 s | 12.4 s | 6.0 s | 2.1 |
| Ingest and search of spans, all SQL | 5,876 ms | 956 ms | 482 ms | 2.0 |
| All reads of the store, all SQL | 15,657 ms | 1,352 ms | 845 ms | 1.6 |

Single statements range wider than the sums. Of 47 read queries with their
values written in, 12 are within twice the time of C, 29 within five times, 4
within twenty times and 2 above. These two are the lists of AI calls, with 132
and 152 ms against 2 and 4 ms in C.

## What was slow

Nearly all of the gain came from access paths, not from faster code. Many of
the old paths read a whole table, so they got slower as the database grew:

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

## What is left

- **Recursive queries in a column.** The lists of AI calls run three of them
  for each call, and the engine plans every one again. They are about
  four fifths of the remaining difference in these lists.
- **Metric ingest.** `INSERT INTO metric_series` computes its id with a
  subquery, which keeps it off the fast path: 22 µs against 2 µs. The lookup of
  a series takes 3.4 times as long as in C.
- **A writer verifies the whole database** when it opens it and after every
  commit of another connection: 95 ms for 44 MB, against 0.4 ms in C, and
  about 2 s per GB. `DELETE` and `UPDATE` also prove an index against its table
  before they rely on it. The engine has a trusted mode without both, which
  opened the same file in 0.7 ms. C SQLite never verifies either. Whether Botel
  should use that mode is open.
- **Deletes** of many rows take four to five times as long as in C. They still
  use a savepoint and find each index entry from the root.
- **`UNION`** collects all rows of each part before it drops duplicates.
- **A correlated lookup with a range or a computed key** is not compiled.
- **DDL** takes about 1 ms per statement, forty times as long as in C, because
  each statement builds the schema again. It matters once, for a new database.

## How to measure again

Build the shim with `compat/build.sh`, and `pkg/sqlite/vendor/sqlite3.c` as a
shared library with the flags of `pkg/sqlite/package.blood`. Link Botel's
benchmark against `libsqlite3.so.0` as [test-store.sh](../../pkg/bsqlite/test-store.sh)
does, and choose the library with `LD_LIBRARY_PATH`. A preloaded library that
times `sqlite3_step` per SQL text shows which statement is slow, which a CPU
profile does not.

Mistakes that cost time here:

- **Queries with values written in.** The first version of the compiled lookups
  refused statements with parameters, so it did nothing for Botel, and
  measurements with literals did not show it. Measure prepared statements.
- **A fast path that is never taken.** Generated queries returned the right
  rows because most of them did not use the new code. Build a copy that fails
  in the new path and count how many queries fail.
- **Runs at the same time.** They slow each other down, and two runs on one
  database file fail with `database is locked`, in C too.

# `bsqlite` gaps: brief for work on Blood

This is a work order for an agent in a checkout of [`anomalyco/blood`](https://github.com/anomalyco/blood). It lists what `pkg/bsqlite` must gain before Botel can replace SQLite's C library with it. You do not need the Botel repository: every repro below is self-contained.

Botel is a telemetry server on one SQLite file in WAL mode, with one writer and several readers. It inserts all the time, deletes the oldest rows to stay under a size cap, and searches with FTS5.

**Tested on 2026-12-25**, arm64 macOS: `bsqlite` from the `v0.0.23` tag (`f3fc22cb`) and from `main` (`6821ec24`), both built with Blood 0.0.23. Both gave the same result on every repro. The reference is `sqlite3` 3.54.0. File and line references are for `6821ec24`. Upstream moves fast, so run the repro first and skip a gap that is already closed.

## Order of work

| # | Gap | What it blocks | Upstream issue |
| --- | --- | --- | --- |
| 1 | [Expression indexes](#1-expression-indexes) | Every write to the database | [#1646](https://github.com/anomalyco/blood/issues/1646), has a PR |
| 2 | [Incremental auto-vacuum](#2-incremental-auto-vacuum) | Every write to an existing database, and giving space back | [#3270](https://github.com/anomalyco/blood/issues/3270) |
| 3 | [FTS5 `merge` and `usermerge`](#3-fts5-merge-and-usermerge) | The size cap: the index grows without limit | none found |
| 4 | [`WITH RECURSIVE`](#4-with-recursive) | Trace trees, key lists, time buckets | [#5796](https://github.com/anomalyco/blood/issues/5796) |
| 5 | [Correlated subqueries outside the `SELECT` list](#5-correlated-subqueries-outside-the-select-list) | Search filters, metric queries, cleanup | [#2558](https://github.com/anomalyco/blood/issues/2558), [#2720](https://github.com/anomalyco/blood/issues/2720) |
| 6 | [`INDEXED BY` in a join](#6-indexed-by-in-a-join) | AI call queries | none found; related [#3634](https://github.com/anomalyco/blood/issues/3634) |
| 7 | [`json_group_array`](#7-json_group_array) | Maintenance | [#1739](https://github.com/anomalyco/blood/issues/1739) |
| 8 | [Stopping a running query](#8-stopping-a-running-query) | Query deadlines | none found |
| 9 | [Smaller gaps](#9-smaller-gaps) | Little; each has a workaround | see the section |

Gaps 1 to 3 come first: without them Botel cannot write, or cannot stay under its size cap. Each gap is a separate change. The issue search was by keyword, so search again, and check open PRs, before you start one.

## How to run the repros

```sh
cd apps/bsqlite && blood build bsqlitecli.main -o /tmp/bsqlite
/tmp/bsqlite :memory: "$(cat repro.sql)"
sqlite3 -batch -bail -separator "$(printf '\t')" :memory: "$(cat repro.sql)"
```

Unless a section says otherwise, `bsqlite` answers `unsupported SQLite feature` to every repro. The expected SQLite output is in the comment above each statement, with rows separated by ` / `.

Sections 4 to 7 share this fixture. Put it before each statement:

```sql fixture
CREATE TABLE s(t TEXT, id TEXT, up TEXT, op TEXT, st TEXT, ms INTEGER, PRIMARY KEY(t, id));
CREATE TABLE a(t TEXT, id TEXT, k TEXT, v TEXT, PRIMARY KEY(t, id, k));
CREATE TABLE j(id INTEGER PRIMARY KEY, r TEXT);
INSERT INTO s VALUES ('t','1',NULL,'ai.x','ok',1), ('t','2','1','b','error',2), ('t','3','2','ai.y','ok',3);
INSERT INTO a VALUES ('t','1','m','x'), ('t','2','m','y'), ('t','2','n','z');
INSERT INTO j VALUES (1,'[1,2]'), (2,'[3]');
```

## 1. Expression indexes

One index on an expression makes the whole database read-only, including unrelated tables. `CREATE INDEX` on an expression is refused too.

```sql alone
-- expect: 2
CREATE TABLE a(id INTEGER PRIMARY KEY, k TEXT, v TEXT);
CREATE INDEX i ON a(k, substr(v, 1, 64));
INSERT INTO a VALUES (1,'m','x'), (2,'m','y');
SELECT id FROM a WHERE k = 'm' AND substr(v, 1, 64) = 'y';
```

Botel's indexes use these key shapes:

- `(key, substr(value, 1, 64))`
- `(key, substr(value, 1, 64), octet_length(value), log_id)`, as a covering index
- `(..., substr(value, instr(value, '<literal>'), 428)) WHERE key = '<literal>'`, which is partial as well

**Done when**

- `CREATE INDEX` works, and `INSERT`, `UPDATE`, `DELETE` and upsert keep the index right. SQLite's `PRAGMA integrity_check` returns `ok` on the result.
- A database that SQLite created with such an index accepts writes.
- An equality or range on the same expression seeks in the index, and `--plan` shows it. Without this the index costs space and gives nothing.
- A query that needs only indexed expressions reads them from the index and not from the table.

**Start at** `schema/ddl.blood:888` (`write_index` refuses expression keys) and `query/index/access.blood:225` (`choose_index`).

## 2. Incremental auto-vacuum

Botel deletes old rows, then gives free pages back in small steps with `PRAGMA incremental_vacuum(N)`. A full `VACUUM` would hold the write lock too long.

```sql alone
-- expect: 2
PRAGMA auto_vacuum = INCREMENTAL;
CREATE TABLE t(a);
PRAGMA auto_vacuum;
```

A file that SQLite created in this mode opens for reading, but every write is refused:

```sh
sqlite3 av.db "PRAGMA auto_vacuum = INCREMENTAL; CREATE TABLE t(a)"
/tmp/bsqlite av.db "INSERT INTO t VALUES (1)"   # unsupported SQLite feature
```

**Done when**

- `PRAGMA auto_vacuum` can be read, and set to `INCREMENTAL` or `NONE` on an empty database.
- Writes keep the pointer-map pages right, checked with SQLite's `integrity_check` after page splits, overflow chains, dropped tables and FTS5 writes.
- `PRAGMA incremental_vacuum(N)` frees at most `N` pages and the file gets shorter after a checkpoint. It works in WAL mode with readers open.
- `FULL` mode is not needed. It can stay refused.

**Start at** `storage/admit/catalog.blood:141` and `:157` (`largest_root != 0 || incremental != 0` refuses the writer), `storage/space.blood` (page allocation), `storage/pager.blood:725` (header fields) and `session/pragma.blood`.

## 3. FTS5 `merge` and `usermerge`

An external-content index gets a delete marker for each removed row. If segments are not merged, the old entries and their markers stay in the file, so the index grows while the number of live rows does not.

```sql alone
-- expect: 1 / 2
CREATE TABLE l(id INTEGER PRIMARY KEY, b TEXT);
CREATE VIRTUAL TABLE f USING fts5(b, content='l', content_rowid='id', tokenize='unicode61');
INSERT INTO f(f, rank) VALUES ('usermerge', 2);
INSERT INTO l VALUES (1,'one two'), (2,'two');
INSERT INTO f(rowid, b) SELECT id, b FROM l;
INSERT INTO f(f, rank) VALUES ('merge', 200);
INSERT INTO f(f, rank) VALUES ('merge', -200);
SELECT rowid FROM f WHERE f MATCH 'two' ORDER BY rowid;
```

**What it costs.** 4,000 live log rows, 2,000 of them replaced in each round, indexed through triggers. Pages in use, one run:

| Engine | Round 10 | Round 30 | Round 60 | Total time |
| --- | --- | --- | --- | --- |
| `bsqlite` 0.0.23 | 837 | 1,068 | 1,707 | 6.1 s |
| SQLite, no `merge` | 262 | 319 | 643 | 0.9 s |
| SQLite, `merge` each round | 219 | 222 | 220 | 0.9 s |

**Done when**

- `merge` with a positive budget does a limited amount of work and can be repeated until nothing is left. A negative budget starts a merge of all segments, as in SQLite.
- `total_changes()` grows with the work a `merge` did, as in SQLite. Botel merges again later if it grew by at least the budget; SQLite's documentation tells callers to stop when it grew by less than 2.
- `usermerge` is stored in the FTS5 config and SQLite reads it back.
- A merge drops an entry together with its delete marker when no older segment needs the marker.
- In the workload above the page count stays flat, near SQLite's 220.
- SQLite accepts the result of `INSERT INTO f(f, rank) VALUES ('integrity-check', 1)`.

Botel's tests also use `optimize`, `rebuild` and `integrity-check`. They are useful, but come after `merge`.

**Start at** `fts5/dml_match.blood:169` (`fts_apply_insert` knows only `delete` and `pgsz`), `fts5/segment.blood` and `fts5/tombstone.blood`.

## 4. `WITH RECURSIVE`

Everything below is refused, also when the keyword is there but the CTE is not recursive.

```sql each
-- expect: 1 / 2 / 3
WITH RECURSIVE x AS (SELECT 1 q), n(i) AS (SELECT q FROM x UNION ALL SELECT i + 1 FROM n WHERE i < 3) SELECT i FROM n;

-- expect: 1 / 2
WITH RECURSIVE g(x) AS (VALUES (1), (2)) SELECT x FROM g;

-- expect: 3 / 2 / 1
WITH RECURSIVE w(t, id) AS (SELECT t, id FROM s WHERE id = '3' UNION SELECT s.t, s.up FROM w JOIN s ON s.t = w.t AND s.id = w.id WHERE s.up IS NOT NULL) SELECT id FROM w;

-- expect: m / n
WITH RECURSIVE n(k) AS (SELECT min(k) FROM a UNION ALL SELECT (SELECT min(a.k) FROM a WHERE a.k > n.k) FROM n WHERE n.k IS NOT NULL) SELECT k FROM n WHERE k IS NOT NULL;

-- expect: 1	1 / 2	2 / 3	3
SELECT id, (WITH RECURSIVE w(i, u) AS (SELECT o.id, o.up UNION ALL SELECT s.id, s.up FROM w JOIN s ON s.t = o.t AND s.id = w.u) SELECT count(*) FROM w) FROM s o;
```

In order: several CTEs in one `WITH`, a plain CTE under the keyword, a walk up a tree, a skip scan over distinct keys, and a recursive CTE inside a correlated subquery.

**Done when**

- All five return SQLite's rows. `UNION` drops rows already produced, so data with a cycle ends.
- The recursive part uses the indexes of the tables it joins. The skip scan does one seek per distinct key and does not read the table.
- A query without an end fails with `ResourceLimit`.

**Start at** `sql/clauses.blood:572`, `sql.blood:654` and `query/ctes.blood`. The skip scan also hits `MAX_CORRELATED_EXECS` (1,000,000, `query/relation.blood:134`) if each step counts as one execution.

## 5. Correlated subqueries outside the `SELECT` list

A correlated subquery with a `FROM` works in the `SELECT` list, also inside `coalesce` and with `json_each(outer.column)`. In other places it is refused:

```sql each
-- expect: 2
SELECT id FROM s WHERE EXISTS (SELECT 1 FROM a WHERE a.t = s.t AND a.id = s.id AND a.k = 'n');

-- expect: 2
SELECT id FROM s WHERE (SELECT v LIKE '%y%' FROM a WHERE a.t = s.t AND a.id = s.id AND a.k = 'm');

-- expect: 2
SELECT id FROM s WHERE rowid IN (1, 2) AND coalesce((SELECT v FROM a WHERE a.t = s.t AND a.id = s.id AND a.k = 'm'), op) = 'y';

-- expect: 2
SELECT j.id FROM j JOIN s ON s.ms = j.id WHERE coalesce((SELECT value FROM json_each(j.r) WHERE key = 0), s.op) = 3;

-- expect: 1 / 3
SELECT id FROM s WHERE NOT EXISTS (SELECT 1 FROM a WHERE a.t = s.t AND a.id = s.id AND EXISTS (SELECT 1 FROM a b WHERE b.t = s.t AND b.id = a.id AND b.k = 'n'));

-- expect: 3
SELECT sum((SELECT count(*) FROM a WHERE a.t = s.t AND a.id = s.id)) FROM s;

-- expect: 3 / 1 / 2
SELECT id FROM s ORDER BY (SELECT v FROM a WHERE a.t = s.t AND a.id = s.id AND a.k = 'm');

-- expect: 1 / 2 / 3
SELECT (SELECT iif(1, ms, 0) WHERE id > 0) FROM s;

-- expect: 0
SELECT count(*) FROM a WHERE rowid IN (SELECT a.rowid FROM a WHERE NOT EXISTS (SELECT 1 FROM s WHERE s.t = a.t AND s.id = a.id) LIMIT 5);
```

The last one is how Botel deletes orphans in small batches. The one before it is a subquery without a `FROM`, used to name a value once inside an expression.

**Done when** all nine return SQLite's rows, and the subquery runs only for rows that pass the cheaper conditions and uses its index. A search that tests 200 rows must not run it for the whole table.

**Start at** `query/subquery.blood:680` (`decorrelate`, the equality-only path used in `WHERE`), `:1520` (`validate_per_row_subs`, the per-row path that today serves only the `SELECT` list) and `query/subquery/bind.blood`. The simplest direction looks like using the per-row path wherever `decorrelate` gives up, but this is a guess from reading the code.

## 6. `INDEXED BY` in a join

The hint works on a single table, also for a partial index. Any join with the hint is refused, for a full index too. Without the hint the same joins work.

```sql each
-- expect: 2 / 2
CREATE INDEX i ON s(ms) WHERE st = 'error';
SELECT s.id FROM s INDEXED BY i LEFT JOIN a ON a.t = s.t AND a.id = s.id WHERE s.st = 'error';

-- expect: 1
CREATE INDEX i ON s(t, up) WHERE st = 'error';
SELECT p.id FROM s p CROSS JOIN s c INDEXED BY i ON c.t = p.t AND c.up = p.id AND c.st = 'error';

-- expect: 1 / 2
CREATE INDEX i ON s(t, up);
SELECT p.id FROM s p JOIN s c INDEXED BY i ON c.t = p.t AND c.up = p.id;
```

**Done when** the hint is accepted on the outer and on the inner table of a join, and the named index is used. For a partial index, conditions from `ON` and from `WHERE` both count as proof of its predicate. An outer join must not use a `WHERE` condition as proof for its inner table if that changes the result.

If the planner picks partial indexes without a hint ([#3634](https://github.com/anomalyco/blood/issues/3634)), Botel could drop its hints. That is not enough alone, because the picked index must also be the right one.

**Start at** `query/index/access.blood:225`, `query/join.blood:511` and `:1510`, and `query/join/plan.blood:376`.

## 7. `json_group_array`

```sql each
-- expect: ["1","2","3"]
SELECT json_group_array(id) FROM s;

-- expect: ["t"]
SELECT json_group_array(DISTINCT t) FROM s;

-- expect: []
SELECT json_group_array(id) FROM s WHERE 0;
```

**Done when** all three match SQLite. `group_concat(DISTINCT x)` already works, so the aggregate part exists. `json_group_object` is refused in the same place; Botel does not use it.

**Start at** `sql/expr.blood:146`. `tcl_parity_d_tests.blood:45` expects these forms to be refused, so change that test in the same commit.

## 8. Stopping a running query

Botel gives every read a deadline. With SQLite it uses `sqlite3_progress_handler`, which can stop a query in the middle of a scan or a sort. It also calls `sqlite3_interrupt` at shutdown.

This gap comes from reading the source, and was not run. `compat/README.md:135` says that an interrupt takes effect only between steps, so one long step such as an aggregate over a big table cannot be stopped. The shim refuses a progress handler (`compat/sqlite3_shim.c:7190`). No deadline option was found in the native API.

**Done when** a caller can give a statement a deadline or a cancel signal, the engine checks it inside scans, sorts, aggregates, FTS5 matching and recursive CTEs, and the connection still works after the stop. Check the design with the maintainers first, because it adds public API.

## 9. Smaller gaps

| Gap | SQLite | `bsqlite` | Botel's need |
| --- | --- | --- | --- |
| Writes after SQLite ran `ANALYZE` ([#3306](https://github.com/anomalyco/blood/issues/3306), has a patch) | Work | Every write is refused | Existing files only. `session/writer.blood:912` refuses `sqlite_*` tables |
| `ANALYZE`, `PRAGMA optimize` | Work | Refused | None today |
| `SELECT page_count FROM pragma_page_count` ([#4116](https://github.com/anomalyco/blood/issues/4116) is the same family) | Works | `not found` | Can use three `PRAGMA` calls |
| `PRAGMA journal_size_limit = N` | Sets the limit | Refused | Keeps the `-wal` file small after a burst |
| `PRAGMA query_only = ON` | Works | Refused | Can use a read-only open |
| `PRAGMA wal_checkpoint(NOOP)` | Works | Refused | Can use `PASSIVE` |
| `PRAGMA mmap_size = N` | Maps the file | Accepted, returns `0` | Read speed only |
| `EXPLAIN QUERY PLAN` | Works | Refused | Tests only. `--plan` helps, [#3747](https://github.com/anomalyco/blood/issues/3747) asks for the index name |
| `INSERT INTO f(rowid, b)` with a rowid already in an external-content index | Accepted | `constraint failed` | None |
| FTS5 `'delete'` of a rowid that was never indexed | Accepted | `corrupt page, cell, or record` | None |
| `SELECT unixepoch('subsec')` | Current time | `NULL`; `unixepoch('now', 'subsec')` works | None. A wrong answer without an error, so worth a fix |

## Speed

Not a blocker, but Botel's first reason to use the C library was ingest speed. Inserting 20,000 rows, one run each:

| Case | `bsqlite` 0.0.23 | SQLite |
| --- | --- | --- |
| No FTS5 | 0.06 s | 0.02 s |
| FTS5, direct insert | 0.20 s | 0.10 s |
| FTS5, through a trigger | 0.48 s | 0.10 s |

The trigger path is the one Botel uses, and it has the largest difference. [#3635](https://github.com/anomalyco/blood/issues/3635) matters for search: `MATCH ... LIMIT` collects all matches first, and fails with `ResourceLimit` on a common word.

## Working in the Blood repository

Read its `AGENTS.md`, `docs/style.md` and `docs/invariants.md` first; they win over this file. For every gap:

1. Run the repro on the current `main`.
2. Add a focused test with the repro. Compare with SQLite through `pkg/bsqlite/oracle` where the file format changes.
3. Run `blood test -k '<name>'` on the test file while you work, then `blood check` and `blood lint`.
4. Update "Supported" and "Unsupported" in `pkg/bsqlite/README.md` in the same commit.

A refusal is better than a wrong answer or a damaged file. If a part of a gap is too large, keep refusing that part with `Error.Unsupported`.

## Final check

After gaps 1 to 7, Botel's store tests can run against `pkg/bsqlite/compat`, the `libsqlite3` replacement. They run about 700 distinct statements. The progress handler (gap 8) must work in the shim first, or be switched off for that run.

## Limits of this list

- It comes from replaying Botel's statements with values written in as literals. Bound parameters were not tested.
- A query was cut down to its first cause. After one gap is closed, the same query can show another.
- `ATTACH` ([#1648](https://github.com/anomalyco/blood/issues/1648)) and `VACUUM INTO` ([#1827](https://github.com/anomalyco/blood/issues/1827)) were not looked at.

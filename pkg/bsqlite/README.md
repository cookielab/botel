# bsqlite

Pure-Blood SQLite 3 reader, transaction engine and WAL writer. Reads real databases and uncheckpointed WAL frames, runs SQL scripts, edits B-trees page by page, and publishes via rollback journals or WAL transactions. No `unsafe`, no `.copy()`. Read [file access and limits](#file-access-and-limits) before sharing a file with SQLite.

## Quick start

CLI: `cli/` (`bsqlitecli.main`).

```sh
blood build bsqlitecli.main -o /tmp/bsqlite
/tmp/bsqlite [--header] [--plan] path/to/file.db ["SQL script"]
```

`--header` prints column names before each nonempty result; `--plan` prints the access path on stderr so stdout stays comparable with `sqlite3`. Stdin scripts and `:memory:` work. **A SQL error leaves stdout empty for the entire script**; an error discards the open transaction, earlier commits survive, and an open transaction at end of input rolls back.

## Library API

Dependency: `Dep { name: "bsqlite", caps: [.Clock, .Fs, .Random, .Stdio] }`. `Database` owns one validated snapshot and catalog with typed `?`/`?NNN` binding (1–32,766; values are bound, never interpolated):

```blood
let db: bsqlite.Database = bsqlite.Database.open("/path/to/app.db")?
defer bsqlite.Database.close(move db)
let params: Vec<bsqlite.OwnedVal> = [bsqlite.OwnedVal.Int(42)]
let rows: bsqlite.RowSet = db.query_params("SELECT id, name FROM items WHERE id = ?", params.view_of())?
```

**Set the clock before using SQL dates.** Until you do, it is stopped at 2026-12-15 16:00:00 UTC, so results repeat exactly. That affects `'now'`, `CURRENT_DATE`, `CURRENT_TIME`, `CURRENT_TIMESTAMP` and columns that default to them. The clock stays at the time you set, so set it before each statement that needs the current time:

```blood
db.set_clock_wall_ns(std.sys.Clock.wall().ns)
```

- `'localtime'` is UTC unless you call `db.set_zone_offset_s`.
- [`sql.sqlite`](../sql/sqlite/README.md), `execute_script_stdio` and the command-line tool set the clock for you, in UTC. A script keeps the time it started.
- `execute_script` and `execute_script_in` always use the stopped clock.
- From C, `bsqlite_set_real_clock(db, 1)` turns on the current time, in UTC. `bsqlite_set_clock_ns` sets a fixed time and time-zone offset. Use that one in Wasm, where the clock otherwise stays stopped.

**Seed the connection before calling `random()` or `randomblob()`.** A freshly opened `Database` starts unseeded, and `random()` / `randomblob()` fail with `Error.UnseededRandom` until you supply a 32-byte seed for its per-connection ChaCha20 stream (`std.crypto.chacha20_block`, wiped on close):

```blood
db.seed_random()?              // draws 32 bytes from std.sys.Random
db.set_random_seed(seed_32)?   // or pass an explicit [u8; 32] (e.g. tests or Wasm)
```

- [`sql.sqlite`](../sql/sqlite/README.md), `execute_script_stdio` and the command-line tool seed each connection from `std.sys.Random` for you.
- `execute_script` and `execute_script_in` stay unseeded and fail with `Error.UnseededRandom` on `random()` / `randomblob()`.
- From C, native `bsqlite_open`, `bsqlite_open_image` and `bsqlite_open_v2` seed each connection from `std.sys.Random.Live` automatically. On freestanding `wasm32`, those calls stay import-free and leave the connection unseeded until the host calls `bsqlite_set_random_seed(db, seed, 32)`.

`Database.open` stays a reader. Writers use `open_rw(path)` or `open_writer(path, scratch)`; existing files must pass writer admission. `exec` discards output, returns the final `Outcome`, stops at first error, and does not roll back at end of input (close does). `write_tsv_params` writes bound queries. After a failed publish, close and reopen; never assume the commit is absent. Typed SQL: [pkg/sql](../sql/README.md), [pkg/sql/sqlite](../sql/sqlite/README.md); script helpers: `execute_script`, `execute_script_in`, `execute_script_stdio`.

`prepare` takes one statement (DML/DDL on a reader fails `Transaction`, except no-op `IF [NOT] EXISTS` DDL); handle **both** the try result and `bsqlite.Statement.finish(move st, mut db)` (consumes the linear statement even on `Failed(e)`; `WrongOwner(st)` returns it for the right database; if the parent closed first, consume orphans with `Statement.release_closed(move st)`). Many idle statements can coexist; while one yields rows, interleaved/re-entrant calls on the same database return `Busy`. A poisoned pager requires finishing all statements and closing without retry. For `RETURNING` writes, a yielded row is **not** a commit acknowledgment: `Done`, early `reset`, or `finish` completes the write once (and runs autocommit deferred FK checks) — always check its error.

Controls: `BEGIN/COMMIT/ROLLBACK`, `SAVEPOINT/RELEASE/ROLLBACK TO` (up to 64 savepoints). Default `open*` constructors currently retain an all-zero hash key; call `*_with_key(..., key: std.crypto.SipKey)` with a key from `std.sys.Random` when querying untrusted data (HashDoS protection). `open_rw_trusted` / `open_writer_trusted` skip full B-tree/freelist admission and trust secondary indexes: caller-vouched local files only. `PRAGMA integrity_check` checks live B-trees, `NOT NULL`/`STRICT` column rules, secondary indexes, the freelist, and full page ownership (skipping the total-page count check on `auto_vacuum` headers); use `Database.open_writer` when upfront verification on open and refresh is required.

## File format and SQL support

Format follows SQLite 3: 100-byte header (page size 1→65536, format 1–2, `usable >= 480`, schema format 1–4, UTF-8), B-trees with overflow chains, and `sqlite_schema` parsing (`STRICT`, `WITHOUT ROWID`, `INTEGER PRIMARY KEY`, `COLLATE`, `DEFAULT`, generated columns, indexes, views). `-wal` verification streams with a bounded `page -> frame` map; hot rollback journals overlay read-only. Writes require UTF-8, schema format 4 or empty, `usable >= 480`, NONE or INCREMENTAL auto-vacuum; reserved trailers are preserved; unsupported schema objects (including non-FTS5 virtual tables) are refused on write.

**Supported:** Non-unique rowid indexes on deterministic `substr`, `instr` and `octet_length` calls, including mixed column keys and partial predicates. Matching predicates support equality and range probes. Simple projections of covered keys and ordered queries using only indexed columns and the rowid can read directly from the index. In incremental mode, DROP fills gaps in the root page sequence so SQLite can allocate the next root. Sequential clustered inserts leave space on the new right leaf. Other index splits redistribute records across siblings. Mutations on WITHOUT ROWID tables can seek inclusive tuple ranges over a complete ascending integer primary key. Ordinary comparisons can establish a partial IS NOT NULL predicate. Other expression keys and unique expression indexes are refused.

**Supported:** `EXPLAIN QUERY PLAN` describes SELECT, UPDATE and DELETE access paths. Secondary index names also appear in `--plan`. The report is flat and omits runtime join reordering, temporary sorts and probes selected from observed row counts.

**Supported:** Full `ANALYZE` writes SQLite-compatible `sqlite_stat1` prefix counts. `PRAGMA optimize` initializes missing statistics for indexed databases. Existing `sqlite_stat4` samples survive ordinary writes and are cleared on analysis. The planner does not yet cost plans using these statistics.

**Supported:** FTS5 `usermerge`, `merge`, `optimize`, `rebuild` and `integrity-check` for standard and external-content indexes. Standard indexes compact groups of four segments and can consolidate up to 16 input leaves across levels on insert. Positive requests select one eligible level unless all input pages fit the budget. Negative requests restart across all levels, including partial output. Merge budgets are measured in output pages and pause between whole terms. External indexes accept repeated rowids and missing deletes. Rebuild and content verification materialize rows within the query memory budget. Manual merges of contentless-delete indexes remain unsupported.

**Supported:** SELECT/VALUES/WITH (including two-arm recursive UNION and UNION ALL, bounded by the query memory budget), joins with `INDEXED BY` (including proven partial predicates and composite probes using outer text values), set ops, subqueries (including per-row correlated projections, filters, ordering, inner join conditions and scalar aggregate arguments), `BINARY`/`NOCASE`/`RTRIM`, `GLOB`/`NOT GLOB`, grouping/ordering/limits, aggregates with `FILTER` (including `json_group_array` and `string_agg` without `ORDER BY`), 11 built-in window functions, SQLite scalar/JSON1/date-time functions (including implicit now with `subsec`), built-in unqualified `json_each`/`json_tree` table-valued functions (text/JSON5, including lateral joins; predicates on hidden `json`/`root` columns act as post-filters), scalar subqueries in INSERT VALUES, `RETURNING`, conflict policies, upserts, foreign keys, `ALTER TABLE` (including DROP COLUMN with trigger dependency checks), triggers, views, `PRAGMA incremental_vacuum(N)`, `VACUUM` / `VACUUM MAIN` on databases without pointer maps or after requesting `auto_vacuum=NONE`. **Unsupported:** FULL auto-vacuum writes, multiple recursive arms and recursive ORDER BY/LIMIT, partial indexes justified only by WHERE on the nullable side of LEFT JOIN, `RIGHT`/`FULL`/`NATURAL` joins, `REGEXP`, `MATCH` outside non-negated FTS5 queries (including `NOT MATCH` and schema expressions), custom collations, virtual tables (except FTS5 — default content-bearing, contentless `content=''` with `contentless_delete=0|1`, and external-content `content='...'` / `content_rowid='...'`, using `[porter] [unicode61 [remove_diacritics 0|1|2]]` with `columnsize=1` and `detail=full`; other options such as `prefix=` fail — and the built-in `json_each`/`json_tree` TVFs), UTF-16, `VACUUM INTO` / `VACUUM <other>`, `ATTACH`/`DETACH`, table-specific `ANALYZE`, bytecode `EXPLAIN`, `ORDER BY` inside aggregates, windowed `json_group_array`, `json_group_object`, `json_pretty`, `jsonb_*`, super-journal, per-row correlation inside window arguments and grouped projections; TEMP objects and trigger-body restrictions apply.

**Durability:** `PRAGMA foreign_keys` defaults OFF per connection and must be toggled outside transactions (changing it inside one is a no-op); deferred checks run at `COMMIT`, transaction-opening `RELEASE`, or autocommit completion (including `RETURNING` reset/finish), and toggling `defer_foreign_keys` off mid-transaction can forget violations. WAL commits flush every commit by default on non-macOS platforms (and under explicit `FULL`/`EXTRA`). On macOS, an existing WAL (and a database switched to WAL, immediately when pageless or after its first page access when populated) defaults to `synchronous=1` (`NORMAL`), matching Apple SQLite. `synchronous=NORMAL` defers the WAL commit flush to checkpoint (**can lose recent commits on power failure**) and in `DELETE` mode omits the pre-arm journal sync and the post-unlink directory sync. `OFF` behaves like `NORMAL` in WAL mode (skips the per-commit drain; checkpoints still drain the log before backfilling, completing a non-passive checkpoint, or retiring a backfilled log) and performs no syncs in `DELETE` mode. `fullfsync` defaults `OFF` (`fdatasync` on Linux; `F_BARRIERFSYNC` or `fsync` on macOS); when `ON` and a per-commit WAL drain runs (i.e. non-macOS default, `FULL`, or `EXTRA`, not `NORMAL`, macOS default WAL `synchronous=1`, or `OFF`), it upgrades that drain to `fsync` on Linux or `F_FULLFSYNC` on macOS.

## File access and limits

On POSIX a read-only batch runs while SQLite commits and checkpoints in WAL mode: one snapshot per statement or one pinned snapshot for an explicit read transaction. Idle readers hold only shared presence locks, not a read mark; long transactions delay checkpoints and WAL reuse. Unrecognized rollback journals, unknown WAL versions, mismatched page sizes, or WAL headers disagreeing with a live `-shm` fail closed; contention returns `database is locked` — retry the batch. Without a live index, main plus `-wal` can be read without `-shm` (a zeroed/torn header means an empty log, as in SQLite recovery); an index appearing mid-scan discards the batch.

**Locking:** nonblocking `fcntl` open-file-description locks on Linux/macOS; a read-only `-shm` (cannot be opened writable) fails closed with `database is locked`, and a POSIX reader refuses the no-`-shm` WAL fallback when another main-file lock is visible. Rollback-mode writers hold one exclusive lease excluding all other users. POSIX WAL writers share the database, join the live `-shm`, and take the WAL write lock only per write transaction; `locking_mode=EXCLUSIVE` takes the lease at once (unlike SQLite's lazy acquire), `NORMAL` returns it. On Windows (`LockFileEx`), writers hold an exclusive main lock until close in both modes, even across `locking_mode=NORMAL`, and flush file handles with `FlushFileBuffers` (no directory sync). An idle `-shm` is pinned and invalidated by an exclusive Windows writer, while shared WAL mode, a reader seeing `-shm`, a live foreign `-shm`, a `-shm` not a whole 32 KiB multiple, or a 0-byte `-shm` (on write or checkpoint) are refused.

**Files/writes:** a lease holding its `-wal` can run statements through its descriptors after rename or unlink. On Linux and macOS, prepared DELETE-mode writes without `RETURNING` can continue editing private pages under the transaction's exclusive main lock after rename or unlink. A changed name makes commit fail before journal creation or publication. On Windows without a `-shm` file, the exclusive writer checks file identities on cache misses and before commit and checkpoint. New opens, mode switches and lease handback verify names against the descriptors. A mutable sidecar must report exactly one hard link when admitted: this includes `-shm` even for readers, and `-wal` and `-journal` for writers. The main file and read-only WAL/journal inputs may have hard links. Closing a writable connection when no other connection has the database open checkpoints committed frames into main and removes `-wal` and `-shm`; keep `-wal` with main while any connection is open or after an unclean exit. Use a private directory: admission does not prevent someone from adding links later. On POSIX, new main database files use mode `0o644` masked by umask; new `-journal`, `-wal`, and `-shm` sidecars derive their creation mode from the open main descriptor (`(mode & 0o777) | 0o600`, or `0o644` when a virtual filesystem reports mode `0`), masked by umask, and user/group ownership is not copied. On Windows, POSIX mode bits are ignored and new sidecars inherit the parent directory's ACL rather than the main file's ACL. Writes edit pages in place, keep changes private until commit, spill to scratch when full, journal overwritten pages before DELETE commits, and append page 1 last for WAL commits. Malformed input fails closed with a typed `Error`.

**WAL frame limit:** a WAL commit fails with `Error.ResourceLimit` (and leaves the committed database unchanged) when the committed frames already in the current `-wal` generation plus the pages written by the commit exceed 262,144 frames (1 GiB of page data at 4 KiB pages, excluding the 24-byte frame headers). Earlier uncheckpointed commits count toward this limit, so a transaction that fits on its own can still fail until a complete checkpoint (such as `PRAGMA wal_checkpoint(FULL)`) with no blocking readers lets the next commit reuse the WAL from frame 1. A partial checkpoint backfill pass (when a shared `PASSIVE` checkpoint stops short of the last committed frame at a reader mark) also caps distinct pages at 262,144 (`Error.ResourceLimit`); full backfills walk the existing WAL page map without that cap (bsqlite's own commits stay bounded to 262,144 frames). WAL byte-buffer replay caps distinct mapped pages at 262,144 (`Error.Unsupported`). `DELETE` journal mode does not have this frame limit.

## Foreign callers (C ABI) and Wasm

ABI version 1 exports `bsqlite_*` — **not** the SQLite C ABI — from the nested `pkg/bsqlite/cabi` package (`bsqlite.cabi`) so pure-Blood callers of `bsqlite` need no FFI authority. `blood build bsqlite.cabi --cdylib --emit-header blood_sqlite.h -o libblood_sqlite.so` generates `blood_sqlite.h` with declarations, `BSQLITE_*` constants and status codes.

- Enter each native thread with `blood_thread_enter()` (**0 on success**) and leave with `blood_thread_leave()`. Keep the originating library image loaded until all handles and threads finish. `bsqlite_abi_version()` returns `1`. **Other `bsqlite_*` calls** return `1` on success, `100`/`101` for ROW/DONE from step, negative on error, and **zero is a fatal runtime trap** — immediately inspect `blood_last_trap_code()` / `blood_last_trap_msg()`; never retry an uncertain write.
- `open` takes a nonempty NUL-free UTF-8 path and exactly READONLY or WRITER; do not mix with another engine on the same inode **in the same process**. `exec` discards rows; `prepare` takes one statement; bind slots start at 1, columns at 0; `reset` retains bindings until cleared explicitly (`bsqlite_clear_bindings`). `open_image` imports into a private memory volume without acquiring a lease on the source file; `export_image` exports only an idle, committed volume.
- Opaque `uint64_t` handles allow many idle children and one active execution; BUSY means retry, FILE_BUSY is a lock error, and an entered finalize consumes the child even on error. Buffers must be live, disjoint, and aligned; `(NULL,0)` binds **empty** TEXT/BLOB (use `bsqlite_bind_null` for NULL; `NaN` becomes NULL). Byte outputs report full length via `needed` and write only the prefix that fits; check status before use and discard even a partially written image on error. Non-integer rowid coercion (including `NULL` on `UPDATE`) returns `BSQLITE_MISMATCH` (−20), while `NULL` on `INSERT` requests an automatic ID; duplicate keys return `BSQLITE_CONSTRAINT` (−19).
- Freestanding wasm32 has no file access: one serialized owner per instance, discard after a trap, 32-bit pointers/lengths, BigInt handles/i64, little-endian, reacquire views after every call. Snapshot interface only, not file-backed WAL or durable storage.

## Interop and related packages

Run `sh pkg/bsqlite/oracle/acid.sh BSQLITE SQLITE3` with `blood` on `PATH`; see the [ACID test guide](oracle/bench_acid_README.md). [compat/](compat/README.md) is a C11 `libsqlite3` shim; [pkg/sql/sqlite](../sql/sqlite/README.md) is the typed SQL layer.

### Cancellation

Use `CancelSignal.new()` and `db.set_cancel_signal(signal)` before running a
query. A concurrent caller can use `signal.cancel()` while the database is
busy. Scans, aggregation, sorting, FTS5 matching and recursive queues check
the signal and return `Error.Interrupted`. Call `db.clear_cancel_signal()`
before reuse and `CancelSignal.close(move signal)` to release the token.
Signals are single-use. `db.set_deadline(time)` needs no other caller: statements
that still run after `time` fail with `Error.Interrupted` until
`db.clear_deadline()`. A sort isn't interrupted by a deadline. The C shim also supports progress handlers and
interrupts inside a step. Individual I/O calls cannot be interrupted.

Connection settings include `query_only`, `journal_size_limit` and
`mmap_size`. Mapped reads use pinned main-file pages within the requested
range. Unmapped pages and WAL frames continue through descriptor I/O.
A fully backfilled oversized WAL can be truncated when reader locks permit.
`wal_checkpoint(NOOP)` reports frame counts without backfilling. The
`pragma_page_count`, `pragma_page_size` and `pragma_freelist_count` relations
expose the current snapshot. `PRAGMA optimize` currently performs no analysis.

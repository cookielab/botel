# Botel's bsqlite fork

Imported from [Blood at 4f1f5c7](https://github.com/anomalyco/blood/tree/4f1f5c7422eca9eb875983041877acf238437243)
under the [MIT license](LICENSE). Synced through
[Blood v0.0.27](https://github.com/anomalyco/blood/tree/635fdfc3b31d20361847ba01d5da6d3fd8193937/pkg/bsqlite),
including the CLI and C shim. The fork keeps Botel's expression indexes,
incremental vacuum, FTS5 maintenance, statement deadlines and query plans.

Of the one engine change in Blood 0.0.28,
[611eea84f](https://github.com/anomalyco/blood/commit/611eea84fb86d46963ce7c3344749d35596466c6),
the fork has [only the streaming token lookup](../../docs/specs/5.17-fts5-token-lookup.md).
Each token keeps a budget of its own, because with upstream's shared one,
searches that Botel answers today fail with `ResourceLimit`. Leave the rest out
when merging: direct counting for `bm25()`, the bounded `FtsTombCache` and
charges for the capacity of vectors.

Of Blood 0.0.29 the fork has only what it needs to compile and pass its tests
there: the owned descriptors of
[5c6d56e9](https://github.com/anomalyco/blood/commit/5c6d56e9) and the sizes in
the trigger tests of
[00426170](https://github.com/anomalyco/blood/commit/00426170).

The [engine](README.md), [command-line
client](cli/) and [C shim](compat/) share a separate
workspace, so that Botel's checks don't run their tests. Botel's own workspace
has only the engine, as a member.
In Blood's repository the client is in `apps/bsqlite` and the oracle in
`tools/bsqlite-trust`. Botel keeps the oracle of 0.0.26 in `oracle/`. Paths
such as `pkg/bsqlite/oracle` in the engine's documentation start at Botel's
root.

From this directory, with Botel's pinned Blood compiler, run

```sh
blood pkg fetch
blood check
blood test cli
blood build bsqlitecli.main -o /tmp/bsqlite
sh compat/build.sh /tmp/libsqlite3.so
```

Local build changes use the installed standard library, lock the test dependency
on `verify`, and handle EPERM through the 0.0.23 I/O error representation.
See the [acceptance criteria](../../docs/specs/bsqlite.md) and
[original repros](../../docs/research/bsqlite-gaps.md).

## Botel compatibility checks

Install the tools in Botel’s mise configuration first. Run these checks from
this directory with Clang and Bash available.

```sh
./test-gaps.sh
SQLITE3=path/to/sqlite3 ./test-interop.sh
```

[The interop check](test-interop.sh) lets the bsqlite command line and the
[original one](https://sqlite.org/download.html) take turns on one database.
After each turn the original checks the file and both must read the same.

[The SQL comparison](test-gaps.sh) extracts the 23 examples directly from
the gap report and runs each on fresh in-memory databases. It builds the
reference program with FTS5 from [SQLite's amalgamation](oracle/sqlite3.c).

Botel's store tests, `blood test src/store --release` from Botel's root, run on
the engine without the shim. [test_progress.c](compat/test_progress.c) checks
interruption and connection reuse in C.

The native tests also exercise suspended FTS merges, incremental vacuum,
expression indexes and correlated plans. Run them from this workspace with

```sh
blood test fts5/merge_tests.blood
blood test transaction_tests.blood
```

See [supported SQL and limits](README.md#file-format-and-sql-support)
before using the fork with other workloads.

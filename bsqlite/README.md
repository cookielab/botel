# Botel's bsqlite fork

Imported from [Blood at 4f1f5c7](https://github.com/anomalyco/blood/tree/4f1f5c7422eca9eb875983041877acf238437243)
under the [MIT license](LICENSE). The [engine](pkg/bsqlite/), [command-line
client](apps/bsqlite/) and [C shim](pkg/bsqlite/compat/) share a separate
workspace so testing the fork does not change Botel's production driver.

From this directory, with Botel's pinned Blood compiler, run

```sh
blood pkg fetch
blood check
blood test apps/bsqlite
blood build bsqlitecli.main -o /tmp/bsqlite
sh pkg/bsqlite/compat/build.sh /tmp/libsqlite3.so
```

Local build changes use the installed standard library, lock the test dependency
on `verify`, and handle EPERM through the 0.0.23 I/O error representation.
See the [acceptance criteria](../docs/specs/bsqlite.md) and
[original repros](../docs/research/bsqlite-gaps.md).

## Botel compatibility checks

Install the tools in Botel’s mise configuration first. Run these checks from
this directory with Clang and Bash available.

```sh
./test-gaps.sh
./test-store.sh
```

[The SQL comparison](test-gaps.sh) extracts the 23 examples directly from
the gap report and runs each on fresh in-memory databases. It builds the
reference program with FTS5 from Botel’s vendored SQLite amalgamation.

[The store check](test-store.sh) builds the shim, checks interruption and
connection reuse in C, and runs Botel’s unchanged store tests in a temporary
directory. Only the copy’s native linkage changes. The test omits
Botel’s production C source. Both scripts remove their temporary files on exit.

The native tests also exercise suspended FTS merges, incremental vacuum,
expression indexes and correlated plans. Run them from this workspace with

```sh
blood test pkg/bsqlite/fts5/merge_tests.blood
blood test pkg/bsqlite/transaction_tests.blood
```

See [supported SQL and limits](pkg/bsqlite/README.md#file-format-and-sql-support)
before using the fork with other workloads. The compatibility checks exercise
Botel’s store and leave production driver selection unchanged.

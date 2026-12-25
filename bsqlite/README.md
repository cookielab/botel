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

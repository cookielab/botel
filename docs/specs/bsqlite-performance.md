# bsqlite performance

Botel on the [bsqlite fork](bsqlite.md) takes at most twice the time it takes
on the C library it ships, SQLite 3.55.0 as compiled at `115fa293`.

The comparison runs one Botel binary against two shared libraries, so only the
engine differs. It covers log, trace and metric ingest, span search, retention
and every read of the store, on databases of the same content. Results of both
engines must be equal.

- Compare whole workloads and the time of each SQL statement. A statement that
  takes long only on a large table counts too, because databases grow.
- Prefer the access path SQLite picks over making a worse one faster.
- Keep the durability, conflict and error behavior. A fast path proves what it
  needs before it changes a page and leaves everything else to ordinary DML.
- A change may not add failures to the engine's own tests, and the store suite
  must pass on the shim.

29 of the engine's tests already failed when this work began, at `a19bbdb`.

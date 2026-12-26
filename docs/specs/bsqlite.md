# Botel's bsqlite fork

Keep an independently buildable Blood workspace in `pkg/bsqlite/` with the engine,
CLI, C ABI, compatibility library, upstream tests, license and source revision.
Leave Botel on its current production driver until the fork passes the store
suite. The engine must work without linking SQLite. Use SQLite as an independent
oracle for SQL results, persisted indexes, FTS5, page ownership and WAL files.

[The gap report](../research/bsqlite-gaps.md) defines the acceptance cases.
Run the examples on the imported revision and after each relevant change.
Include native tests for the SQL and plan paths, file exchanges in both
directions for storage changes, and C tests for interruption and recovery.

1. Maintain deterministic expression and partial indexes on every write and
   use matching expressions for range, equality and covering reads.
2. Maintain incremental auto-vacuum pointer maps and reclaim pages within
   the requested budget while preserving WAL reader snapshots.
3. Persist FTS5 merge configuration, consolidate segments within the requested
   budget, account for changes, and check retention against SQLite.
4. Execute recursive CTEs with bounded work, duplicate elimination for UNION,
   indexed joins and correlated lookups.
5. Evaluate correlated expressions after cheaper filters in predicates,
   ordering and aggregates, including nested scopes.
6. Honor join index hints and require sound proof for partial predicates.
7. Match SQLite JSON array aggregation, including DISTINCT and empty input.
8. Interrupt long statements inside a step and leave the connection reusable.
9. Cover statistics, pragmas, query plans, external-content FTS writes and
   subsecond time as listed in the report.

Unsupported cases must fail explicitly before publishing unsafe changes.
Finish with Blood checks, lint, focused tests and Botel store tests linked to
the fork's shim. Compare bounded work and file growth separately from SQL text.

# Test parity with Motel

Motel 0.2.8 (`31186212`) has 192 test declarations in 14 files. Each one ends up ported, adapted, or dropped with a reason. Ported tests keep Motel's names.

| Motel file | Declarations | Ported | Adapted | Dropped | Open |
|---|---|---|---|---|---|
| `src/telemetry.test.ts` | 58 | 11 | 2 | 0 | 45 |
| `src/ui/waterfallNav.test.ts` | 41 | 0 | 0 | 0 | 41 |
| `src/ui/aiChatModel.test.ts` | 28 | 0 | 0 | 0 | 28 |
| `src/daemon.test.ts` | 14 | 0 | 5 | 0 | 9 |
| `src/ui/waterfallFilter.test.ts` | 11 | 0 | 0 | 0 | 11 |
| `src/ui/filterParser.test.ts` | 9 | 0 | 0 | 0 | 9 |
| `src/domain.test.ts` | 8 | 0 | 0 | 0 | 8 |
| `src/ui/traceSortNav.repro.test.ts` | 7 | 0 | 0 | 0 | 7 |
| `src/otlp.test.ts` | 5 | 5 | 0 | 0 | 0 |
| `src/httpListPolicy.test.ts` | 4 | 0 | 0 | 0 | 4 |
| `src/ui/waterfallNav.repro.test.ts` | 3 | 0 | 0 | 0 | 3 |
| `src/ui/cachedLoader.test.ts` | 2 | 0 | 0 | 0 | 2 |
| `src/ui/serviceSelection.test.ts` | 1 | 0 | 0 | 0 | 1 |
| `src/ui/traceDetailsWidth.repro.test.ts` | 1 | 0 | 0 | 0 | 1 |
| **Total** | **192** | **16** | **7** | **0** | **169** |

## Ported so far

From `telemetry.test.ts`, in `src/store/`: "creates fresh DBs with auto_vacuum=INCREMENTAL", "lists trace summaries without loading spans", "lists trace summaries filtered by service", "lists services with recent child-span activity even when the root started earlier", "returns trace details through the query worker when spans share empty event arrays", "looks up a span directly by spanId", "incremental_vacuum reclaims pages back to the OS after deletes", "retention prunes old correlated orphan logs and preserves recent logs", "does not rewrite legacy auto_vacuum databases on startup", "uses the canonical earliest root when directly looking up a later root span" and "lists spans for a trace".

From `otlp.test.ts`, in `src/otlp/`: all five.

Adapted from `telemetry.test.ts`, in `src/store/`:

- "retention cleans orphan log indexes even when no logs are deleted". It only leaves attributes behind, because an index entry cannot outlive its log.
- "incrementally backfills historical AI FTS content". The upgrade from version 2 fills the index in one go.

Adapted from `daemon.test.ts`, in `web/test/health.test.ts`, `logs.test.ts` and `maintenance.test.ts`. They start the server directly until 1.8 adds the daemon:

- "accepts OTLP protobuf log payloads". It also checks that the answer is protobuf.
- "health responds while ingest readiness waits for a write lock". A request to store a span is what waits, because opening an existing database needs no lock.
- "an expensive retained-database query cannot block health". The query is a trace of 100,000 spans, because statistics come in 1.5.
- "large retained schema maintenance cannot block health". The start upgrades a version 2 database, because Botel builds indexes only then.
- "configured size retention evicts oldest logs first".

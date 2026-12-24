# Test parity with Motel

Motel 0.2.8 (`31186212`) has 192 test declarations in 14 files. Each one ends up ported, adapted, or dropped with a reason. Ported tests keep Motel's names.

| Motel file | Declarations | Ported | Adapted | Dropped | Open |
|---|---|---|---|---|---|
| `src/telemetry.test.ts` | 58 | 52 | 6 | 0 | 0 |
| `src/ui/waterfallNav.test.ts` | 41 | 41 | 0 | 0 | 0 |
| `src/ui/aiChatModel.test.ts` | 28 | 27 | 1 | 0 | 0 |
| `src/daemon.test.ts` | 14 | 7 | 6 | 1 | 0 |
| `src/ui/waterfallFilter.test.ts` | 11 | 11 | 0 | 0 | 0 |
| `src/ui/filterParser.test.ts` | 9 | 9 | 0 | 0 | 0 |
| `src/domain.test.ts` | 8 | 8 | 0 | 0 | 0 |
| `src/ui/traceSortNav.repro.test.ts` | 7 | 7 | 0 | 0 | 0 |
| `src/otlp.test.ts` | 5 | 5 | 0 | 0 | 0 |
| `src/httpListPolicy.test.ts` | 4 | 4 | 0 | 0 | 0 |
| `src/ui/waterfallNav.repro.test.ts` | 3 | 3 | 0 | 0 | 0 |
| `src/ui/cachedLoader.test.ts` | 2 | 2 | 0 | 0 | 0 |
| `src/ui/serviceSelection.test.ts` | 1 | 1 | 0 | 0 | 0 |
| `src/ui/traceDetailsWidth.repro.test.ts` | 1 | 1 | 0 | 0 | 0 |
| **Total** | **192** | **178** | **13** | **1** | **0** |

## Where they are

From `telemetry.test.ts`, in `src/store/`: "creates fresh DBs with auto_vacuum=INCREMENTAL", "lists trace summaries without loading spans", "lists trace summaries filtered by service", "lists services with recent child-span activity even when the root started earlier", "returns trace details through the query worker when spans share empty event arrays", "looks up a span directly by spanId", "incremental_vacuum reclaims pages back to the OS after deletes", "retention prunes old correlated orphan logs and preserves recent logs", "does not rewrite legacy auto_vacuum databases on startup", "uses the canonical earliest root when directly looking up a later root span", "lists spans for a trace", "filters traces by attr.* fields", "searches spans by operation, parent operation, and attr filters", "aggregates trace stats by operation", "searches trace summaries with status filter", "searches trace summaries with attribute filters", "searches trace summaries with operation filter", "searches spans by traceId", "searches spans with attrContains substring filter", "searches spans with attrContains case-insensitively", "computes traceStats count via SQL", "computes traceStats error_rate via SQL", "filters logs by spanId", "aggregates log stats by severity", "filters logs by severity", "filters logs by severity case-insensitively", "filters ${severity} without changing returned severity text" with its three cases in one test, "groups severity variants in SQL stats", "groups severity variants in attribute-filtered stats", "indexes case-insensitive severity searches", "groups severity facets without changing persisted text", "searches log body case-insensitively", "searches logs with attrContains substring filter", "combines severity and body filters", "computes facet status without N+1 queries", "computes logStats with SQL aggregation", "searches AI calls and returns compact summaries", "dedupes nested doStream spans from AI summaries", "filters AI calls by model", "filters AI calls by sessionId", "searches AI calls by text content", "matches AI calls via words in the response text", "matches AI calls case-insensitively and with partial words", "ignores FTS special characters without syntax errors", "filters AI calls by operation type", "gets AI call detail with full payloads", "returns null for non-AI span in getAiCall", "aggregates AI call stats by model" and "aggregates AI call stats by status".

Since 4.2, "aggregates trace stats by operation" expects the earliest root of a trace with two, as "uses the canonical earliest root when directly looking up a later root span" does. Motel's lists take the first name of the alphabet.

From `telemetry.test.ts`, in `src/`: "parses attr filters consistently for CLI-style args", "parses attrContains filters for CLI-style args" and "attr filters exclude attrContains tokens".

Botel's commands use the function under test since 1.9.

From `domain.test.ts`, in `src/`: all eight. Botel's function takes the keys of the tags, not the tags.

From `httpListPolicy.test.ts`, in `src/server/`: all four.

From `otlp.test.ts`, in `src/otlp/`: all five.

From `daemon.test.ts`, in `web/test/daemon.test.ts`: "does not report a registry-only daemon as healthy", "refuses to adopt a responsive but unmanaged motel server", "starts once, reuses the same daemon, and stops cleanly", "force-kills an identity-verified daemon that ignores graceful shutdown", "repeated ingest does not recursively create Motel telemetry", "cleans a stale registry pid identity without signaling it" and "uses the shared global state dir regardless of caller cwd".

From `filterParser.test.ts`, `cachedLoader.test.ts` and `traceSortNav.repro.test.ts`, in `src/tui/`: all of them. The cache of Botel says what must be loaded instead of loading it. The tests of `traceSortNav` read the selected trace from its row, not from the details beside it.

From `waterfallNav.test.ts`, `waterfallFilter.test.ts`, `waterfallNav.repro.test.ts` and `traceDetailsWidth.repro.test.ts`, in `src/tui/waterfall_*_tests.blood`: all of them. Names that Motel has several times start with their group. The tests of `resolveCollapseStep` press `h` and `l`. In Botel a span is always selected in the waterfall, so "when nothing is selected" is about the trace list, and "starts from beginning/end when nothing is selected" goes on from the first span.

From `serviceSelection.test.ts`, in `src/tui/`: its 18 cases in one test, "the service in the environment wins over the remembered one, and blank texts count as none".

From `aiChatModel.test.ts`, in `src/tui/chat_model_tests.blood`: all of them but one. "toggleChunkExpansion flips visibility per chunk" folds as the keys `h` and `l` do. The rows of Motel's list are those of folded chunks, because Botel shows texts open.

Adapted from `aiChatModel.test.ts`, in the same file: "scrubs base64 data URLs from user content". It expects `[image/png, 300 B]`, as the web app writes it.

Adapted from `telemetry.test.ts`, in `src/store/`:

- "retention cleans orphan log indexes even when no logs are deleted". It only leaves attributes behind, because an index entry cannot outlive its log.
- "incrementally backfills historical AI FTS content". The upgrade from version 2 fills the index in one go.

- "documents the span lookup route in OpenAPI", "documents the stats routes in OpenAPI", "documents the docs routes in OpenAPI" and "documents the AI routes in OpenAPI", in `src/server/`. One test compares all routes and parameters with the contract.

Adapted from `daemon.test.ts`, in `web/test/health.test.ts`, `logs.test.ts` and `maintenance.test.ts`. They came before the daemon, with 1.2b, 1.3 and 1.4, and start the server directly:

- "accepts OTLP protobuf log payloads". It also checks that the answer is protobuf.
- "health responds while ingest readiness waits for a write lock". A request to store a span is what waits, because opening an existing database needs no lock. `daemon.test.ts` has a second one, in which `botel start` waits.
- "an expensive retained-database query cannot block health". The query is a trace of 100,000 spans, because statistics come in 1.5.
- "large retained schema maintenance cannot block health". The start upgrades a version 2 database, because Botel builds indexes only then.
- "configured size retention evicts oldest logs first".

Adapted from `daemon.test.ts`, in `web/test/daemon.test.ts`:

- "does not write response logs for ingest endpoints". Botel logs no requests at all, so the log holds only its first line.

Dropped from `daemon.test.ts`: "validates legacy registry entries before adopting a shared daemon". There are no older versions of Botel whose entries lack the database path.

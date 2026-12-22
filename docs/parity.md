# Test parity with Motel

Motel 0.2.8 (`31186212`) has 192 test declarations in 14 files. Each one ends up ported, adapted, or dropped with a reason. Ported tests keep Motel's names.

| Motel file | Declarations | Ported | Adapted | Dropped | Open |
|---|---|---|---|---|---|
| `src/telemetry.test.ts` | 58 | 0 | 0 | 0 | 58 |
| `src/ui/waterfallNav.test.ts` | 41 | 0 | 0 | 0 | 41 |
| `src/ui/aiChatModel.test.ts` | 28 | 0 | 0 | 0 | 28 |
| `src/daemon.test.ts` | 14 | 0 | 0 | 0 | 14 |
| `src/ui/waterfallFilter.test.ts` | 11 | 0 | 0 | 0 | 11 |
| `src/ui/filterParser.test.ts` | 9 | 0 | 0 | 0 | 9 |
| `src/domain.test.ts` | 8 | 0 | 0 | 0 | 8 |
| `src/ui/traceSortNav.repro.test.ts` | 7 | 0 | 0 | 0 | 7 |
| `src/otlp.test.ts` | 5 | 0 | 0 | 0 | 5 |
| `src/httpListPolicy.test.ts` | 4 | 0 | 0 | 0 | 4 |
| `src/ui/waterfallNav.repro.test.ts` | 3 | 0 | 0 | 0 | 3 |
| `src/ui/cachedLoader.test.ts` | 2 | 0 | 0 | 0 | 2 |
| `src/ui/serviceSelection.test.ts` | 1 | 0 | 0 | 0 | 1 |
| `src/ui/traceDetailsWidth.repro.test.ts` | 1 | 0 | 0 | 0 | 1 |
| **Total** | **192** | **0** | **0** | **0** | **192** |

The database half of "health responds while ingest readiness waits for a write lock" is in `sqlite/pool_tests.blood`. It stays open until 1.2b adds the HTTP half.

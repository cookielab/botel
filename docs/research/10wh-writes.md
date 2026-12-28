# 10WH (10x Win Hunt) · OTLP write baseline

With half a CPU and 128 MB per collector, Botel confirmed **6,533 mixed records/s** over 60 seconds, 32.7% of the 20,000/s target. Only the integer gauge workload kept up. The mixed sender still had 800,000 records waiting and 8,000 in flight at 60 seconds. Clearing that backlog took another 122.73 seconds.

## Throughput and latency

Rates count records/s over 60 seconds. Dispatch counts records in POSTs started by cutoff. Confirmation counts inserts reported in successful replies. Backlog includes all unconfirmed records. Drain runs from cutoff to the last reply.

| Workload | Scheduled/s | Dispatched/s | Confirmed/s | Backlog | Drain |
| --- | ---: | ---: | ---: | ---: | ---: |
| Logs | 20,000 | 6,033 | 5,900 | 846,000 | 149.13 s |
| Spans | 20,000 | 4,983 | 4,850 | 909,000 | 189.72 s |
| Gauge points | 20,000 | 20,000 | 20,000 | 0 | 0 s |
| Mixed | 20,000 | 6,667 | 6,533 | 808,000 | 122.73 s |
| Mixed, lower rate | 6,000 | 6,000 | 5,925 | 4,500 | 0.80 s |

The target-rate mix dispatched 160,000 logs, 160,000 spans and 80,000 points by cutoff. Botel confirmed 157,000, 156,500 and 78,500 respectively. It averaged 6,017 records/s in the last 30 seconds and 6,567/s over the full run including drain. At 6,000/s all 4,500 outstanding records were in flight.

Both p99s cover only successful batches completed by cutoff. POST p99 measures dispatch to reply. The second p99 measures scheduled time to reply, including the wait for a free worker.

| Workload | POST p99 | p99 with sender wait | Mean CPU cores | Peak RSS (MB) | Peak cgroup (MB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Logs | 2.45 s | 41.71 s | 0.496 | 38.5 | 128 |
| Spans | 2.16 s | 44.95 s | 0.496 | 38.6 | 128 |
| Gauge points | 151 ms | 156 ms | 0.388 | 35.8 | 86.0 |
| Mixed | 1.88 s | 40.03 s | 0.498 | 39.2 | 128 |
| Mixed, lower rate | 996 ms | 996 ms | 0.468 | 39.2 | 128.07 |

Resource figures end at cutoff. CPU includes up to 150 ms of setup. RSS is the highest process `VmHWM` sampled once a second. Cgroup `memory.peak` includes file cache and exceeded the configured limit in the lower-rate run. All MB figures use decimal units.

## Workload

- Build `88143f0` with Blood 0.0.25 and `mise run build`. The only difference from `main` at `3fec28d` was in `AGENTS.md`. Run the four 20,000/s collectors concurrently on separate pinned CPUs with fresh disk-backed databases. Give each cgroup 10 ms of CPU every 20 ms, 128,000,000 bytes of memory and no swap. Pin generators separately and exclude verification from the budget.
- Disable self-observation, set the database limit to 8,192 MB and run maintenance every 3,600 seconds to avoid eviction. After the health check, schedule 500-record OTLP/HTTP JSON POSTs every 25 ms over loopback (12 POSTs/s for the separate 6,000/s run). Use 16 workers per collector, one fresh connection per POST, no retries. Let queued work finish.
- Repeat logs, spans, gauge points, logs, spans for the 40/40/20 mix. Use one service and host, a fixed route and 50 rotating tenants. Advance timestamps by 1 ms every 50 records per signal. Give logs unique order numbers and mark every tenth as an error. Use ten 1 ms spans per trace with one root and nine children. Send a single integer gauge over 50 series with consecutive values.

## Integrity, retention and disconnects

All 9,600 POSTs across the four target-rate runs succeeded. After drain and again after graceful restart, SQLite `quick_check` and trace summary totals passed. Each database contained every expected log order number, span ID and gauge value exactly once. No drops or duplicates appeared in 4.8 million records. HTTP reads returned data for each populated signal. The separate 360,000-record run passed the same checks.

A further 30-second mixed run used a distinct tenant per log or span, 5,000 gauge series and one-hour retention checked every five seconds. Botel confirmed all 120,000 scheduled records by cutoff (4,000/s, POST p99 149 ms) alongside 60 reads (p99 11 ms). It used 0.271 cores, 49.5 MB peak RSS and 110.4 MB peak cgroup memory. All 6,000 expired seed records disappeared.

The sender reset two extra log connections 15 ms after sending the full body or half of it. The full upload committed all 500 logs despite the reset. The half upload stored none. The dataset matched again after graceful restart. Crash recovery remains untested.

These are single runs on a shared host. Storage, signal mix and attribute cardinality can change throughput.

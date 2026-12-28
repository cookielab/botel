# 10WH (10x Win Hunt) · Sustained OTLP writes

The [16 write and storage changes](10wh-bsqlite.md) through `08ae79c` improved verified mixed throughput by **12.3% and 13.8%** in two side-by-side runs with swapped CPU assignments. These rates include the time to finish queued writes. They are the best estimate of the gain on this host.

In the 60-second run, Botel confirmed **9,325 mixed records/s**, or 46.6% of the 20,000/s target. The earlier baseline confirmed 6,533/s. That 42.7% difference includes variation on the shared host. The baseline ran faster in both side-by-side tests. Only the recurring gauge workload kept up with the full offer.

At half a core, 20,000/s allows 25 µs of CPU per record. Mixed ingestion used 55.1 µs through drain. At 60 seconds the sender still had 632,500 records queued and 8,000 in flight. Confirmations count the inserts Botel reports after a successful transaction. The on-disk checks cover every scheduled record after drain and restart.

## Combined results

Each run offered 20,000 records/s for 60 s in 500-record OTLP/HTTP JSON requests with 16 clients. Each collector ran on half a CPU with a cgroup memory limit of 128,000,000 bytes, no swap and its own fresh disk database. The mixed schedule uses 40% logs, 40% spans and 20% integer gauge points. Each span batch contains 50 ten-span traces. Every gauge batch uses 50 series. The load generator queues excess work. The driver used fresh connections without retries. The [baseline workload](#workload) supplies the remaining settings.

The four collectors ran simultaneously on separate cores. Each build had one run per workload on a shared host. Timing differences include host load. Sent counts records in dispatched POSTs. Confirmed counts inserts in successful replies by cutoff. The 60 s p99 values cover replies received by cutoff. POST latency starts at dispatch and scheduled latency includes the client queue. CPU and memory are measured through cutoff. RSS is sampled process high-water memory. Cgroup peaks include file cache and can briefly exceed the configured cap.

| Signal | Build | Sent/s | Confirmed/s | Backlog | CPU cores | RSS MB | Cgroup MB | POST p99 s | Scheduled p99 s |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Logs | 88143f0 | 6,033 | 5,900 | 846,000 | 0.496 | 38.5 | 128.00 | 2.451 | 41.713 |
| Logs | 08ae79c | 8,125 | 7,992 | 720,500 | 0.498 | 39.7 | 128.00 | 1.434 | 35.565 |
| Spans | 88143f0 | 4,983 | 4,850 | 909,000 | 0.496 | 38.6 | 128.00 | 2.156 | 44.954 |
| Spans | 08ae79c | 7,458 | 7,325 | 760,500 | 0.498 | 40.2 | 128.00 | 1.196 | 37.696 |
| Gauges | 88143f0 | 20,000 | 20,000 | 0 | 0.388 | 35.8 | 86.01 | 0.151 | 0.156 |
| Gauges | 08ae79c | 20,000 | 20,000 | 0 | 0.215 | 37.6 | 87.61 | 0.032 | 0.033 |
| Mixed | 88143f0 | 6,667 | 6,533 | 808,000 | 0.498 | 39.2 | 128.00 | 1.883 | 40.030 |
| Mixed | 08ae79c | 9,458 | 9,325 | 640,500 | 0.498 | 40.8 | 128.00 | 1.275 | 31.565 |

### Through drain

| Signal | Build | Extra drain s | Verified/s | CPU µs/row | POST p99 s | Verified after restart |
|---|---|---:|---:|---:|---:|---:|
| Logs | 88143f0 | 149.13 | 5,738 | 86.47 | 3.717 | 1,200,000 |
| Logs | 08ae79c | 98.55 | 7,568 | 65.81 | 2.773 | 1,200,000 |
| Spans | 88143f0 | 189.72 | 4,805 | 103.25 | 2.216 | 1,200,000 |
| Spans | 08ae79c | 109.55 | 7,078 | 70.41 | 1.375 | 1,200,000 |
| Gauges | 88143f0 | 0.00 | 20,000 | 19.38 | 0.151 | 1,200,000 |
| Gauges | 08ae79c | 0.00 | 20,000 | 10.74 | 0.032 | 1,200,000 |
| Mixed | 88143f0 | 122.73 | 6,567 | 75.75 | 1.883 | 1,200,000 |
| Mixed | 08ae79c | 72.72 | 9,042 | 55.05 | 1.320 | 1,200,000 |

All 9,600 POSTs per build succeeded. Neither build dropped or duplicated any of the 4.8 million records. Every expected span ID, log order number and gauge value was verified exactly once after drain and again after orderly restart. SQLite quick_check, summary counts and HTTP readback passed. CPU through drain includes the final sampling interval.

## Paired mixed runs

To check the effect of host load, I ran 88143f0 and 08ae79c simultaneously on separate cores with the same per-collector limits, then swapped server and generator cores. Each collector used a fresh database and 40 seconds of scheduled mixed traffic at 20,000/s. All 3.2 million scheduled records persisted exactly once and survived restart. These measurements are separate from the 60-second comparison.

| Pair | Build | Confirmed/s | Backlog | Verified/s including drain | CPU µs/record | POST p99 at cutoff |
|---:|---|---:|---:|---:|---:|---:|
| 1 | 88143f0 | 8,325 | 467,000 | 8,085 | 61.62 | 1.613 s |
| 1 | 08ae79c | 9,475 | 421,000 | 9,198 | 54.16 | 1.280 s |
| 2 | 88143f0 | 8,450 | 462,000 | 8,139 | 61.17 | 1.582 s |
| 2 | 08ae79c | 9,425 | 423,000 | 9,139 | 54.48 | 1.281 s |

## Retention, reads and disconnects

With a distinct tenant per log or span and 5,000 gauge series, a separate 30-second test offered 4,000 mixed records/s and confirmed 4,000/s by cutoff with no backlog. POST p99 was 88.3 ms. The 60 reads during ingestion had a p99 of 7.8 ms. The server used 0.200 cores and reached 49.5 MB RSS and 128.00 MB cgroup memory. All 6,000 expired records were removed. The reset after full upload left 500 extra logs. The reset halfway through the upload left none. All 120,000 scheduled records survived restart.

## Process termination

I sent SIGKILL to a collector receiving the 20,000/s mixed schedule at 9.11, 9.53 and 9.89 seconds in three separate trials. Botel reopened each database before inspection. All 293,000 acknowledged records survived exactly once. Of the records in requests without a reply, 500 committed and 23,500 were absent. Each batch was either complete or absent. All three read APIs worked after recovery and each collector accepted 1,500 new records. SQLite integrity, foreign keys, trace totals and individual IDs passed. A lost reply alone cannot tell the sender whether a batch committed. Power loss remains untested.

## Limits under eviction and concurrent reads

- The fresh databases avoided size eviction. Near the default 1 GiB cap, [#177](https://github.com/cookielab/botel/pull/177) increased confirmations from 109,000 to 256,000 in 60 seconds at 7,000 offered/s. The indexed sums took longer on a 75% browser workload.
- While 12,000 metric series expired, [#169](https://github.com/cookielab/botel/pull/169) cut write p99 from 23.37 s to 429 ms. Concurrent read p99 rose from 114 ms to 2.48 s. A separate fixed-chart comparison on `30922d8` saw read p99 above one second both with and without expiry.
- Broad log searches during ingestion killed both baseline collectors in [#175](https://github.com/cookielab/botel/pull/175). Five patched runs completed 4.34 million logs and 178 searches with no failed requests. The bounded prefix lookup covers windows of up to 16,384 positive row IDs. Wider ranges and fallback queries still risk high memory use.

## Original baseline

With half a CPU and 128 MB per collector, Botel confirmed **6,533 mixed records/s** over 60 seconds, 32.7% of the 20,000/s target. Only the integer gauge workload kept up. The mixed sender still had 800,000 records waiting and 8,000 in flight at 60 seconds. Clearing that backlog took another 122.73 seconds.

### Throughput and latency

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

### Workload

- Build `88143f0` with Blood 0.0.25 and `mise run build`. The only difference from `main` at `3fec28d` was in `AGENTS.md`. Run the four 20,000/s collectors concurrently on separate pinned CPUs with fresh disk-backed databases. Give each cgroup 10 ms of CPU every 20 ms, 128,000,000 bytes of memory and no swap. Pin generators separately and exclude verification from the budget.
- Disable self-observation, set the database limit to 8,192 MB and run maintenance every 3,600 seconds to avoid eviction. After the health check, schedule 500-record OTLP/HTTP JSON POSTs every 25 ms over loopback (12 POSTs/s for the separate 6,000/s run). Use 16 workers per collector, one fresh connection per POST, no retries. Let queued work finish.
- Repeat logs, spans, gauge points, logs, spans for the 40/40/20 mix. Use one service and host, a fixed route and 50 rotating tenants. Advance timestamps by 1 ms every 50 records per signal. Give logs unique order numbers and mark every tenth as an error. Use ten 1 ms spans per trace with one root and nine children. Send a single integer gauge over 50 series with consecutive values.

### Integrity, retention and disconnects

All 9,600 POSTs across the four target-rate runs succeeded. After drain and again after graceful restart, SQLite `quick_check` and trace summary totals passed. Each database contained every expected log order number, span ID and gauge value exactly once. No drops or duplicates appeared in 4.8 million records. HTTP reads returned data for each populated signal. The separate 360,000-record run passed the same checks.

A further 30-second mixed run used a distinct tenant per log or span, 5,000 gauge series and one-hour retention checked every five seconds. Botel confirmed all 120,000 scheduled records by cutoff (4,000/s, POST p99 149 ms) alongside 60 reads (p99 11 ms). It used 0.271 cores, 49.5 MB peak RSS and 110.4 MB peak cgroup memory. All 6,000 expired seed records disappeared.

The sender reset two extra log connections 15 ms after sending the full body or half of it. The full upload committed all 500 logs despite the reset. The half upload stored none. The dataset matched again after graceful restart. The baseline tested orderly restarts only.

These are single runs on a shared host. Storage, signal mix and attribute cardinality can change throughput.

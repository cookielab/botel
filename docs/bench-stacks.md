# Local OpenTelemetry servers

## Run it again

On Linux, use the [Botel build tools](../README.md#build-from-source),
local Docker Compose and readable [cgroup v2 counters](https://docs.kernel.org/admin-guide/cgroup-v2.html).

```sh
mise run bench:stacks
```

This builds Botel, installs [Motel's locked packages](../bench/motel/package-lock.json)
and runs eight rounds of all five workloads. [Compose](../bench/compose.yaml)
pins the images by multi-platform digest and downloads them on first use.
One round of all five workloads took about four minutes on the machine below.

Each invocation prints a new directory under `build/bench-stacks/`. It contains
`trials.csv` with one row per verified trial, including all 16 write timings
for single-signal trials. Mixed and concurrent trials leave the timing columns
empty. `requests.csv` has the latency of every request of the concurrent trials.
Only a complete run produces `summary.md`, with the same tables as the console,
tool versions, CPU settings, image digests and the Git revision when available.
Previous runs stay in place. A failed or interrupted run can leave a partial CSV.

- Append `traces`, `logs`, `metrics`, `mixed` or `concurrent` to run a single
  workload.
- Set `BENCH_ROUNDS` to a positive integer to change the number of rounds.
  `BENCH_ROUNDS=1 mise run bench:stacks metrics` is a quick check. With
  only 16 timed writes per server, p95 and p99 both equal the slowest write.
- For comparisons, use the same idle host, CPU set, workloads and round
  count. Set `BENCH_CPUSET`, for example to `4-7`, to pin both the Node client
  and containers to those cores. This option needs `taskset`.
  Compare the saved summaries, then check the CSV for individual slow
  trials. Scheduling and background activity still affect timings.

[The runner](../bench/stacks.mts) starts each trial with fresh storage,
rotates the order each round and removes containers and volumes afterwards.
All ports bind to loopback. Images stay cached. Each server runs only the
signals it supports.

## Results

The trials ran on a [64-core x86 virtual machine](#versions-and-apis).
Rates, reads and resource figures are medians across eight trials. Write
percentiles pool individual requests across those trials. Every signal uses
OTLP protobuf, so each server receives the same format. Earlier versions of
this page used an ARM board, so their numbers are not comparable.

The machine also runs other work. We repeated one-round runs, always in the
order of the tables, and used the first eight trials of each server taken
while the host had spare CPU: at least 50% idle on average, with at most 10%
of the one-second samples below 10% idle. One trial missed that limit. The
median trial had 96% idle CPU.

**Grafana LGTM's logs never became readable in three more trials**, 2 of 11
with logs and 1 of 9 mixed. It acknowledged every write, but searches found nothing for a
minute. In the two failures we inspected, Loki had answered its collector
with HTTP 503 and had stored nothing after 50 seconds. We did not find out why. The tables leave
these trials out.

### Mixed stack CPU and RAM

Run `mise run bench:stacks mixed` to compare Botel, Grafana LGTM and the
three Victoria services together. The client sends 20 cycles of one batch
each of spans, logs and metrics, in that order. Each trial writes 30,720
records, then runs the trace lookup, span search, log search and metric
query described below. Each stack stays up for the entire trial.

| Stack | CPU (ms) | CPU (%) | Ready (MiB) | Sampled peak (MiB) |
|---|---:|---:|---:|---:|
| Botel | 946.0 | 84.8 | 6.4 | 75.0 |
| Grafana LGTM | 5,522.2 | 51.9 | 514.2 | 896.8 |
| Victoria stack | 1,333.0 | 6.7 | 53.3 | 198.3 |

The Victoria row sums CPU time across three containers over one shared
interval. Botel used 62% less sampled peak memory and 29% less CPU time than
the Victoria stack. The low average CPU percentage of the Victoria stack
reflects time spent waiting for the trace index during polling.

The runner samples total memory across each stack every 10 ms
from readiness through timed reads, including the endpoints. This captures
the highest observed simultaneous usage and can miss shorter spikes.
The single-signal tables below use the kernel's peak since container start.

### Writes and reads at the same time

Run `mise run bench:stacks concurrent` for this workload, [described below](#workload-and-checks).
Spans, logs and metrics are written while four queries repeat. Percentiles
pool 128 writes per signal and 256 reads per query from eight trials.

| Operation | Stack | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---|---:|---:|---:|
| Write spans | Botel | 29.92 | 86.53 | 96.62 |
| Write spans | Grafana LGTM | 2.96 | 10.03 | 19.45 |
| Write spans | Victoria stack | 6.93 | 14.33 | 18.27 |
| Write logs | Botel | 43.18 | 102.72 | 120.79 |
| Write logs | Grafana LGTM | 2.78 | 13.48 | 21.76 |
| Write logs | Victoria stack | 5.42 | 12.95 | 14.41 |
| Write metrics | Botel | 45.11 | 108.78 | 125.05 |
| Write metrics | Grafana LGTM | 2.35 | 16.31 | 29.81 |
| Write metrics | Victoria stack | 4.11 | 10.94 | 14.66 |
| Trace lookup | Botel | 2.66 | 9.29 | 15.64 |
| Trace lookup | Grafana LGTM | 12.97 | 34.73 | 69.75 |
| Trace lookup | Victoria stack | 5.64 | 13.54 | 18.15 |
| Span search | Botel | 6.56 | 18.23 | 21.74 |
| Span search | Grafana LGTM | 11.33 | 32.80 | 69.32 |
| Span search | Victoria stack | 4.54 | 12.03 | 16.51 |
| Log search | Botel | 8.20 | 21.10 | 27.76 |
| Log search | Grafana LGTM | 17.59 | 39.84 | 70.19 |
| Log search | Victoria stack | 6.09 | 14.79 | 18.87 |
| Metric query | Botel | 10.71 | 26.21 | 33.41 |
| Metric query | Grafana LGTM | 3.00 | 17.66 | 34.21 |
| Metric query | Victoria stack | 2.92 | 8.36 | 13.38 |

Botel's writes took longest because the three batches of a cycle start
together and [wait for its only writer](architecture.md). A batch of metrics
often waits for the spans and logs. Its queries use connections of their own.
Botel had the lowest median for trace lookups. The Victoria stack had
the lowest for the other three queries.

| Stack | CPU (ms) | CPU (%) | Ready (MiB) | Sampled peak (MiB) |
|---|---:|---:|---:|---:|
| Botel | 1,884.5 | 87.3 | 5.8 | 77.9 |
| Grafana LGTM | 10,311.0 | 62.9 | 515.4 | 1,031.6 |
| Victoria stack | 2,275.3 | 11.6 | 50.3 | 243.8 |

CPU and memory are measured like in the mixed workload. CPU time includes the
warm-up and the exact reads after the last write.

These trials ran after the others, on a busier host, so compare the stacks
with each other and not with the other tables. We applied the same limit for
spare CPU, but to whole rounds of the three stacks. It rejected 19 of 27
rounds. The host was 51% to 68% idle on average in the eight we kept. In two
of them Botel's median writes still took 1.6 to 1.9 times as long as is typical
of the other six. No trial failed.

### Write latency

Each request sends **512 records**. Lower times and higher rates are better.
The client starts timing just before sending each request and stops after
reading the entire HTTP response. This includes loopback and Docker networking.
An acknowledgement can arrive while a collector still has data buffered.

| Signal | Server | Records/s | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---|---:|---:|---:|---:|
| Spans | Botel | 21,635 | 20.95 | 60.26 | 62.15 |
| Spans | Motel | 1,630 | 329.72 | 478.97 | 500.91 |
| Spans | Grafana LGTM | 388,259 | 1.14 | 3.51 | 4.62 |
| Spans | Jaeger | 330,321 | 1.23 | 4.84 | 7.32 |
| Spans | OpenObserve | 50,568 | 9.68 | 12.24 | 19.60 |
| Spans | VictoriaTraces | 153,170 | 3.19 | 5.39 | 6.15 |
| Logs | Botel | 32,355 | 15.60 | 18.12 | 18.80 |
| Logs | Motel | 19,541 | 23.44 | 58.86 | 63.28 |
| Logs | Grafana LGTM | 308,737 | 1.29 | 5.10 | 7.94 |
| Logs | OpenObserve | 108,986 | 4.73 | 5.91 | 11.43 |
| Logs | VictoriaLogs | 218,709 | 2.08 | 3.97 | 4.42 |
| Metrics | Botel | 125,507 | 4.08 | 4.52 | 4.72 |
| Metrics | VictoriaMetrics | 275,348 | 1.77 | 4.17 | 5.53 |
| Metrics | Grafana LGTM | 493,135 | 0.91 | 2.92 | 3.86 |
| Metrics | OpenObserve | 190,241 | 2.99 | 4.35 | 4.67 |

### Read latency

**First read** measures the time from the last acknowledgement to a correct
response, including retries, cold query initialization and validation. It
bounds when the data became readable. The client retries after 25 ms for
the first half second and every 250 ms thereafter. **Warm reads** are medians
of 11 requests following three warm-ups. Span search starts after trace
lookup and has its own warm-up.

| Signal | Server | First read (ms) | Warm read (ms) | Span search (ms) |
|---|---|---:|---:|---:|
| Spans | Botel | 3.49 | 0.97 | 2.73 |
| Spans | Motel | 192.95 | 2.15 | 4.75 |
| Spans | Grafana LGTM | 231.49 | 4.30 | 14.35 |
| Spans | Jaeger | 216.60 | 1.16 | 7.83 |
| Spans | OpenObserve | 36.43 | 9.95 | 9.85 |
| Spans | VictoriaTraces | 19,727.32 | 3.26 | 1.78 |
| Logs | Botel | 8.12 | 4.66 | — |
| Logs | Motel | 196.75 | 4.18 | — |
| Logs | Grafana LGTM | 307.87 | 12.77 | — |
| Logs | OpenObserve | 31.41 | 9.56 | — |
| Logs | VictoriaLogs | 1,529.39 | 4.09 | — |
| Metrics | Botel | 11.89 | 8.43 | — |
| Metrics | VictoriaMetrics | 9,977.60 | 1.01 | — |
| Metrics | Grafana LGTM | 223.99 | 1.21 | — |
| Metrics | OpenObserve | 32.02 | 8.67 | — |

VictoriaTraces uses a [20-second trace index flush interval](https://docs.victoriametrics.com/victoriatraces/#list-of-command-line-flags)
by default. The first read polls by trace ID. Its delay includes waiting
for the trace to appear in the index.

VictoriaMetrics also took longer to return a complete series when the
client started polling immediately. In a separate check, that series returned
no samples at eight seconds and all 80 at ten seconds. Other series queried
for the first time at four, six and eight seconds already returned all 80.
The delay applies to this polling pattern. It does not establish how long
VictoriaMetrics took to store the data.

### Single-signal CPU and RAM

[Linux counters](../bench/resources.mts) cover the entire container, including
the collector and all storage and UI processes in LGTM. They exclude Docker
itself and the Node client.

- **CPU time** is the change in `cpu.stat`'s `usage_usec` in milliseconds
  from immediately before the first warm-up write through the final timed
  read. It includes all 20 batches, reads, polling and background work.
  Server startup and the exhaustive verification pass are outside that window.
- **CPU %** divides CPU time by elapsed time. One fully busy core is 100%.
  A server waiting for its index can have a low percentage despite using
  substantial CPU time over the full trial.
- **Ready** is `memory.current` before writes. **Peak** is `memory.peak` since
  container start, sampled after timed reads and before verification. Both
  include file cache and kernel memory charged to the container. Each trial
  starts with a new cgroup, so a previous signal cannot set its peak.

| Signal | Server | CPU (ms) | CPU (%) | Ready (MiB) | Peak (MiB) |
|---|---|---:|---:|---:|---:|
| Spans | Botel | 458.9 | 84.5 | 7.0 | 54.0 |
| Spans | Motel | 6,317.2 | 111.1 | 97.2 | 233.6 |
| Spans | Grafana LGTM | 4,763.6 | 45.8 | 492.8 | 815.9 |
| Spans | Jaeger | 241.8 | 56.5 | 21.2 | 47.8 |
| Spans | OpenObserve | 1,172.7 | 214.6 | 306.8 | 813.9 |
| Spans | VictoriaTraces | 605.3 | 3.0 | 7.8 | 81.4 |
| Logs | Botel | 354.2 | 88.4 | 6.8 | 38.2 |
| Logs | Motel | 1,285.9 | 159.8 | 96.8 | 248.7 |
| Logs | Grafana LGTM | 915.1 | 169.1 | 488.9 | 578.9 |
| Logs | OpenObserve | 577.0 | 208.3 | 336.9 | 644.8 |
| Logs | VictoriaLogs | 475.1 | 30.2 | 6.6 | 58.8 |
| Metrics | Botel | 190.1 | 81.7 | 7.0 | 19.4 |
| Metrics | VictoriaMetrics | 339.0 | 3.3 | 43.3 | 59.8 |
| Metrics | Grafana LGTM | 135.4 | 49.5 | 515.8 | 540.8 |
| Metrics | OpenObserve | 1,127.2 | 486.9 | 299.0 | 669.8 |

## Workload and checks

Except in the concurrent workload, the host sends one request at a time.
Each signal gets 10,240 records.
For single-signal trials, four batches warm up the server. Throughput
divides 8,192 records by the time spent on the remaining 16 requests. The nearest-rank p50,
p95 and p99 are observations 64, 122 and 127 in the sorted list of 128
timed requests. The p99 is sensitive to individual slow writes.

- **Spans** use the [shared workload](../bench/workload.mts) of 320 traces,
  each with 32 spans. The first read fetches the last trace by ID. The
  separate search finds the 32 spans named `search.target` for `tenant-9`.
  The runner checks the returned span IDs and later verifies all 320 traces.
  Timestamps are relative to each trial to keep spans in Tempo's recent
  search window.
- **Logs** use the same [protobuf encoder](../ui/bench/otlp.mts) as spans.
  The client searches `bench-api` for `target`, checks the newest 100
  matching bodies and verifies the total log count.
- **Metrics** use the same [OTLP protobuf batches](../ui/bench/metrics.mts)
  on every server. VictoriaMetrics requires protobuf. The gauge has 128
  series with 80 distinct samples each, spaced ten seconds apart. Reads
  select the last series by `slot`. The client checks every timestamp and
  value across all 128 series after timing. It ignores gauge values Botel
  carries forward past the last sample. The final sample is about two
  minutes old at the start of each trial.

The **concurrent** workload uses the same data and queries. It writes the four
warm-up batches of each signal and waits until every query finds them. Then
one writer per signal sends a batch every 100 ms and one reader per query
repeats it every 50 ms, all at the same time for 1.6 seconds. The fixed pace
gives every stack the same work. A request that starts late because the
previous one was still running counts the wait as latency. Every read must
return the warm-up data, and a log search 100 matches at least that recent.
The exact checks of the other workloads follow after the last write.

Every write checks the HTTP response and any OTLP rejections. Motel returns
inserted counts as JSON. The read APIs return different response formats
and sizes for comparable data. The measurements describe a
single client with a small dataset. They do not measure sustained throughput
or persistence across restarts.

## Versions and APIs

| Server | Configuration and query paths |
|---|---|
| Botel 0.0.1 | Local Blood build in Ubuntu 26.04, SQLite, HTTP searches, trace detail and metric series grouped into ten-second steps |
| Motel 0.2.8 | Bun 1.5.0, SQLite, same log and trace APIs as Botel |
| [grafana/otel-lgtm:0.44.0](https://github.com/grafana/docker-otel-lgtm/tree/v0.44.0) | [Collector with batching](https://github.com/grafana/docker-otel-lgtm/blob/v0.44.0/docker/otelcol-config.yaml), Loki, Tempo and Prometheus |
| [Jaeger 2.23.0](https://www.jaegertracing.io/) | Default in-memory storage. Its v3 search returns complete matching traces, so the client extracts matching spans after reading the response |
| [OpenObserve 1.3.0](https://openobserve.ai/) | Local mode with basic authentication, SQL for traces and logs, Prometheus API for metrics |
| [VictoriaLogs 1.57.0](https://docs.victoriametrics.com/victorialogs/data-ingestion/opentelemetry/) | Single-node defaults, `/insert/opentelemetry/v1/logs`, LogsQL search and count |
| [VictoriaTraces 0.13.0](https://docs.victoriametrics.com/victoriatraces/data-ingestion/opentelemetry/) | Single-node defaults, `/insert/opentelemetry/v1/traces`, LogsQL queries by trace ID or span name and tenant |
| [VictoriaMetrics 1.159.0](https://docs.victoriametrics.com/victoriametrics/integrations/opentelemetry/) | Single-node defaults, `/opentelemetry/v1/metrics` and Prometheus range vector queries |

On 2026-12-26 the host ran Linux 7.0.0 x86-64 in a KVM virtual machine with
64 cores of an AMD EPYC 7742, 188 GiB of RAM and ext4. It used Docker 29.10.2,
Compose 5.8.1 and Node.js 26.15.1. Botel was built from `3152588` with
Blood 0.0.23, and from `a62b8d2` for the concurrent workload. The client and
containers were not pinned to cores.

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
All eight rounds took about 33 minutes on the machine below, excluding the build.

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

All 168 trials passed in one run on a [64-core x86 virtual machine](#versions-and-apis).
The runner rotated the server order each round. We included all eight rounds
of every workload. The shared host averaged 97% idle CPU during the run.
The lowest of 1,949 one-second samples was 20% idle.

Throughput, single-signal reads and resource figures are medians across
eight trials. Write and concurrent read percentiles pool individual requests
across those trials. Every server receives the same OTLP protobuf batches
for each signal.

### Mixed stack CPU and RAM

Run `mise run bench:stacks mixed` to compare Botel, Grafana LGTM and the
three Victoria services together. The client sends 20 cycles of one batch
each of spans, logs and metrics, in that order. Each trial writes 30,720
records, then runs the trace lookup, span search, log search and metric
query described below. Each stack stays up for the entire trial.

| Stack | CPU (ms) | CPU (%) | Ready (MiB) | Sampled peak (MiB) |
|---|---:|---:|---:|---:|
| Botel | 1,703.4 | 91.1 | 9.7 | 89.5 |
| Grafana LGTM | 5,503.8 | 51.8 | 518.9 | 889.8 |
| Victoria stack | 1,336.1 | 6.7 | 61.1 | 189.8 |

The Victoria row sums CPU time across three containers over one shared
interval. Botel used 52.8% less sampled peak memory and 27.5% more CPU time
than the Victoria stack. The low average CPU percentage of the Victoria stack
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
| Write spans | Botel | 27.07 | 61.08 | 87.73 |
| Write spans | Grafana LGTM | 2.23 | 3.78 | 4.65 |
| Write spans | Victoria stack | 5.07 | 8.21 | 8.68 |
| Write logs | Botel | 48.50 | 84.74 | 91.03 |
| Write logs | Grafana LGTM | 2.16 | 3.62 | 4.56 |
| Write logs | Victoria stack | 3.79 | 6.54 | 7.60 |
| Write metrics | Botel | 49.93 | 87.48 | 90.75 |
| Write metrics | Grafana LGTM | 1.80 | 3.03 | 4.11 |
| Write metrics | Victoria stack | 2.70 | 5.14 | 7.10 |
| Trace lookup | Botel | 1.48 | 2.36 | 4.36 |
| Trace lookup | Grafana LGTM | 9.08 | 15.06 | 16.25 |
| Trace lookup | Victoria stack | 3.73 | 6.89 | 7.74 |
| Span search | Botel | 11.34 | 18.74 | 21.54 |
| Span search | Grafana LGTM | 7.68 | 13.07 | 14.38 |
| Span search | Victoria stack | 3.06 | 5.45 | 6.83 |
| Log search | Botel | 11.97 | 16.52 | 19.08 |
| Log search | Grafana LGTM | 12.68 | 17.73 | 22.23 |
| Log search | Victoria stack | 4.18 | 6.96 | 7.84 |
| Metric query | Botel | 10.30 | 14.91 | 17.67 |
| Metric query | Grafana LGTM | 2.08 | 4.91 | 5.50 |
| Metric query | Victoria stack | 1.72 | 3.77 | 5.04 |

Botel had the highest write latency for all three signals. The batches
start together and [share one writer](architecture.md). All 384 timed
writes finished within the 100 ms interval between batches. The slowest
took 91.96 ms. Queries use separate connections. Botel had the lowest
median latency for trace lookups and the Victoria stack for the other
three queries.

| Stack | CPU (ms) | CPU (%) | Ready (MiB) | Sampled peak (MiB) |
|---|---:|---:|---:|---:|
| Botel | 2,732.7 | 110.1 | 9.2 | 109.6 |
| Grafana LGTM | 9,235.5 | 58.8 | 518.1 | 1,047.0 |
| Victoria stack | 1,981.2 | 10.1 | 56.5 | 246.1 |

CPU and memory are measured like in the mixed workload. CPU time includes the
warm-up and the exact reads after the last write.

### Write latency

Each request sends **512 records**. Lower times and higher rates are better.
The client starts timing just before sending each request and stops after
reading the entire HTTP response. This includes loopback and Docker networking.
An acknowledgement can arrive while a collector still has data buffered.

| Signal | Server | Records/s | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---|---:|---:|---:|---:|
| Spans | Botel | 18,503 | 25.07 | 60.91 | 64.97 |
| Spans | Motel | 1,670 | 322.10 | 470.28 | 486.41 |
| Spans | Grafana LGTM | 438,135 | 1.13 | 1.45 | 1.76 |
| Spans | Jaeger | 337,933 | 1.27 | 3.54 | 5.49 |
| Spans | OpenObserve | 52,423 | 9.56 | 11.63 | 18.61 |
| Spans | VictoriaTraces | 149,224 | 3.28 | 5.33 | 6.82 |
| Logs | Botel | 21,474 | 23.16 | 31.93 | 32.69 |
| Logs | Motel | 20,791 | 21.79 | 52.34 | 59.01 |
| Logs | Grafana LGTM | 454,832 | 1.10 | 1.34 | 1.39 |
| Logs | OpenObserve | 125,679 | 4.27 | 5.22 | 5.72 |
| Logs | VictoriaLogs | 214,080 | 2.15 | 3.97 | 4.96 |
| Metrics | Botel | 134,267 | 3.71 | 5.28 | 5.61 |
| Metrics | VictoriaMetrics | 290,497 | 1.59 | 3.36 | 3.67 |
| Metrics | Grafana LGTM | 543,864 | 0.86 | 1.23 | 3.67 |
| Metrics | OpenObserve | 187,677 | 2.82 | 3.78 | 4.11 |

### Read latency

**First read** measures the time from the last acknowledgement to a correct
response, including retries, cold query initialization and validation. It
bounds when the data became readable. The client retries after 25 ms for
the first half second and every 250 ms thereafter. **Warm reads** are medians
of 11 requests following three warm-ups. Span search starts after trace
lookup and has its own warm-up.

| Signal | Server | First read (ms) | Warm read (ms) | Span search (ms) |
|---|---|---:|---:|---:|
| Spans | Botel | 2.94 | 1.14 | 15.26 |
| Spans | Motel | 190.50 | 2.27 | 4.75 |
| Spans | Grafana LGTM | 227.44 | 3.98 | 14.04 |
| Spans | Jaeger | 216.37 | 1.19 | 8.07 |
| Spans | OpenObserve | 36.19 | 9.90 | 9.57 |
| Spans | VictoriaTraces | 19,949.50 | 3.70 | 1.69 |
| Logs | Botel | 17.27 | 13.99 | — |
| Logs | Motel | 194.55 | 3.88 | — |
| Logs | Grafana LGTM | 287.54 | 12.88 | — |
| Logs | OpenObserve | 26.74 | 9.10 | — |
| Logs | VictoriaLogs | 2,031.29 | 4.15 | — |
| Metrics | Botel | 17.57 | 14.68 | — |
| Metrics | VictoriaMetrics | 9,954.11 | 0.84 | — |
| Metrics | Grafana LGTM | 221.03 | 1.21 | — |
| Metrics | OpenObserve | 29.44 | 8.68 | — |

VictoriaTraces uses a [20-second trace index flush interval](https://docs.victoriametrics.com/victoriatraces/#list-of-command-line-flags)
by default. The first read polls by trace ID. Its delay includes waiting
for the trace to appear in the index.

VictoriaMetrics also took longer to return a complete series when the
client started polling immediately. In an earlier check, that series returned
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
| Spans | Botel | 753.2 | 91.2 | 9.5 | 69.3 |
| Spans | Motel | 6,208.9 | 111.7 | 97.9 | 231.0 |
| Spans | Grafana LGTM | 4,622.0 | 44.5 | 533.0 | 800.4 |
| Spans | Jaeger | 233.9 | 55.4 | 21.0 | 48.6 |
| Spans | OpenObserve | 1,207.6 | 222.6 | 313.1 | 819.9 |
| Spans | VictoriaTraces | 617.0 | 3.1 | 7.7 | 74.0 |
| Logs | Botel | 649.6 | 94.0 | 9.6 | 42.3 |
| Logs | Motel | 1,260.1 | 163.3 | 97.7 | 257.1 |
| Logs | Grafana LGTM | 843.0 | 167.4 | 500.7 | 601.2 |
| Logs | OpenObserve | 629.9 | 242.2 | 306.2 | 645.2 |
| Logs | VictoriaLogs | 464.1 | 22.1 | 7.1 | 61.5 |
| Metrics | Botel | 282.4 | 90.5 | 9.5 | 20.9 |
| Metrics | VictoriaMetrics | 339.8 | 3.4 | 44.4 | 62.3 |
| Metrics | Grafana LGTM | 145.6 | 54.7 | 513.0 | 541.1 |
| Metrics | OpenObserve | 1,025.1 | 460.1 | 317.9 | 675.8 |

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
| Botel 0.0.4 | Local Blood build in Ubuntu 26.04, [bsqlite](architecture.md#1-sqlite-engine), HTTP searches, trace detail and metric series grouped into ten-second steps |
| Motel 0.2.8 | Bun 1.5.0, SQLite, same log and trace APIs as Botel |
| [grafana/otel-lgtm:0.44.0](https://github.com/grafana/docker-otel-lgtm/tree/v0.44.0) | [Collector with batching](https://github.com/grafana/docker-otel-lgtm/blob/v0.44.0/docker/otelcol-config.yaml), Loki, Tempo and Prometheus |
| [Jaeger 2.23.0](https://www.jaegertracing.io/) | Default in-memory storage. Its v3 search returns complete matching traces, so the client extracts matching spans after reading the response |
| [OpenObserve 1.3.0](https://openobserve.ai/) | Local mode with basic authentication, SQL for traces and logs, Prometheus API for metrics |
| [VictoriaLogs 1.57.0](https://docs.victoriametrics.com/victorialogs/data-ingestion/opentelemetry/) | Single-node defaults, `/insert/opentelemetry/v1/logs`, LogsQL search and count |
| [VictoriaTraces 0.13.0](https://docs.victoriametrics.com/victoriatraces/data-ingestion/opentelemetry/) | Single-node defaults, `/insert/opentelemetry/v1/traces`, LogsQL queries by trace ID or span name and tenant |
| [VictoriaMetrics 1.159.0](https://docs.victoriametrics.com/victoriametrics/integrations/opentelemetry/) | Single-node defaults, `/opentelemetry/v1/metrics` and Prometheus range vector queries |

On 2027-01-02 the host ran Linux 7.0.0 x86-64 in a KVM virtual machine with
64 cores of an AMD EPYC 7742, 188 GiB of RAM and ext4. It used Docker 29.10.2,
Compose 5.8.1 and Node.js 26.15.1. We built Botel from `97f4817` with
Blood 0.0.29 for all five workloads. The client and containers were free to
run on all 64 cores.

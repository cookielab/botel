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
All eight rounds took about 34 minutes on the machine below, excluding the build.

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
of every workload. The shared host averaged 91% idle CPU during the run.
Only 4 of 2,033 one-second samples fell below 10% idle.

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
| Botel | 1,105.8 | 86.6 | 6.9 | 74.2 |
| Grafana LGTM | 5,558.5 | 51.3 | 518.6 | 906.3 |
| Victoria stack | 1,496.5 | 7.6 | 54.7 | 197.2 |

The Victoria row sums CPU time across three containers over one shared
interval. Botel used 62% less sampled peak memory and 26% less CPU time than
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
| Write spans | Botel | 25.56 | 90.48 | 169.48 |
| Write spans | Grafana LGTM | 2.64 | 5.05 | 7.82 |
| Write spans | Victoria stack | 6.07 | 10.01 | 12.44 |
| Write logs | Botel | 38.32 | 106.07 | 199.61 |
| Write logs | Grafana LGTM | 2.42 | 5.07 | 7.68 |
| Write logs | Victoria stack | 4.35 | 9.18 | 10.51 |
| Write metrics | Botel | 41.18 | 108.84 | 204.19 |
| Write metrics | Grafana LGTM | 2.09 | 4.56 | 7.25 |
| Write metrics | Victoria stack | 3.30 | 6.83 | 8.19 |
| Trace lookup | Botel | 2.18 | 4.01 | 5.43 |
| Trace lookup | Grafana LGTM | 10.82 | 16.34 | 22.07 |
| Trace lookup | Victoria stack | 4.40 | 8.10 | 10.19 |
| Span search | Botel | 5.53 | 8.24 | 10.99 |
| Span search | Grafana LGTM | 9.17 | 14.90 | 19.73 |
| Span search | Victoria stack | 3.54 | 6.77 | 9.30 |
| Log search | Botel | 6.85 | 9.90 | 11.40 |
| Log search | Grafana LGTM | 14.74 | 21.42 | 26.85 |
| Log search | Victoria stack | 4.72 | 8.37 | 10.07 |
| Metric query | Botel | 8.89 | 13.51 | 17.73 |
| Metric query | Grafana LGTM | 2.41 | 5.39 | 8.68 |
| Metric query | Victoria stack | 1.98 | 5.44 | 8.25 |

Botel had the highest write latency. All three batches start together and
[share one writer](architecture.md). In rounds 4 and 7, the 14th timed batch
of each signal took at least 169 ms. Those six requests account for the two
slowest writes per signal. Queries use separate connections. Botel had the
lowest median for trace lookups and the Victoria stack for the other three
queries.

| Stack | CPU (ms) | CPU (%) | Ready (MiB) | Sampled peak (MiB) |
|---|---:|---:|---:|---:|
| Botel | 1,757.7 | 83.1 | 7.5 | 76.3 |
| Grafana LGTM | 9,278.9 | 58.4 | 516.8 | 1,021.2 |
| Victoria stack | 2,136.2 | 10.8 | 54.0 | 236.6 |

CPU and memory are measured like in the mixed workload. CPU time includes the
warm-up and the exact reads after the last write.

### Write latency

Each request sends **512 records**. Lower times and higher rates are better.
The client starts timing just before sending each request and stops after
reading the entire HTTP response. This includes loopback and Docker networking.
An acknowledgement can arrive while a collector still has data buffered.

| Signal | Server | Records/s | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---|---:|---:|---:|---:|
| Spans | Botel | 20,192 | 22.67 | 61.42 | 65.04 |
| Spans | Motel | 1,503 | 357.96 | 523.72 | 562.10 |
| Spans | Grafana LGTM | 358,782 | 1.36 | 1.99 | 2.46 |
| Spans | Jaeger | 293,882 | 1.45 | 4.41 | 6.17 |
| Spans | OpenObserve | 43,863 | 11.61 | 16.16 | 22.61 |
| Spans | VictoriaTraces | 129,039 | 3.83 | 6.74 | 7.98 |
| Logs | Botel | 30,766 | 16.44 | 20.58 | 23.61 |
| Logs | Motel | 18,127 | 25.80 | 61.03 | 66.24 |
| Logs | Grafana LGTM | 384,202 | 1.28 | 2.27 | 2.64 |
| Logs | OpenObserve | 94,051 | 5.06 | 7.75 | 21.24 |
| Logs | VictoriaLogs | 193,371 | 2.46 | 4.78 | 5.85 |
| Metrics | Botel | 133,795 | 3.83 | 4.25 | 4.56 |
| Metrics | VictoriaMetrics | 270,875 | 1.76 | 3.40 | 4.79 |
| Metrics | Grafana LGTM | 480,811 | 0.94 | 1.48 | 3.48 |
| Metrics | OpenObserve | 187,390 | 3.03 | 5.36 | 6.94 |

### Read latency

**First read** measures the time from the last acknowledgement to a correct
response, including retries, cold query initialization and validation. It
bounds when the data became readable. The client retries after 25 ms for
the first half second and every 250 ms thereafter. **Warm reads** are medians
of 11 requests following three warm-ups. Span search starts after trace
lookup and has its own warm-up.

| Signal | Server | First read (ms) | Warm read (ms) | Span search (ms) |
|---|---|---:|---:|---:|
| Spans | Botel | 2.07 | 0.89 | 3.15 |
| Spans | Motel | 199.35 | 2.54 | 6.35 |
| Spans | Grafana LGTM | 215.13 | 4.46 | 16.20 |
| Spans | Jaeger | 221.61 | 1.37 | 8.57 |
| Spans | OpenObserve | 242.71 | 12.11 | 12.21 |
| Spans | VictoriaTraces | 19,726.53 | 3.63 | 1.88 |
| Logs | Botel | 6.78 | 4.67 | — |
| Logs | Motel | 212.83 | 5.29 | — |
| Logs | Grafana LGTM | 245.54 | 14.41 | — |
| Logs | OpenObserve | 232.82 | 12.77 | — |
| Logs | VictoriaLogs | 1,030.26 | 5.04 | — |
| Metrics | Botel | 10.43 | 8.25 | — |
| Metrics | VictoriaMetrics | 9,832.30 | 0.83 | — |
| Metrics | Grafana LGTM | 222.81 | 1.29 | — |
| Metrics | OpenObserve | 198.68 | 11.40 | — |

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
| Spans | Botel | 499.7 | 87.3 | 8.0 | 55.8 |
| Spans | Motel | 6,881.5 | 111.0 | 135.9 | 271.2 |
| Spans | Grafana LGTM | 4,595.7 | 44.0 | 1,147.1 | 1,300.2 |
| Spans | Jaeger | 249.0 | 55.6 | 74.2 | 103.6 |
| Spans | OpenObserve | 1,224.7 | 147.3 | 441.2 | 979.8 |
| Spans | VictoriaTraces | 637.3 | 3.2 | 10.1 | 83.5 |
| Logs | Botel | 375.7 | 91.1 | 7.8 | 39.4 |
| Logs | Motel | 1,455.0 | 160.1 | 136.1 | 288.5 |
| Logs | Grafana LGTM | 874.6 | 176.7 | 1,196.7 | 1,291.3 |
| Logs | OpenObserve | 953.0 | 167.1 | 440.3 | 847.8 |
| Logs | VictoriaLogs | 499.9 | 40.6 | 18.5 | 75.3 |
| Metrics | Botel | 190.7 | 88.8 | 7.8 | 20.2 |
| Metrics | VictoriaMetrics | 336.1 | 3.4 | 59.3 | 78.7 |
| Metrics | Grafana LGTM | 138.1 | 51.9 | 1,151.1 | 1,166.8 |
| Metrics | OpenObserve | 1,502.1 | 447.9 | 421.7 | 817.7 |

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
Compose 5.8.1 and Node.js 26.15.1. We built Botel from `bea88a2` with
Blood 0.0.23 for all five workloads. The client and containers were free to
run on all 64 cores.

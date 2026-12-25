# Local OpenTelemetry servers

## Run it again

On Linux, use the [Botel build tools](../README.md#build-from-source),
local Docker Compose and readable [cgroup v2 counters](https://docs.kernel.org/admin-guide/cgroup-v2.html).

```sh
mise run bench-stacks
```

This builds Botel, installs [Motel's locked packages](../bench/motel/package-lock.json)
and runs eight rounds of all four workloads. [Compose](../bench/compose.yaml)
pins the images by multi-platform digest and downloads them on first use.
The full comparison took about 28 minutes on the machine below.

Each invocation prints a new directory under `build/bench-stacks/`. It contains
`trials.csv` with one row per verified trial, including all 16 write timings
for single-signal trials. Mixed trials leave the timing columns empty.
Only a complete run produces `summary.md`, with the same tables as the console,
tool versions, CPU settings, image digests and the Git revision when available.
Previous runs stay in place. A failed or interrupted run can leave a partial CSV.

- Append `traces`, `logs`, `metrics` or `mixed` to run a single workload.
- Set `BENCH_ROUNDS` to a positive integer to change the number of rounds.
  `BENCH_ROUNDS=1 mise run bench-stacks metrics` is a quick check. With
  only 16 timed writes per server, p95 and p99 both equal the slowest write.
- For comparisons, use the same idle host, CPU set, workloads and round
  count. On the board below, use `BENCH_CPUSET=4-7 mise run bench-stacks`
  to pin both the Node client and containers. This option needs `taskset`.
  Choose cores available on your machine or leave the variable unset.
  Compare the saved summaries, then check the CSV for individual slow
  trials. Scheduling and background activity still affect timings.

[The runner](../bench/stacks.mts) starts each trial with fresh storage,
rotates the order each round and removes containers and volumes afterwards.
All ports bind to loopback. Images stay cached. Each server runs only the
signals it supports.

## Results

The 144 trials ran on a Radxa ROCK 5B. Rates, reads and resource figures
are medians across eight trials. Write percentiles pool individual requests
across those trials. The Compose benchmark now uses OTLP protobuf for every
signal, including logs and spans, so each server receives the same format.
The earlier JSON timings are a separate baseline.

### Mixed stack CPU and RAM

Run `mise run bench-stacks mixed` to compare Botel, Grafana LGTM and the
three Victoria services together. The client sends 20 cycles of one batch
each of spans, logs and metrics, in that order. Each trial writes 30,720
records, then runs the trace lookup, span search, log search and metric
query described below. Each stack stays up for the entire trial.

| Stack | CPU (ms) | CPU (%) | Ready (MiB) | Sampled peak (MiB) |
|---|---:|---:|---:|---:|
| Botel | 1,313.4 | 83.8 | 15.6 | 79.6 |
| Grafana LGTM | 5,059.0 | 46.3 | 437.2 | 766.8 |
| Victoria stack | 1,159.0 | 5.8 | 16.0 | 127.8 |

The Victoria row sums CPU time across three containers over one shared
interval. Botel used 38% less sampled peak memory than the Victoria stack.
The Victoria stack used 12% less CPU time than Botel. Its low average CPU
percentage reflects time spent waiting for the trace index during polling.

The runner samples total memory across each stack every 10 ms
from readiness through timed reads, including the endpoints. This captures
the highest observed simultaneous usage and can miss shorter spikes.
The single-signal tables below use the kernel's peak since container start.

### Write latency

Each request sends **512 records**. Lower times and higher rates are better.
The client starts timing just before sending each request and stops after
reading the entire HTTP response. This includes loopback and Docker networking.
An acknowledgement can arrive while a collector still has data buffered.

| Signal | Server | Records/s | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---|---:|---:|---:|---:|
| Spans | Botel | 12,589 | 29.57 | 99.38 | 109.59 |
| Spans | Motel | 1,146 | 462.22 | 667.89 | 735.70 |
| Spans | Grafana LGTM | 221,423 | 1.97 | 4.77 | 13.21 |
| Spans | Jaeger | 242,914 | 1.90 | 4.48 | 7.58 |
| Spans | OpenObserve | 38,089 | 13.47 | 14.99 | 15.31 |
| Spans | VictoriaTraces | 92,360 | 5.24 | 13.02 | 17.59 |
| Logs | Botel | 22,894 | 21.65 | 27.54 | 73.89 |
| Logs | Motel | 10,611 | 45.99 | 76.97 | 89.75 |
| Logs | Grafana LGTM | 252,203 | 1.79 | 2.69 | 5.52 |
| Logs | OpenObserve | 91,629 | 5.50 | 6.33 | 7.06 |
| Logs | VictoriaLogs | 138,743 | 3.27 | 7.49 | 8.10 |
| Metrics | Botel | 93,556 | 5.46 | 16.60 | 17.78 |
| Metrics | VictoriaMetrics | 337,038 | 1.51 | 3.97 | 5.44 |
| Metrics | Grafana LGTM | 382,481 | 1.36 | 1.81 | 2.35 |
| Metrics | OpenObserve | 178,670 | 2.80 | 3.42 | 7.43 |

### Read latency

**First read** measures the time from the last acknowledgement to a correct
response, including retries, cold query initialization and validation. It
bounds when the data became readable. The client retries after 25 ms for
the first half second and every 250 ms thereafter. **Warm reads** are medians
of 11 requests following three warm-ups. Span search starts after trace
lookup and has its own warm-up.

| Signal | Server | First read (ms) | Warm read (ms) | Span search (ms) |
|---|---|---:|---:|---:|
| Spans | Botel | 3.88 | 2.05 | 5.38 |
| Spans | Motel | 337.55 | 5.84 | 10.65 |
| Spans | Grafana LGTM | 212.32 | 5.25 | 16.84 |
| Spans | Jaeger | 221.97 | 2.14 | 11.23 |
| Spans | OpenObserve | 19.18 | 11.96 | 12.34 |
| Spans | VictoriaTraces | 19,812.17 | 11.56 | 3.51 |
| Logs | Botel | 9.32 | 6.89 | — |
| Logs | Motel | 380.96 | 10.37 | — |
| Logs | Grafana LGTM | 280.97 | 16.50 | — |
| Logs | OpenObserve | 18.21 | 11.39 | — |
| Logs | VictoriaLogs | 1,027.27 | 8.10 | — |
| Metrics | Botel | 13.41 | 11.17 | — |
| Metrics | VictoriaMetrics | 9,819.64 | 2.77 | — |
| Metrics | Grafana LGTM | 224.20 | 1.77 | — |
| Metrics | OpenObserve | 16.01 | 8.67 | — |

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
| Spans | Botel | 807.7 | 85.7 | 15.3 | 62.5 |
| Spans | Motel | 8,768.4 | 105.8 | 95.8 | 214.9 |
| Spans | Grafana LGTM | 4,159.2 | 39.3 | 404.7 | 637.4 |
| Spans | Jaeger | 236.5 | 44.2 | 13.2 | 37.2 |
| Spans | OpenObserve | 810.9 | 119.7 | 214.4 | 375.7 |
| Spans | VictoriaTraces | 825.5 | 4.1 | 3.4 | 74.4 |
| Logs | Botel | 518.3 | 86.3 | 15.1 | 46.3 |
| Logs | Motel | 1,975.3 | 133.1 | 95.9 | 193.7 |
| Logs | Grafana LGTM | 781.7 | 131.9 | 414.1 | 502.7 |
| Logs | OpenObserve | 360.4 | 114.3 | 216.4 | 325.2 |
| Logs | VictoriaLogs | 390.4 | 30.9 | 3.6 | 45.1 |
| Metrics | Botel | 284.4 | 82.1 | 15.9 | 25.8 |
| Metrics | VictoriaMetrics | 181.0 | 1.9 | 9.8 | 23.5 |
| Metrics | Grafana LGTM | 121.9 | 52.0 | 413.0 | 434.1 |
| Metrics | OpenObserve | 252.8 | 114.7 | 215.1 | 317.6 |

## Workload and checks

The host sends one request at a time. Each signal gets 10,240 records.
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
- **Logs** use the same [protobuf encoder](../web/bench/otlp.mts) as spans.
  The client searches `bench-api` for `target`, checks the newest 100
  matching bodies and verifies the total log count.
- **Metrics** use the same [OTLP protobuf batches](../web/bench/metrics.mts)
  on every server. VictoriaMetrics requires protobuf. The gauge has 128
  series with 80 distinct samples each, spaced ten seconds apart. Reads
  select the last series by `slot`. The client checks every timestamp and
  value across all 128 series after timing. It ignores gauge values Botel
  carries forward past the last sample. The final sample is about two
  minutes old at the start of each trial.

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

On 2026-12-25 the host ran Linux 6.18.68 arm64, Docker 29.10.2,
Compose 5.8.1 and Node.js 26.15.1. Botel was built from `a1653e5` with
Blood 0.0.23. The board has two types of CPU core. We used
`BENCH_CPUSET=4-7 mise run bench-stacks` to keep the client and containers
on the four Cortex-A76 cores.

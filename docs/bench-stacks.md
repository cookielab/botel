# Local OpenTelemetry servers

## Run it again

On Linux, use the [Botel build tools](../README.md#build-from-source),
local Docker Compose and readable [cgroup v2 counters](https://docs.kernel.org/admin-guide/cgroup-v2.html).

```sh
mise run bench-stacks
```

This builds Botel, installs [Motel's locked packages](../bench/motel/package-lock.json)
and runs eight rounds of all three workloads. [Compose](../bench/compose.yaml)
pins the images by multi-platform digest and downloads them on first use.
The full comparison took about 16 minutes on the machine below.

Each invocation prints a new directory under `build/bench-stacks/`. It contains
`trials.csv` with one row per verified trial, including all 16 write timings.
Only a complete run produces `summary.md`, with the same tables as the console,
tool versions, CPU settings, image digests and the Git revision when available.
Previous runs stay in place. A failed or interrupted run can leave a partial CSV.

- Append `traces`, `logs` or `metrics` to run a single workload.
- Set `BENCH_ROUNDS` to a positive integer to change the number of rounds.
  `BENCH_ROUNDS=1 mise run bench-stacks metrics` is a quick check. With
  only 16 timed writes per server, p95 and p99 both equal the slowest write.
- For comparisons, use the same idle host, CPU set, workloads and round
  count. On the board below, use `BENCH_CPUSET=4-7 mise run bench-stacks`
  to pin both the Node client and containers. This option needs `taskset`.
  Choose cores available on your machine or leave the variable unset.
  Compare the saved summaries, then check the CSV for individual slow
  trials. Scheduling and background activity still affect timings.

[The runner](../bench/stacks.mts) starts one fresh container per server,
signal and round, rotating the order each round. It publishes only
loopback ports and removes containers and volumes afterwards. Images stay
cached. Jaeger only participates in traces, VictoriaMetrics only in metrics,
and Motel in traces and logs.

## Results

The 104 trials ran on a Radxa ROCK 5B. Each row covers one server and
one signal. Rates, reads and resource figures are medians across the eight
trials. The percentiles pool individual requests across those trials.

### Write latency

Each request sends **512 records**. Lower times and higher rates are better.
The client starts timing just before sending each request and stops after
reading the entire HTTP response. This includes loopback and Docker networking.
An acknowledgement can arrive while a collector still has data buffered.

| Signal | Server | Records/s | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---|---:|---:|---:|---:|
| Spans | Botel | 15,072 | 28.93 | 70.68 | 81.42 |
| Spans | Motel | 1,179 | 440.07 | 662.73 | 687.42 |
| Spans | Grafana LGTM | 136,803 | 3.28 | 6.30 | 9.09 |
| Spans | Jaeger | 158,858 | 3.05 | 4.98 | 6.39 |
| Spans | OpenObserve | 38,025 | 13.38 | 16.49 | 19.73 |
| Logs | Botel | 23,036 | 21.42 | 34.59 | 73.96 |
| Logs | Motel | 16,138 | 28.22 | 54.86 | 69.67 |
| Logs | Grafana LGTM | 157,102 | 3.01 | 5.15 | 6.84 |
| Logs | OpenObserve | 76,616 | 6.59 | 8.19 | 9.68 |
| Metrics | Botel | 95,123 | 5.44 | 15.55 | 16.31 |
| Metrics | Grafana LGTM | 401,530 | 1.30 | 1.74 | 3.80 |
| Metrics | OpenObserve | 172,685 | 2.90 | 4.42 | 4.94 |
| Metrics | VictoriaMetrics | 345,902 | 1.38 | 3.00 | 4.18 |

### Read latency

**First read** measures the time from the last acknowledgement to a correct
response, including retries, cold query initialization and validation. It
bounds when the data became readable. The client retries after 25 ms for
the first half second and every 250 ms thereafter. **Warm reads** are medians
of 11 requests following three warm-ups. Span search starts after trace
lookup and has its own warm-up.

| Signal | Server | First read (ms) | Warm read (ms) | Span search (ms) |
|---|---|---:|---:|---:|
| Spans | Botel | 3.09 | 1.50 | 4.09 |
| Spans | Motel | 297.36 | 4.65 | 8.45 |
| Spans | Grafana LGTM | 216.35 | 5.12 | 22.48 |
| Spans | Jaeger | 212.74 | 2.14 | 11.03 |
| Spans | OpenObserve | 18.73 | 11.83 | 12.14 |
| Logs | Botel | 7.71 | 5.93 | — |
| Logs | Motel | 278.30 | 7.05 | — |
| Logs | Grafana LGTM | 258.82 | 10.93 | — |
| Logs | OpenObserve | 18.61 | 11.53 | — |
| Metrics | Botel | 13.61 | 12.04 | — |
| Metrics | Grafana LGTM | 227.11 | 1.78 | — |
| Metrics | OpenObserve | 16.34 | 8.61 | — |
| Metrics | VictoriaMetrics | 9,940.76 | 3.87 | — |

VictoriaMetrics took 9.94 seconds to return all 80 samples when the client
started polling immediately. In a separate check, that series still returned
no samples at eight seconds and all 80 at ten seconds. Other series queried
for the first time at four, six and eight seconds already returned all 80.
The delay applies to this polling pattern. It does not establish how long
VictoriaMetrics took to store the data.

### CPU and RAM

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
| Spans | Botel | 672.5 | 86.4 | 16.0 | 62.0 |
| Spans | Motel | 8,283.5 | 105.4 | 98.4 | 203.9 |
| Spans | Grafana LGTM | 4,289.4 | 40.1 | 401.8 | 630.3 |
| Spans | Jaeger | 257.3 | 48.5 | 13.3 | 38.2 |
| Spans | OpenObserve | 843.1 | 123.0 | 209.9 | 370.6 |
| Logs | Botel | 510.8 | 87.8 | 15.8 | 46.3 |
| Logs | Motel | 1,332.0 | 129.4 | 97.8 | 187.9 |
| Logs | Grafana LGTM | 643.1 | 123.6 | 401.5 | 483.0 |
| Logs | OpenObserve | 384.5 | 114.6 | 220.3 | 327.8 |
| Metrics | Botel | 268.8 | 81.5 | 15.2 | 26.3 |
| Metrics | Grafana LGTM | 122.1 | 39.0 | 425.5 | 447.7 |
| Metrics | OpenObserve | 255.9 | 119.2 | 214.7 | 323.5 |
| Metrics | VictoriaMetrics | 173.9 | 1.8 | 9.6 | 24.6 |

## Workload and checks

The host sends one request at a time. Each trial ingests 10,240 records.
Four batches warm up the server. The remaining 16 supply 8,192 records for
throughput, divided by total timed request duration. The nearest-rank p50,
p95 and p99 are observations 64, 122 and 127 in the sorted list of 128
timed requests. The p99 is sensitive to individual slow writes.

- **Spans** use the [JSON workload](../bench/workload.mts) of 320 traces,
  each with 32 spans. The first read fetches the last trace by ID. The
  separate search finds the 32 spans named `search.target` for `tenant-9`.
  The runner checks the returned span IDs and later verifies all 320 traces.
  Timestamps are relative to each trial to keep spans in Tempo's recent
  search window.
- **Logs** use the same JSON generator. The client searches `bench-api`
  for `target`, checks the newest 100 matching bodies and verifies the total
  log count.
- **Metrics** use the same [OTLP protobuf batches](../web/bench/metrics.mts)
  on every server. VictoriaMetrics requires protobuf. The gauge has 128
  series with 80 distinct samples each, spaced ten seconds apart. Reads
  select the last series by `slot`. The client checks every timestamp and
  value across all 128 series after timing. It ignores gauge values Botel
  carries forward past the last sample. The published run used timestamps
  relative to the start of the entire run. Reruns now set the final sample
  about two minutes before each trial to keep all points in the query window.

Every write checks the HTTP response and any OTLP rejections. Botel and
Motel also report inserted counts for JSON. All reads request comparable
data but response sizes and formats differ. The measurements describe a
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
| [VictoriaMetrics 1.159.0](https://docs.victoriametrics.com/victoriametrics/integrations/opentelemetry/) | Single-node defaults, `/opentelemetry/v1/metrics` and Prometheus range vector queries |

On 2026-12-25 the host ran Linux 6.18.68 arm64, Docker 29.10.2,
Compose 5.8.1 and Node.js 26.15.1. Botel was built from `18452aa` with
Blood 0.0.23. The board has two types of CPU core. We used
`BENCH_CPUSET=4-7 taskset -c 4-7 mise run bench-stacks` to keep the client
and containers on the four Cortex-A76 cores. The task now applies
`taskset` automatically when you supply `BENCH_CPUSET`.

# Five local OpenTelemetry servers

Run `mise run bench-stacks` on Linux with Docker Compose and the
[Botel build tools](../README.md#build-from-source). The first run downloads
the images and installs Motel under `build/`. The task starts a fresh container
for each trial, publishes ports only on loopback and removes its containers
and volumes afterwards. It leaves the images cached.

## Results

Medians of five runs per server. Higher rates and lower times are better.

| Server | Logs/s | Spans/s | First logs (ms) | First trace (ms) | Warm log search (ms) | Warm trace lookup (ms) |
|---|---:|---:|---:|---:|---:|---:|
| Botel | 23,614 | 15,459 | 7.64 | 2.07 | 5.77 | 1.23 |
| Motel | 14,735 | 1,186 | 288.39 | 7.94 | 7.32 | 6.06 |
| Grafana LGTM | 127,463 | 121,058 | 242.04 | 210.59 | 13.85 | 6.67 |
| Jaeger | — | 158,959 | — | 221.14 | — | 2.07 |
| OpenObserve | 79,773 | 38,312 | 17.54 | 12.11 | 11.30 | 11.61 |

<details>
<summary>Lowest and highest result across the five runs</summary>

| Server | Logs/s | Spans/s | First logs (ms) | First trace (ms) | Warm log search (ms) | Warm trace lookup (ms) |
|---|---:|---:|---:|---:|---:|---:|
| Botel | 15,587–24,291 | 14,633–17,264 | 7.50–9.20 | 2.02–3.98 | 5.73–6.07 | 1.19–2.77 |
| Motel | 12,958–17,252 | 1,170–1,195 | 284.72–396.91 | 7.45–23.25 | 6.72–10.46 | 3.84–7.95 |
| Grafana LGTM | 117,208–150,401 | 101,029–133,533 | 220.85–287.14 | 199.60–218.67 | 10.91–16.72 | 5.12–6.89 |
| Jaeger | — | 85,244–173,191 | — | 166.78–223.37 | — | 1.98–2.07 |
| OpenObserve | 70,404–80,470 | 34,003–40,070 | 16.70–21.11 | 12.07–15.29 | 11.15–11.45 | 11.27–12.22 |

</details>

LGTM acknowledged 5.4 times as many logs and 7.8 times as many spans per
second as Botel. For a client reading a trace immediately after export,
Botel returned the complete trace in 2.07 ms and LGTM in 210.59 ms.
Those times start **after** the last acknowledgement. They exclude the
time spent sending all the batches.

## What the times include

[The runner](../bench/stacks.mts) uses the [same workload](../bench/workload.mts)
as the [native Botel and Motel comparison](bench-motel.md). Here all five
servers run in Docker, one at a time. Each gets a turn in each position over
five rounds. The Node client runs on the host. It sends one request at a time
and times through receipt of the body, excluding JSON parsing and checks.

1. **Acknowledgement throughput** measures how quickly the HTTP endpoint
   accepts uncompressed OTLP JSON. Each signal gets four warm-up batches and
   16 timed batches of 512 records. The rate is 8,192 divided by the sum of
   the 16 request times in seconds. The client checks the inserted count
   from Botel and Motel and checks for OTLP rejections from the other servers.
2. **First correct read** starts after the last batch response. The client
   immediately requests the newest 100 matching log messages or the last
   complete trace, retrying after 25 ms if necessary. This includes the read
   itself, cold query initialization, validation and polling. It gives an
   upper bound on when that result was available.
3. **Warm reads** repeat the successful query three times to warm up, then
   take the median of 11 requests. Logs are searched before sending spans.
   All 10,240 logs belong to `bench-api`, and every ninth body contains
   `target`. The trace lookup fetches all 32 spans of one trace by ID.
4. **Verification** checks the newest 100 matching bodies and the span IDs
   on every measured read. After timing, the client verifies the log count
   and fetches each of the 320 traces to check all 10,240 span IDs.

## What differs between servers

| Server | Ingest and read paths |
|---|---|
| Botel 0.0.1 | Local Blood build in Ubuntu 26.04, SQLite, `/api/logs/search` and `/api/traces/{id}` |
| Motel 0.2.8 | Bun 1.5.0, SQLite, same HTTP API as Botel |
| [grafana/otel-lgtm:0.44.0](https://github.com/grafana/docker-otel-lgtm/tree/v0.44.0) | [Collector with batching](https://github.com/grafana/docker-otel-lgtm/blob/v0.44.0/docker/otelcol-config.yaml), Loki range query and Tempo trace lookup |
| [Jaeger 2.23.0](https://www.jaegertracing.io/) | Default in-memory trace storage, `/api/traces/{id}`. No log backend |
| [OpenObserve 1.3.0](https://openobserve.ai/) | Local mode with basic authentication, SQL searches over the default log and trace streams |

An HTTP success can precede indexing or storage. The checks establish that
data was readable during the trial. They say nothing about survival after
a restart. Each API returns different metadata and response sizes. The
results apply to this small, single-client burst with warm reads. A sustained
load or concurrent queries may give different rankings.

## Reproducing this run

Measured on 2026-12-25 on a Radxa ROCK 5B running Linux 6.18.68 arm64,
with Docker 29.10.2, Compose 5.8.1, Node.js 26.15.1 and Botel at `d0c041e`
built with Blood 0.0.23. This board has two types of CPU core. To use the
same four Cortex-A76 cores for both the client and the containers we ran
`BENCH_CPUSET=4-7 taskset -c 4-7 mise run bench-stacks`. Leave both settings
out on other machines.

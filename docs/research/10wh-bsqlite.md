# 10WH (10x Win Hunt) · Botel on bsqlite

Of the first 39 merged runtime improvements, 30 cut the measured time by at least 10× on the listed workload. Searching 160k spans for an absent tenant saw the largest gain, from 284.89 to 0.51 ms. The same search for a common tenant took slightly longer.

## Ranked results

The hunt started at `480bbe9`. This snapshot covers the runtime improvements merged through `e180b7f` (PRs #101–#141, excluding the documentation updates in #121 and #131). Each row compares the same workload before and after one change using the builds cited in that PR. The ratios apply to individual workloads and cannot be combined into an overall speedup.

| Rank | PR | Workload | Before | After | Win | Risk |
| ---: | --- | --- | ---: | ---: | ---: | --- |
| 1 | [#113](https://github.com/cookielab/botel/pull/113) | Search 160k spans for an absent tenant | 284.89 ms | 0.51 ms | High · 558.6× | Medium |
| 2 | [#110](https://github.com/cookielab/botel/pull/110) | Find 20 traces by an environment shared by all 40k traces | 405.53 ms | 1.43 ms | High · 283.6× | Medium |
| 3 | [#118](https://github.com/cookielab/botel/pull/118) | Move one row in an 80×16 terminal with hidden 4 MB span details | 45.189 ms CPU/key | 0.209 ms CPU/key | High · 216.2× | Medium |
| 4 | [#123](https://github.com/cookielab/botel/pull/123) | Find 20 traces by the db operation prefix across 160k spans | 226.26 ms | 1.8 ms | High · 125.7× | Medium |
| 5 | [#136](https://github.com/cookielab/botel/pull/136) | List attribute keys for 40 of 40k traces with eight spans each | 925.57 ms | 8.77 ms | High · 105.5× | Medium |
| 6 | [#133](https://github.com/cookielab/botel/pull/133) | Count logs by tenant for a service matching 320 of 320k logs after restart | 669.54 ms | 6.51 ms | High · 102.8× | Medium |
| 7 | [#111](https://github.com/cookielab/botel/pull/111) | List eight services after restarting with 300k logs | 189.6 ms | 2.02 ms | High · 93.9× | Medium |
| 8 | [#109](https://github.com/cookielab/botel/pull/109) | Read 100 logs before a discarded 10 MB record | 81 ms | 0.95 ms | High · 85.3× | Medium |
| 9 | [#132](https://github.com/cookielab/botel/pull/132) | Count traces by operation with `env=prod` for a service matching 160 of 160k traces | 527.83 ms | 7.01 ms | High · 75.3× | Medium |
| 10 | [#103](https://github.com/cookielab/botel/pull/103) | List 100 Sentry groups after 1,024 envelope POSTs | 309.911 ms | 4.126 ms | High · 75.1× | Low |
| 11 | [#102](https://github.com/cookielab/botel/pull/102) | Append one nested child to a 32,768-span trace | 51.596 ms | 0.884 ms | High · 58.4× | Medium |
| 12 | [#128](https://github.com/cookielab/botel/pull/128) | Find traces with a rare tenant across 40k traces and 160k spans | 195.03 ms | 3.61 ms | High · 54.0× | Medium |
| 13 | [#127](https://github.com/cookielab/botel/pull/127) | Append one child to a 32,768-span trace and a root to a second trace | 55.98 ms | 1.103 ms | High · 50.8× | Medium |
| 14 | [#116](https://github.com/cookielab/botel/pull/116) | Load one counter chart alongside 448 other metric names | 439.77 ms | 11.01 ms | High · 39.9× | Low |
| 15 | [#137](https://github.com/cookielab/botel/pull/137) | Count logs by severity for a service matching 320 of 320k logs | 163.92 ms | 4.26 ms | High · 38.5× | Medium |
| 16 | [#108](https://github.com/cookielab/botel/pull/108) | List 500 AI calls in one trace | 4975 ms | 165 ms | High · 30.2× | Low |
| 17 | [#119](https://github.com/cookielab/botel/pull/119) | Filter the metric attribute picker to one worker among 10k series | 702.42 ms | 25.87 ms | High · 27.2× | Low |
| 18 | [#124](https://github.com/cookielab/botel/pull/124) | Open a terminal span with 32 attributes of 128 KiB each | 32.818 ms | 1.445 ms | High · 22.7× | Medium |
| 19 | [#115](https://github.com/cookielab/botel/pull/115) | Open the latest Sentry event in a 20k-event group | 10.71 ms | 0.496 ms | High · 21.6× | Low |
| 20 | [#141](https://github.com/cookielab/botel/pull/141) | First write after a cold restart with 1M series, half a CPU and 128 MiB | 3239 ms | 161 ms | High · 20.1× | Medium |
| 21 | [#129](https://github.com/cookielab/botel/pull/129) | HTTP p99 for gauge POSTs while default retention removes 1,000 stale traces alongside 102k live spans | 247 ms | 13.7 ms | High · 18.0× | Medium |
| 22 | [#139](https://github.com/cookielab/botel/pull/139) | Fetch service links on the filtered seven-day Errors page at 64 KiB/s and 150 ms latency | 3088 ms | 180 ms | High · 17.2× | Medium |
| 23 | [#107](https://github.com/cookielab/botel/pull/107) | Render 500 older AI calls for 3 s at 4× slowdown (mocked API) | 233 ms CPU | 16 ms CPU | High · 14.6× | Medium |
| 24 | [#101](https://github.com/cookielab/botel/pull/101) | Download 100 error logs at 4 Mbit/s | 219.4 ms | 15.2 ms | High · 14.4× | Medium |
| 25 | [#122](https://github.com/cookielab/botel/pull/122) | Read 50 events deep in a 20k-event Sentry group | 14.6 ms | 1.04 ms | High · 14.0× | Medium |
| 26 | [#105](https://github.com/cookielab/botel/pull/105) | Type with 1,000 loaded logs at 4× CPU slowdown | 197.35 ms CPU/key | 16.09 ms CPU/key | High · 12.3× | Low |
| 27 | [#120](https://github.com/cookielab/botel/pull/120) | Refresh a terminal trace with 1,000 unchanged 8 KiB logs | 71.98 ms CPU/tick | 5.99 ms CPU/tick | High · 12.0× | Medium |
| 28 | [#135](https://github.com/cookielab/botel/pull/135) | HTTP p99 for gauge POSTs while 307,200 points expire with one-hour retention | 261.1 ms | 24.8 ms | High · 10.5× | Medium |
| 29 | [#112](https://github.com/cookielab/botel/pull/112) | Fetch a 100-pool metric chart at 4 Mbit/s | 1049 ms | 100 ms | High · 10.5× | Medium |
| 30 | [#134](https://github.com/cookielab/botel/pull/134) | Render 500 older Errors rows for 2.95 s between polls at 4× slowdown | 358 ms renderer | 35 ms renderer | High · 10.2× | Medium |
| 31 | [#106](https://github.com/cookielab/botel/pull/106) | Check log attributes during maintenance at 100k logs | 47.7 ms CPU/pass | 7 ms CPU/pass | Medium · 6.8× | Medium |
| 32 | [#130](https://github.com/cookielab/botel/pull/130) | Return the largest of 5,000 gauge groups over 15 minutes at one-second intervals | 1247 ms | 189 ms | Medium · 6.6× | Medium |
| 33 | [#104](https://github.com/cookielab/botel/pull/104) | Return the largest of 500 histogram groups | 1640 ms | 263 ms | Medium · 6.2× | Low |
| 34 | [#125](https://github.com/cookielab/botel/pull/125) | Find 20 checkout spans by service across 160k spans | 94.02 ms | 16.01 ms | Medium · 5.9× | Medium |
| 35 | [#117](https://github.com/cookielab/botel/pull/117) | Read a 2 MiB MCP ping through a 4 KiB pipe | 28.37 ms CPU | 5.28 ms CPU | Medium · 5.4× | Medium |
| 36 | [#138](https://github.com/cookielab/botel/pull/138) | Render 100 older traces across three polls at 4× CPU slowdown | 1047 ms renderer | 322 ms renderer | Medium · 3.3× | Low |
| 37 | [#126](https://github.com/cookielab/botel/pull/126) | Chart one worker among 20k older gauge series | 490.3 ms | 158.92 ms | Medium · 3.1× | Low |
| 38 | [#140](https://github.com/cookielab/botel/pull/140) | Scheduled p99 for gauge POSTs while 4,000 of 80,000 Sentry events expire on one CPU | 142.68 ms | 47.64 ms | Medium · 3.0× | Medium |
| 39 | [#114](https://github.com/cookielab/botel/pull/114) | Open the UI over 2 Mbit/s with 100 ms latency and 4× CPU slowdown | 3959 ms | 2171 ms | Low · 1.8× | Medium |

Ranks use the unrounded ratios. Both #135 and #112 round to 10.5×, with #135 just ahead (10.53× versus 10.49×).

As in the [earlier hunt](10wh.md), a **high** win is at least 10×, **medium** is 2× to under 10× and **low** is under 2×. **Low** risk covers narrow changes with output comparisons. **Medium** covers writes, concurrency or a measured cost elsewhere. **High** would indicate unresolved behavior or deployment concerns.

## What the measurements cover

- **Elapsed time.** Plain `ms` measures wall time. For retention tests, HTTP latency runs from request dispatch to response (#129 and #135). Scheduled latency starts when the request was due, so it includes time waiting behind earlier writes (#140). The table reports the 99th percentile (p99) for these three tests.
- **Process CPU time.** The terminal, maintenance and MCP tests measure CPU time per key (#118), refresh (#120), pass (#106) or ping (#117).
- **Browser rendering.** Chromium measured main-thread task time per key (#105), over three seconds (#107), over 2.95 seconds between polls (#134) or across three polls (#138). These measurements include the emulated 4× CPU slowdown, even where the table uses the original `ms CPU/key` and `ms CPU` labels.

The browser tests emulated network limits and added latency where indicated. Other tests used CPU and memory limits or paced transfers.

### Searches and listings

- **Span attributes (#113).** Searches for a rare tenant took 352.37 → 16.67 ms and searches for a common tenant took 2.67 → 2.87 ms. All 16 HTTP comparisons matched. The query probes only the first exact attribute and falls back at 256 prefix matches.
- **Common trace attributes (#110).** All 1,028 HTTP pages matched, including ties, cursors and conditions on the same span. A tenant on one trace in three took 245.16 → 1.64 ms. Rare and absent tenants took 192.07 → 195.15 ms and 188.56 → 192.57 ms respectively. In that build, a partial page or a possible match beyond 32 spans triggered the original search.
- **Sparse trace attributes (#128).** When #110’s search of the newest traces falls short, an indexed prefix now handles many rare or absent values. Only the first exact attribute can trigger this shortcut. In #128’s own comparison, rare tenants took 195.03 → 3.61 ms, absent tenants 191.03 → 1.83 ms and common tenants 1.38 → 1.36 ms. A second page took 235.21 → 51.27 ms in one cursor walk. All 607 HTTP pairs matched.
- **Trace operation prefixes (#123).** The shortcut covers simple ASCII prefixes and falls back for uncertain matches. Searches for the checkout prefix took 92.94 → 1.88 ms. Rare refund searches took 28.13 → 28.82 ms. All 1,294 HTTP responses matched.
- **Spans by service (#125).** At 50% CPU, median latency fell from 161.29 to 30.27 ms. An absent service took 56.95 → 0.62 ms. When only five spans in an active service matched, running both searches raised the median from 73.86 to 86.67 ms. All 53 HTTP cases matched.
- **Services (#111).** Peak resident memory fell from 428 to 27 MiB on 300k seeded logs. After a 304k-log OTLP replay and restart, listing services took 209.35 → 2.16 ms. With 10k distinct names in 10k logs, the CLI slowed from 26.17 to 31.07 ms.
- **Log pages (#109).** Peak resident memory across 30 reads fell from 188.4 to 20.8 MiB. A normal page took 1.07 → 0.88 ms. Out-of-order arrivals could still force a scan of the discarded row, taking 9.7 ms and reaching 164.7 MiB. Only visible records now count toward the byte limit.
- **AI calls (#108).** The test made two requests per build for the largest sibling list. All 39 response comparisons matched. With 499 tool children, one paired run took 6,340 → 531 ms and both builds returned HTTP 200. Each recursive query now stores a trace ID per part.

### Attribute lookups and counts

- **Trace attribute picker (#136).** Below 512 spans, the picker looks up attributes by trace ID. Peak resident memory fell from 453.2 to 39.7 MiB. Listing tenant values took 527.33 → 5.15 ms for the small service and 615 → 643 ms for a service covering half the traces. Listing all keys on a 128-trace database took 2.78 → 3.56 ms. All 387 HTTP comparisons matched, including HTTP 422 for the unfiltered long-URL case.
- **Traces by operation (#132).** The shortcut covers at most 256 traces and 1,024 spans. At half a CPU, peak resident memory fell from 311.08 to 72.87 MiB. For an 80k-trace service, the median rose from 617.64 to 687.15 ms in one run and from 692.53 to 714.32 ms on a pinned CPU. All 277 HTTP comparisons matched.
- **Logs by tenant (#133).** Below 1,024 candidates, the query reads attributes from log and resource JSON. Peak resident memory fell from 346.55 to 55.20 MiB. At half a CPU, the median fell from 1,536.09 to 8.87 ms. Grouping all logs by tenant was 8% slower after restart and 5% faster when warm. All 78 HTTP comparisons matched.
- **Logs by severity (#137).** Peak resident memory fell from 275 to 55 MiB. At half a CPU, elapsed time fell from 386.22 to 4.34 ms. A service with half the logs took 191.29 → 194.41 ms across 28 alternating reads. Embedded NULs trigger the original query to preserve the label. All 96 additional HTTP comparisons matched. After rebasing onto #133, all 15 service and grouping combinations matched. For the small service, severity counts took 198.76 → 4.81 ms and tenant counts took 3.00 → 2.46 ms.

### Sentry groups and events

- **Sentry groups (#103).** Successful responses matched. The ratio excludes two fixtures that previously returned HTTP 422. The new build returned 100 groups in 7.39 ms for 2,020 events and 60.58 ms for 50,020 events. An absent service still took about 43 ms at 50,020 events.
- **Latest Sentry event (#115).** Warm HTTP reads used two CPUs. With 20k identical timestamps, the median fell from 12.610 to 0.523 ms. All six fixture digests and 202 mixed-service responses matched. Deep pagination changed later in #122.
- **Sentry event history (#122).** With all timestamps tied, the median fell from 16.57 to 1.10 ms. All 247 additional HTTP pages matched. At 50% CPU, page two took 0.80 → 0.88 ms and its p90 rose from 0.92 to 6.40 ms. Concurrent POST latency varied. Pages filtered by trace still use the original query.

### Metric queries

- **Counter charts (#116).** Peak resident memory fell from 495 to 28 MiB in a separate run. All 25 fixed-clock responses matched. With 512 and 1,024 other metric names, requests with `limit=1` went from HTTP 422 to HTTP 200. The 10k-series cap and implicit ordering stayed the same.
- **Metric attribute picker (#119).** All 145 paired HTTP responses matched. Requests that returned HTTP 422 at 20k and 30k series succeeded in 53.49 and 90.97 ms respectively. Peak resident memory fell from 126.7 to 39.5 MiB when all 10k series matched. Each filter still scans eligible series twice.
- **Gauge charts (#126).** With fresh data, one worker took 399.59 → 49.20 ms. Filtering 10k series by region and worker and grouping by route took 586.96 → 29.14 ms (20.1×). Peak server cgroup memory fell from 120.4 to 73.5 MiB. Both builds exhausted 128 MiB at 10k series with the client included. All 315 paired chart responses matched.
- **Gauge groups (#130).** At half a CPU and 128 MiB, the median fell from 2,398 to 466 ms. Peak resident memory rose from 81.7 to 82.7 MiB. Sparse histories and longer intervals benefited less. All 228 paired HTTP responses matched.
- **Histogram groups (#104).** All eight fixed-clock HTTP responses matched byte for byte. Mixed ordering took 1,618 → 312 ms. When each group beat the previous one, the query still computed every percentile and took 1,602 → 1,599 ms. Peak resident memory changed by less than 1 MiB.

### Ingestion and maintenance

- **Nested spans (#102).** All 1,000 randomized requests matched full summary recomputation. At 65,536 spans the median fell from 109.537 to 0.750 ms on one CPU. Under a 128 MiB memory cap, the baseline process was killed while loading that fixture, so capped comparisons stop at 32,768 spans.
- **Mixed span batches (#127).** On one pinned CPU, single direct appends took 0.943 → 0.944 ms. Eight new traces with missing parents took 2.168 → 2.341 ms. The writer tries incremental updates for up to eight traces per batch when their incoming spans are all children. All summary fields matched full recomputation across 500 randomized batches.
- **Log attributes (#106).** Median p99 write latency across three runs fell from 31.4 to 4.8 ms. Sparse batches still used 41.2 ms of reader CPU. The writer rechecks repairs and concurrent deletions can wait until the next sweep.
- **First write after restart (#141).** The table shows the median duration of the first POST after the health check across three cold starts. The next write took 78 → 212 ms and its retry took 14 → 91 ms. From process start through retry, elapsed time fell from 3,335 to 516 ms. Without resource limits, idle resident memory fell from 167.9 to 42.6 MiB because fewer file-backed pages stayed resident. Under the same unrestricted conditions, startup CPU time rose about 4–6% on large datasets. Repeated broad reads still reached 311 MiB of resident memory.

### Writes during retention cleanup

- **Expired traces (#129).** Across three pairs, median cleanup time fell from 2.96 to 0.60 s and GET p99 rose from 2.5 to 5.5 ms. In one full cleanup of 102,400 stale spans, HTTP POST p99 fell from 370 to 150 ms, completion took 18.91 → 11.92 s and peak resident memory rose 1.5 MiB. Each trace still holds the writer until its deletion finishes.
- **Expired metric points (#135).** Shorter transactions raised HTTP POST p95 from 1.76 to 20.92 ms. Scheduled POST p99 fell from 1,613 to 339 ms and full cleanup took 5.31 → 4.99 s. With default retention on one CPU, HTTP POST p99 fell from 287.4 to 36.6 ms. In one smaller later pass, HTTP POST p99 rose from 9.7 to 28.3 ms.
- **Expired Sentry events (#140).** Across three pairs against `21e3306`, scheduled POST p99 improved even as HTTP POST p99 rose from 7.48 to 12.56 ms. The median of the longest HTTP POSTs fell from 154.87 to 54.17 ms and cleanup took 727 → 371 ms. In a separate concurrent write test, both builds retained all 76,100 expected events.

### Terminal and MCP

- **Hidden previews (#118).** The terminal loads hidden details on demand. With 100 B attributes, navigation CPU time fell from 2.101 to 0.224 ms per key. Time from Enter to the first child appearing rose from 0.37 to 2.63 ms at 100 B and from 1.60 to 47.47 ms at 4 MB. Visible previews still load on every move.
- **Opening spans (#124).** The test timed the first terminal output after pressing Enter on a loaded span. With 200 debug logs, the median fell from 13.852 to 0.447 ms. Pressing End immediately with 32 large attributes took 0.51 → 31.66 ms. All 18 terminal updates matched byte for byte.
- **Trace log refresh (#120).** The table shows the median of five refreshes. Logical reads fell from 10,987,147 to 245,587 bytes. Any visible log ID change reloads the full page. External replacements that keep the same IDs can leave stale text until a manual refresh.
- **MCP input (#117).** Across seven alternating trials with synthetic fragmented input, elapsed time fell from 29.41 to 14.85 ms. With a 64 KiB pipe, CPU time fell from 3.82 to 2.01 ms. Small pings used 9.65 → 10.75 µs of CPU time with overlapping ranges. Unterminated lines can still grow until a newline or end of file.

### Transfers and rendering

- **AI call rows (#107).** The mocked Chromium test kept rows stable. With live OTLP data, renderer task time fell from 188 to 23 ms in one idle window and from 266 to 115 ms over 11 seconds with polling and mixed ages. When every label changed, renderer task time rose 6% from 524 to 556 ms.
- **Errors rows (#134).** Across three polls, renderer task time fell from 2,945 to 830 ms. When all 500 groups were under a minute old, renderer time between polls rose 7% from 1,008 to 1,082 ms. Desktop, mobile and filtered screenshots matched. Rows survived two connection resets and the next successful refresh cleared the stale status.
- **Trace rows (#138).** The table shows the median of three pairs. Between polls, renderer task time fell from 40.3 to 9.7 ms per second. On a slow link, the three-poll window used 1,423 → 337 ms of renderer time. With only fresh traces, a separate comparison took 1,392 → 1,227 ms. Rows survived two connection resets and the next successful refresh cleared the stale status.
- **Errors service links (#139).** The table shows one request per build for service links during a manual refresh in Chromium with an emulated slow link and 4× CPU slowdown. In three trials per build, the seven requests across three warm refreshes transferred 568,807 → 29,845 bytes. Direct reads used 21.4 → 3.05 ms of collector CPU per navigation request. Clearing the service filter can require fetching the full list. The compressed app grew by 173 bytes.
- **Log downloads (#101).** Retries after five connection resets per fixture returned identical decoded bytes. In Chromium with 50 ms latency and 4× CPU slowdown, the request took 275 → 66 ms. An unpaced 1 MB base64 page took 9.14 → 18.86 ms.
- **Log search input (#105).** Chromium elapsed time through two animation frames fell from 214.70 to 30.98 ms per key. Without throttling, renderer task time fell from 40.01 to 3.88 ms per key. Neither build sent requests while typing. Data and expansion changes still rebuild the table.
- **Metric charts (#112).** With 4× CPU slowdown and 50 ms latency in Chromium, the series request took 1,085 → 138 ms. All fixed-clock responses matched after retries. Unpaced HTTP took 20.68 → 22.73 ms.
- **UI startup (#114).** The table shows median cold navigation across three fresh Chromium contexts. Cached navigation took 507 → 492 ms. Cold navigation on loopback took 555.5 → 560.5 ms. Median startup rose 0.20 ms and resident memory rose 432 KiB. A proxy that rewrites `Host` to loopback can suppress gzip.

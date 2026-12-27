# 10WH (10x Win Hunt) · Botel on bsqlite

Eleven of the first 14 merged changes cut elapsed time or CPU time by at least 10× on the workloads below. Searching 160k spans for an absent tenant saw the largest gain, from 284.89 to 0.51 ms. The same search for a common tenant took slightly longer.

## Ranked results

The hunt started at `480bbe9`. This snapshot covers PRs #101 through #114, merged through `dc5af76`. Each row compares a PR build with its parent build on the same fixture. The ratios apply to individual workloads and cannot be combined into an overall speedup.

| Rank | PR | Workload | Before | After | Win | Risk |
| ---: | --- | --- | ---: | ---: | ---: | --- |
| 1 | [#113](https://github.com/cookielab/botel/pull/113) | Search 160k spans for an absent tenant | 284.89 ms | 0.51 ms | High · 558.6× | Medium |
| 2 | [#110](https://github.com/cookielab/botel/pull/110) | Find 20 traces by an environment shared by all 40k traces | 405.53 ms | 1.43 ms | High · 283.6× | Medium |
| 3 | [#111](https://github.com/cookielab/botel/pull/111) | List eight services after restarting with 300k logs | 189.6 ms | 2.02 ms | High · 93.9× | Medium |
| 4 | [#109](https://github.com/cookielab/botel/pull/109) | Read 100 logs before a discarded 10 MB record | 81 ms | 0.95 ms | High · 85.3× | Medium |
| 5 | [#103](https://github.com/cookielab/botel/pull/103) | List 100 Sentry groups after 1,024 envelope POSTs | 309.911 ms | 4.126 ms | High · 75.1× | Low |
| 6 | [#102](https://github.com/cookielab/botel/pull/102) | Append one nested child to a 32,768-span trace | 51.596 ms | 0.884 ms | High · 58.4× | Medium |
| 7 | [#108](https://github.com/cookielab/botel/pull/108) | List 500 AI calls in one trace | 4975 ms | 165 ms | High · 30.2× | Low |
| 8 | [#107](https://github.com/cookielab/botel/pull/107) | Render 500 older AI calls for 3 s at 4× slowdown (mocked API) | 233 ms CPU | 16 ms CPU | High · 14.6× | Medium |
| 9 | [#101](https://github.com/cookielab/botel/pull/101) | Download 100 error logs at 4 Mbit/s | 219.4 ms | 15.2 ms | High · 14.4× | Medium |
| 10 | [#105](https://github.com/cookielab/botel/pull/105) | Type with 1,000 loaded logs at 4× CPU slowdown | 197.35 ms CPU/key | 16.09 ms CPU/key | High · 12.3× | Low |
| 11 | [#112](https://github.com/cookielab/botel/pull/112) | Fetch a 100-pool metric chart at 4 Mbit/s | 1049 ms | 100 ms | High · 10.5× | Medium |
| 12 | [#106](https://github.com/cookielab/botel/pull/106) | Check log attributes during maintenance at 100k logs | 47.7 ms CPU/pass | 7 ms CPU/pass | Medium · 6.8× | Medium |
| 13 | [#104](https://github.com/cookielab/botel/pull/104) | Return the largest of 500 histogram groups | 1640 ms | 263 ms | Medium · 6.2× | Low |
| 14 | [#114](https://github.com/cookielab/botel/pull/114) | Open the UI over 2 Mbit/s with 100 ms latency and 4× CPU slowdown | 3959 ms | 2171 ms | Low · 1.8× | Medium |

As in the [earlier hunt](10wh.md), a **high** win is at least 10×, **medium** is 2× to under 10× and **low** is under 2×. **Low** risk covers narrow changes with output comparisons. **Medium** covers writes, concurrency or a measured cost elsewhere. **High** would indicate unresolved behavior or deployment concerns.

## What the measurements cover

Values labeled `ms` measure elapsed time. CPU measurements cover one keypress, one maintenance pass or the full three-second rendering window. CPU and memory limits, browser throttling, paced transfers and added latency simulated constrained environments.

### Searches and listings

- **Absent tenants (#113).** Searches for a rare tenant took 352.37 → 16.67 ms and searches for a common tenant took 2.67 → 2.87 ms. All 16 HTTP comparisons matched. The query probes only the first exact attribute and falls back at 256 prefix matches.
- **Common attributes (#110).** All 1,028 HTTP pages matched, including ties, cursors and conditions on the same span. A tenant on one trace in three took 245.16 → 1.64 ms. Rare and absent tenants took 192.07 → 195.15 ms and 188.56 → 192.57 ms respectively. A partial page or a possible match beyond 32 spans triggers the original search.
- **Services (#111).** Peak resident memory fell from 428 to 27 MiB on 300k seeded logs. After a 304k-log OTLP replay and restart, listing services took 209.35 → 2.16 ms. With 10k distinct names in 10k logs, the CLI slowed from 26.17 to 31.07 ms.
- **Log pages (#109).** Peak resident memory across 30 reads fell from 188.4 to 20.8 MiB. A normal page took 1.07 → 0.88 ms. Out-of-order arrivals could still force a scan of the discarded row, taking 9.7 ms and reaching 164.7 MiB. Only visible records now count toward the byte limit.
- **Sentry groups (#103).** Successful responses matched. The ratio excludes two fixtures that previously returned HTTP 422. The new build returned 100 groups in 7.39 ms for 2,020 events and 60.58 ms for 50,020 events. An absent service still took about 43 ms at 50,020 events.
- **AI calls (#108).** The test made two requests per build for the largest sibling list. All 39 response comparisons matched. With 499 tool children, one paired run took 6,340 → 531 ms and both builds returned HTTP 200. Each recursive query now stores a trace ID per part.
- **Histogram groups (#104).** All eight fixed-clock HTTP responses matched byte for byte. Mixed ordering took 1,618 → 312 ms. When each group beat the previous one, the query still computed every percentile and took 1,602 → 1,599 ms. Peak resident memory changed by less than 1 MiB.

### Ingestion and maintenance

- **Nested spans (#102).** All 1,000 randomized requests matched full summary recomputation. At 65,536 spans the median fell from 109.537 to 0.750 ms on one CPU. Under a 128 MiB memory cap, the baseline process was killed while loading that fixture, so capped comparisons stop at 32,768 spans.
- **Log attributes (#106).** Median p99 write latency across three runs fell from 31.4 to 4.8 ms. Sparse batches still used 41.2 ms of reader CPU. The writer rechecks repairs and concurrent deletions can wait until the next sweep.

### Transfers and rendering

- **AI call rows (#107).** The mocked Chromium test kept rows stable. With live OTLP data, CPU time fell from 188 to 23 ms in one idle window and from 266 to 115 ms over 11 seconds with polling and mixed ages. When every label changed, CPU time rose 6% from 524 to 556 ms.
- **Log downloads (#101).** Retries after five connection resets per fixture returned identical decoded bytes. In Chromium with 50 ms latency and 4× CPU slowdown, the request took 275 → 66 ms. An unpaced 1 MB base64 page took 9.14 → 18.86 ms.
- **Log search input (#105).** Chromium elapsed time through two animation frames fell from 214.70 to 30.98 ms per key. Without throttling, renderer CPU time fell from 40.01 to 3.88 ms per key. Neither build sent requests while typing. Data and expansion changes still rebuild the table.
- **Metric charts (#112).** With 4× CPU slowdown and 50 ms latency in Chromium, the series request took 1,085 → 138 ms. All fixed-clock responses matched after retries. Unpaced HTTP took 20.68 → 22.73 ms.
- **UI startup (#114).** The table shows median cold navigation across three fresh Chromium contexts. Cached navigation took 507 → 492 ms. Cold navigation on loopback took 555.5 → 560.5 ms. Median startup rose 0.20 ms and resident memory rose 432 KiB. A proxy that rewrites `Host` to loopback can suppress gzip.

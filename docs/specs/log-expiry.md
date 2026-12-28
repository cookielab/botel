# Bounding the work of choosing expired logs

Keep the existing write transaction and batch limits. Read the oldest matching
logs in timestamp and ID order. Start with 128 sizes so a batch of 16 KiB bodies
can fill the 2 MiB budget without reading thousands of later rows. If more fit,
use the minimum charge per log to bound the remaining candidates.

Stop at the first log that would exceed the budget, except that the first log
always goes. Remove exactly those logs, attributes and full-text entries and
count their bytes together. Keep the same rule for size eviction.

Check ties, out-of-order arrivals, the oversized first log and concurrent writes
from a second server. Compare full drains and HTTP latency under fresh traffic
with short and large bodies, including CPU, peak memory and full-text integrity.

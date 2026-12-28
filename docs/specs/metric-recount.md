# Recounting metrics at startup

Keep the startup recount of metrics, series and points in the reader's page
cache. Scanning a large database currently brings nearly the whole file into
one reader's mapping, even if nobody sends a query. Restore that reader's
mapping before returning it to the pool, including when a scan fails.

Keep the same snapshot, correction logic, stop checks and deadlines. Compare
cold and repeated starts on an empty database and large sets of names,
series and points. Measure process RSS separately from the filesystem cache,
then check disk reads, first writes, queries and later maintenance under a
half-core and 128 MiB limit.

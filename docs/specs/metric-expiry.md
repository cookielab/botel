# Keeping the writer available during metric expiry

Expire points only once their whole ten-minute period is too old. Release
the writer between short transactions, keeping the existing 20,000 points
and 2 MiB estimates per step. Count series and metrics towards that budget
as before. Allow one oversized point to make progress.

Choose the range again in each write transaction. Delete only that range and
subtract its point and page bytes in the same transaction. Another writer can
add earlier points or continue a series between transactions. Keep the existing
series cleanup, size-based eviction limits and maintenance interval.

Compare release builds on matching OTLP databases through full cleanup.
Measure POST latency from both request start and scheduled start, delivered
points per second, elapsed time, CPU and peak memory. Include the defaults on
one CPU and check surviving values, duplicate writes and byte counts.

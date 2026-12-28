# Trace attribute key discovery

Reduce CPU time for listing keys across many traces. Count distinct values
and distinct trace IDs together when both fit in memory. Keep the separate
counts for large windows and when the engine refuses the combined query.
Change only reads, with no index or ingest work.

Rank by distinct short values, then trace count, then key. Apply the limit
last. Count each matching trace once per key across all its spans. Preserve
the trace start and root service filters, the character and byte limits,
and the existing lookups for sparse scopes and individual keys.

Compare HTTP bodies, elapsed time, server CPU and peak RSS for single-span
and repeated multi-span traces, rare services, long values and many distinct
keys or values. Verify that a failed read leaves the server usable.

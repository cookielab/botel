# Appending a child span

When a request adds only new children to one rooted trace, update the existing
summary in the same transaction without reading the whole trace. Check the first
parent by trace and span ID to prove that a root exists. Keep both names,
even when several roots tie. Match the full aggregation for times, duration,
active and failed spans, total count and page bytes.

Keep the full aggregation for mixed traces, replacements, partial inserts,
roots, missing summaries and parents that cannot prove a root. If no rows
changed, leave the summaries alone. Maintenance must still repair inconsistent
summaries. Keep the schema, indexing and ingest counts unchanged.

Compare all summary columns with a fresh aggregation after each kind of write.
Measure release builds on one CPU through OTLP, from short traces to 50,000
spans, with new traces and batches as controls.

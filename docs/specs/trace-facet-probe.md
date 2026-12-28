# Trace attribute facet planning

Choose the lookup plan without sorting the sample. With fewer than 512
matching summaries the probe sees every span count. With 512 summaries,
any sample of 512 traces with at least one span each reaches the cutoff.

Use the sample only to choose the plan. Count all matching traces, even
when a summary has a stale span count. Keep the existing service and time
filters, distinct counts, ranking and limits. Add no indexes or writes.

Compare exact responses, elapsed time, server CPU and peak RSS for full
and narrow windows, including repeated spans and missing keys.

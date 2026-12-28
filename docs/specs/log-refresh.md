# Refreshing an unchanged Logs page

Reduce transfer for a quiet Logs tab. Run the usual guards, moving lookback,
database read, JSON encoding and gzip negotiation on every GET. Compare the
whole page, including its cursor and whether there are older rows.

Only the first page of `/api/logs` opts in with `X-Botel-Log-Page: new`.
Return a digest of the host, raw query and selected response bytes. A tab
that still holds that decoded page may send the digest instead. On a match
return 204 with the same digest. Keep these responses private and out of
HTTP caches. Skip validation for cookies, authorization and responses over
16,000,000 bytes. Keep all other clients and pages working as before.

A match clears stale status and restarts the usual wait. Check changed
metadata, late arrivals, expiry, filters, pagination and interrupted reads.
Measure quiet and active pages over a slow link, including collector CPU.

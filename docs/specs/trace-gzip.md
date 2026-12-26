# Large trace transfers

Speed up GET `/api/traces/{trace_id}` on a 4 Mbit/s link. Let the query
worker use Blood's level 1 gzip on successful JSON replies from 64 KiB
through the ordinary worker read budget of 16,000,000 bytes. Keep the
existing read and response limits. Leave smaller and larger replies,
errors and other routes alone.

Vary eligible replies by Accept-Encoding. Respect weights and exclusions.
Prefer identity on loopback URLs when allowed. Workers have the requested
host as a hint and cannot see the peer address.

Compare decoded bytes, CPU, peak memory and unpaced latency against
identity. Use 5,000 spans with repeated SQL, then vary tables and IDs
per span. Check 10 spans and recover from five interrupted 20,000-span
downloads with a complete retry.

# Checking trace summaries while ingest runs

At startup and on later passes, check summaries without holding the only writer.
Choose the same range of 5,000 spans and compare whole traces, including the last
one, in one snapshot on a pooled reader. Keep the reader wait and result limits.
As on the maintenance writer, a statement may outlast the request deadline.
Use the SQLite page cache for the scan so successive passes do not leave the
same trace mapped by every reader. Restore the mapping limit and return the
reader before taking the writer, and only take it for mismatches.
Rebuild from current spans in a write transaction so a concurrent append or
deletion wins. Advance the cursor only after success.

Check that a healthy pass can run while the writer is busy, a large incorrect
summary is repaired, and a request borrowing the same reader gets its deadline.
Compare the first and subsequent log writes on small and large traces, including
recurring passes, and check persisted counts and shutdown.

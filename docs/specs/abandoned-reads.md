# Abandoned HTTP reads

Skip a queued database GET when the HTTP reactor has discarded that request
because the peer left or the socket failed. Keep the job until its worker
releases it. A normal reply, a shutdown or a late notification for another
request must not cancel a read. Always process accepted telemetry as before.

Leave running statements alone. Installing a cancellation signal on every
reader made completed trace and log counts substantially more expensive.
Compare response bytes, CPU, throughput and peak memory with and without a
queue, including dropped clients while all four workers are busy.

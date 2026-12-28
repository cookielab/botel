# SQLite connection ownership

Keep each open database in one allocation. Pool transfers and statement
execution should move only the small connection handle. Close cached
statements before closing the database, including on setup failure and
when replacing a poisoned connection.

Preserve reader and writer access, deadlines, result limits, transaction
rollback and pool contention behavior. Leave the engine and its layout
limits unchanged.

Compare checkout, point queries and inserts with the original adapter.
Check ingestion, search, retention, integrity and HTTP reads under a CPU
limit, including slow and disconnected clients. Report memory costs and
any losses separately from the isolated timings.

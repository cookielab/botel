import { statSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { expect, test } from "vitest"
import { measureHealth, startBotel, temporaryDatabase } from "./botel.ts"

const WEEK = 7 * 24 * 3_600_000

const postLog = (url: string, body: string, time = Date.now()) =>
	fetch(`${url}/v1/logs`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: `${time}000000`, body: { stringValue: body } }] }] }] }),
	})

/** Creates the database with a server, then changes it while no server runs. */
const prepare = async (sql: string) => {
	const database = temporaryDatabase()
	const { url, stop } = await startBotel(database)
	expect((await postLog(url, "kept")).status).toBe(200)
	await stop()
	const fixture = new DatabaseSync(database, { timeout: 5_000 })
	fixture.exec(sql)
	fixture.close()
	return database
}

/** `count` finished traces of one span with an attribute and a log each, which started at `start` and later. */
const traces = (count: number, start: number) => `
	CREATE TEMP TABLE n AS WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count}) SELECT i, ${start} + i AS t FROM n;
	INSERT INTO spans SELECT 'old-' || i, 's', NULL, 'large-fixture', NULL, 'op ' || i, NULL, t, t + 1, 1, 'ok', printf('{"blob":"%0512d"}', i), '{}', '[]', 0 FROM n;
	INSERT INTO span_attributes SELECT 'old-' || i, 's', 'ai.prompt', 'prompt ' || i FROM n;
	INSERT INTO trace_summaries SELECT 'old-' || i, 'large-fixture', 'op', t, t + 1, 0, 1, 1, 0, 0 FROM n;
	INSERT INTO logs SELECT NULL, NULL, NULL, 'large-fixture', NULL, 'INFO', t, 'old body ' || i, '{}', '{}', 0 FROM n;
`

const count = (database: string, sql: string) => {
	const probe = new DatabaseSync(database, { readOnly: true, timeout: 5_000 })
	try {
		return Object.values(probe.prepare(sql).get()!)[0] as number
	} finally {
		probe.close()
	}
}

test("configured size retention evicts oldest logs first", async () => {
	const database = temporaryDatabase()
	const { url } = await startBotel(database, {
		BOTEL_OTEL_MAX_DB_SIZE_MB: "3",
		BOTEL_OTEL_RETENTION_LOG_BATCH: "2",
		BOTEL_OTEL_RETENTION_INTERVAL_SECONDS: "1",
	})
	const base = Date.now()
	for (let index = 0; index < 10; index++) {
		expect((await postLog(url, `retention-${index}-${String(index).repeat(300_000)}`, base + index)).status).toBe(200)
	}
	await expect.poll(() => count(database, "SELECT count(*) FROM logs"), { timeout: 6_000 }).toBeLessThan(10)
	expect(count(database, "SELECT count(*) FROM logs WHERE body LIKE 'retention-0-%'")).toBe(0)
	expect(count(database, "SELECT count(*) FROM logs WHERE body LIKE 'retention-9-%'")).toBe(1)
}, 20_000)

test("the write-ahead log stays short while clients write and read without a pause, and the database shrinks to its limit after that", async () => {
	const database = temporaryDatabase()
	const { url } = await startBotel(database, { BOTEL_OTEL_MAX_DB_SIZE_MB: "10", BOTEL_OTEL_RETENTION_INTERVAL_SECONDS: "1" })
	const end = Date.now() + 8_000
	const words = () => Array.from({ length: 300 }, () => `w${Math.floor(Math.random() * 9999)}`).join(" ")
	const repeat = async (request: () => Promise<Response>) => {
		while (Date.now() < end) {
			const response = await request()
			expect(response.status).toBe(200)
			await response.arrayBuffer()
		}
	}
	const write = () => {
		const log = { timeUnixNano: `${Date.now()}000000`, body: { stringValue: words() } }
		return fetch(`${url}/v1/logs`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: Array(30).fill(log) }] }] }),
		})
	}
	const read = () => fetch(`${url}/api/logs/stats?groupBy=attr.a&agg=count`)
	await Promise.all([write, write, write, read, read, read, read].map(repeat))
	const megabytes = (path: string) => statSync(path).size / 1024 / 1024
	expect(megabytes(`${database}-wal`)).toBeLessThan(100)
	// Clients without a pause write faster than Botel deletes, so how large it gets until here depends on the machine.
	await expect.poll(() => megabytes(database), { timeout: 15_000 }).toBeLessThan(15)
}, 30_000)

test("large retained schema maintenance cannot block health", async () => {
	// Back to version 2, so that the next start has to build the indexes.
	const database = await prepare(`
		BEGIN;
		DROP TABLE span_operation_fts; DROP TABLE span_attr_fts; DROP TABLE log_body_fts;
		DROP TRIGGER span_operation_fts_delete; DROP TRIGGER span_attr_fts_delete; DROP TRIGGER log_body_fts_delete;
		DROP INDEX idx_trace_summaries_ended_at; DROP INDEX idx_spans_time; DROP INDEX idx_spans_errors; DROP INDEX idx_span_attributes_key_value;
		DROP INDEX idx_logs_severity_nocase_time; DROP INDEX idx_log_attributes_key_value;
		DROP INDEX idx_spans_ai_calls; DROP INDEX idx_spans_ai_parents; DROP INDEX idx_span_attributes_ai_start; DROP INDEX idx_span_attributes_ai_answer;
		${traces(50_000, Date.now() - 3_600_000)}
		DROP INDEX idx_trace_summaries_pages; DROP INDEX idx_logs_pages; DROP INDEX idx_error_events_pages;
		ALTER TABLE spans DROP COLUMN page_bytes; ALTER TABLE trace_summaries DROP COLUMN page_bytes; ALTER TABLE logs DROP COLUMN page_bytes; ALTER TABLE error_events DROP COLUMN page_bytes; ALTER TABLE error_events DROP COLUMN page_origin;
		PRAGMA user_version = 2;
		COMMIT
	`)
	const { url } = await startBotel(database)
	const ready = { done: false }
	const services = fetch(`${url}/api/services`).then((response) => {
		ready.done = true
		return response.json()
	})
	const times = await measureHealth(url, () => !ready.done)
	expect(times.length).toBeGreaterThan(20)
	expect(Math.max(...times)).toBeLessThan(250)
	expect(await services).toEqual({ data: ["large-fixture", "unknown"] })
	expect(count(database, "SELECT count(*) FROM log_body_fts WHERE log_body_fts MATCH 'old'")).toBe(50_000)
	expect(count(database, "SELECT count(*) FROM log_body_fts WHERE log_body_fts MATCH 'kept'")).toBe(1)
}, 30_000)

test("ingest and health work while maintenance deletes a large backlog", async () => {
	const database = await prepare(`
		BEGIN;
		${traces(5_000, Date.now() - 2 * WEEK)}
		INSERT INTO span_operation_fts(span_operation_fts) VALUES ('rebuild');
		INSERT INTO span_attr_fts(rowid, value) SELECT rowid, value FROM span_attributes;
		INSERT INTO log_body_fts(log_body_fts) VALUES ('rebuild');
		COMMIT
	`)
	const { url, output } = await startBotel(database)
	const old = () => count(database, "SELECT (SELECT count(*) FROM spans) + (SELECT count(*) FROM logs WHERE body LIKE 'old%')")
	const backlog = { done: false }
	const health = measureHealth(url, () => !backlog.done)
	const statuses: Array<number> = []
	while (old() > 0) statuses.push((await postLog(url, "new")).status)
	backlog.done = true
	expect(Math.max(...await health)).toBeLessThan(250)
	expect(statuses.length).toBeGreaterThan(10)
	expect(new Set(statuses)).toEqual(new Set([200]))
	expect(count(database, "SELECT count(*) FROM logs")).toBe(statuses.length + 1)
	expect(output.stderr).not.toContain("maintenance failed")
}, 60_000)

test("maintenance that finds the database locked is logged and tried again", async () => {
	const database = temporaryDatabase()
	const { url, output } = await startBotel(database, { BOTEL_OTEL_RETENTION_INTERVAL_SECONDS: "1" })
	expect((await postLog(url, "kept")).status).toBe(200)
	const locker = new DatabaseSync(database, { timeout: 5_000 })
	locker.exec(`BEGIN IMMEDIATE; INSERT INTO logs VALUES (NULL, NULL, NULL, 'api', NULL, 'INFO', 1, 'expired', '{}', '{}', 0)`)
	// It waits 5 s for the lock.
	await expect.poll(() => output.stderr, { timeout: 10_000 }).toContain("maintenance failed and will be tried again")
	locker.exec("INSERT INTO log_body_fts(rowid, body) SELECT id, body FROM logs WHERE body = 'expired'; COMMIT")
	locker.close()
	await expect.poll(() => count(database, "SELECT count(*) FROM logs WHERE body = 'expired'"), { timeout: 5_000 }).toBe(0)
	expect((await postLog(url, "after")).status).toBe(200)
}, 30_000)

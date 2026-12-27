import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as sleep } from "node:timers/promises"
import { describe, expect, test } from "vitest"
import { runToExit, spawnServer, startBotel, temporaryDatabase } from "./botel.ts"

const store = async ({ post }: Awaited<ReturnType<typeof startBotel>>, traceId: string) => {
	const response = await post(JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [{ traceId, spanId: "s", startTimeUnixNano: `${Date.now()}000000` }] }] }] }))
	expect(response.status).toBe(200)
}

/** Stores a trace with a new server, and returns every trace in the database. */
const tracesAfterNextStart = async (database: string) => {
	const server = await startBotel(database)
	await store(server, "next")
	expect(await server.stop()).toBe(0)
	const probe = new DatabaseSync(database, { readOnly: true, timeout: 5_000 })
	const traces = probe.prepare("SELECT trace_id FROM spans ORDER BY 1").all().map((row) => row["trace_id"])
	expect(probe.prepare("PRAGMA user_version").get()).toEqual({ user_version: 12 })
	expect(probe.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" })
	probe.close()
	return traces
}

const newDatabase = async () => ({ database: temporaryDatabase(), stored: [] as Array<string> })

/** What two servers could leave behind before 1.8b: all tables and indexes, but the version of an older Botel. */
const databaseSetBack = async () => {
	const database = temporaryDatabase()
	const server = await startBotel(database)
	await store(server, "before")
	await server.stop()
	const fixture = new DatabaseSync(database, { timeout: 5_000 })
	// Those servers knew nothing of versions 11 and 12, which can only be added once.
	fixture.exec("DROP INDEX idx_trace_summaries_pages; DROP INDEX idx_logs_pages; DROP INDEX idx_error_events_pages")
	for (const table of ["spans", "trace_summaries", "logs", "error_events"]) fixture.exec(`ALTER TABLE ${table} DROP COLUMN page_bytes`)
	fixture.exec("ALTER TABLE error_events DROP COLUMN page_origin")
	fixture.exec("PRAGMA user_version = 2")
	fixture.close()
	return { database, stored: ["before"] }
}

/** Runs `round` for 0 to `count - 1`, four at a time. */
const repeat = async (count: number, round: (index: number) => Promise<void>) => {
	const indexes = Array.from({ length: count }, (_, index) => index).values()
	await Promise.all(Array.from({ length: 4 }, async () => {
		for (const index of indexes) await round(index)
	}))
}

describe.each([["new", newDatabase], ["old", databaseSetBack]])("%s database", (_name, prepare) => {
	test("two servers that open it at the same moment both store", async () => {
		await repeat(12, async () => {
			const { database, stored } = await prepare()
			const servers = await Promise.all([startBotel(database), startBotel(database)])
			await Promise.all(servers.map((server, index) => store(server, `during-${index}`)))
			for (const server of servers) await server.stop()
			expect(await tracesAfterNextStart(database)).toEqual([...stored, "during-0", "during-1", "next"])
		})
	}, 60_000)

	test("the next start recovers when a server is killed while it sets it up", async () => {
		await repeat(48, async (index) => {
			const { database, stored } = await prepare()
			const { child, exited } = spawnServer(database)
			await sleep(index)
			child.kill("SIGKILL")
			await exited
			expect(await tracesAfterNextStart(database)).toEqual([...stored, "next"])
		})
	}, 60_000)
})

test("a server waits for another one that is creating the database", async () => {
	const database = temporaryDatabase()
	mkdirSync(dirname(database))
	const other = new DatabaseSync(database, { timeout: 5_000 })
	// Not in write-ahead mode yet, and about to write.
	other.exec("PRAGMA user_version = 1; PRAGMA user_version = 0; BEGIN IMMEDIATE")
	const server = await startBotel(database)
	const storing = store(server, "waited")
	await sleep(300)
	other.exec("ROLLBACK")
	other.close()
	await storing
	expect(await server.stop()).toBe(0)
	expect(await tracesAfterNextStart(database)).toEqual(["next", "waited"])
}, 20_000)

/** The start of a journal that a killed program left, whose database had `pages` before. Botel's own takes 64 KiB, and SQLite's 512 bytes. */
const journal = (pages: number, size = 512) => {
	const header = Buffer.alloc(size)
	header.set([0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7])
	// As many records follow, one for each page.
	header.writeUInt32BE(pages, 8)
	header.writeUInt32BE(pages, 16)
	header.writeUInt32BE(size, 20)
	header.writeUInt32BE(4096, 24)
	return header
}

const firstPage = (script: string) => {
	const path = temporaryDatabase()
	mkdirSync(dirname(path))
	const database = new DatabaseSync(path, { timeout: 5_000 })
	database.exec(script)
	database.close()
	return readFileSync(path).subarray(0, 4096)
}

const blank = () => firstPage("PRAGMA user_version = 1; PRAGMA user_version = 0")

/** A journal that brings `page` back. In it, the page has its number before it and a checksum behind it. */
const journalOf = (page: Buffer, size = 512) => Buffer.concat([journal(1, size), Buffer.from([0, 0, 0, 1]), page, Buffer.alloc(4)])

const writeDatabase = (content: Buffer, left?: Buffer) => {
	const database = temporaryDatabase()
	mkdirSync(dirname(database))
	writeFileSync(database, content)
	if (left) writeFileSync(`${database}-journal`, left)
	return database
}

test("the next start recovers when a server was killed at its first or second write", async () => {
	// A kill at a random moment rarely hits one of them.
	for (const left of [journal(0, 65536), journalOf(blank(), 65536), journal(0), journalOf(blank())]) {
		expect(await tracesAfterNextStart(writeDatabase(blank(), left))).toEqual(["next"])
	}
}, 20_000)

test("another program's database is refused and not changed, also after its program was killed", async () => {
	const view = firstPage("CREATE VIEW notes AS SELECT 1")
	const cases = [
		{ content: view, left: undefined, reason: "it is not a Botel database" },
		{ content: view, left: journal(0), reason: "attempt to write a readonly database" },
		{ content: view, left: journal(0, 65536), reason: "attempt to write a readonly database" },
		{ content: blank(), left: journalOf(view, 65536), reason: "attempt to write a readonly database" },
		{ content: blank(), left: journalOf(view), reason: "attempt to write a readonly database" },
		{ content: blank(), left: journal(2), reason: "file is not a database" },
	]
	for (const { content, left, reason } of cases) {
		const database = writeDatabase(content, left)
		const { code, stderr } = await runToExit(database)
		expect(code).toBe(1)
		expect(stderr).toContain(reason)
		expect(readFileSync(database).equals(content)).toBe(true)
		expect(existsSync(`${database}-journal`) ? readFileSync(`${database}-journal`) : undefined).toEqual(left)
	}
}, 20_000)

import { Agent, get } from "node:http"
import { DatabaseSync } from "node:sqlite"
import { Effect } from "effect"
import { expect, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"

/** Milliseconds each health answer took on one connection of its own, sent one after another while `busy` runs. */
const measureHealth = async (url: string, busy: () => boolean) => {
	const agent = new Agent({ keepAlive: true, maxSockets: 1 })
	const times: Array<number> = []
	while (busy()) {
		const startedAt = performance.now()
		await new Promise<void>((answered, failed) => {
			get(`${url}/api/health`, { agent }, (response) => {
				expect(response.statusCode).toBe(200)
				response.resume().on("end", answered)
			}).on("error", failed)
		})
		// An answer counts only if the other work was still running when it came.
		if (busy()) times.push(performance.now() - startedAt)
	}
	agent.destroy()
	return times
}

const settled = (promise: Promise<unknown>) => {
	const state = { done: false }
	void promise.finally(() => (state.done = true)).catch(() => {})
	return state
}

const ingest = (post: (body: string) => Promise<Response>, traceId: string) =>
	post(JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [{ traceId, spanId: "s", startTimeUnixNano: `${Date.now()}000000` }] }] }] }))

test("health responds while ingest readiness waits for a write lock", async () => {
	const database = temporaryDatabase()
	const first = await startBotel(database)
	expect((await ingest(first.post, "before")).status).toBe(200)
	await first.stop()

	const locker = new DatabaseSync(database)
	locker.exec("BEGIN IMMEDIATE")
	const startedAt = performance.now()
	const { url, api, post } = await startBotel(database)
	const writing = ingest(post, "during")
	const write = settled(writing)

	const until = performance.now() + 1_000
	const times = await measureHealth(url, () => !write.done && performance.now() < until)
	expect(performance.now() - startedAt).toBeLessThan(2_000)
	expect(times.length).toBeGreaterThan(20)
	expect(Math.max(...times)).toBeLessThan(250)
	// Readers don't need the lock.
	expect((await Effect.runPromise(api.trace({ params: { traceId: "before" } }))).data.spanCount).toBe(1)
	expect(write.done).toBe(false)

	locker.exec("ROLLBACK")
	locker.close()
	expect(await (await writing).json()).toEqual({ insertedSpans: 1 })
}, 20_000)

test("an expensive retained-database query cannot block health", async () => {
	const database = temporaryDatabase()
	const first = await startBotel(database)
	expect((await ingest(first.post, "small")).status).toBe(200)
	await first.stop()

	const fixture = new DatabaseSync(database)
	fixture.exec(`
		WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100000)
		INSERT INTO spans SELECT 'large', 'span-' || i, NULL, 'query-pressure', NULL, 'op', NULL, i, i + 1, 1, 'ok', '{"a":"b"}', '{}', '[]' FROM n
	`)
	fixture.close()

	const { url } = await startBotel(database)
	const querying = fetch(`${url}/api/traces/large`)
	const query = settled(querying)
	const times = await measureHealth(url, () => !query.done)
	expect(times.length).toBeGreaterThan(20)
	expect(Math.max(...times)).toBeLessThan(250)
	const answer = await (await querying).json() as { data: { spanCount: number } }
	expect(answer.data.spanCount).toBe(100_000)
}, 30_000)

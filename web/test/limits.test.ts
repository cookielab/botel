import { once } from "node:events"
import { connect } from "node:net"
import { expect, onTestFinished, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"

const now = () => `${Date.now()}000000`
const log = JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: now(), body: { stringValue: "small" } }] }] }] })
const send = (url: string, path: string, body: string) => fetch(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body })

/** Sends only the head of a request and a byte of its body. */
const begin = async (url: string, path: string, length: string) => {
	const socket = connect(Number(new URL(url).port), "127.0.0.1")
	onTestFinished(() => void socket.destroy())
	await once(socket, "connect")
	socket.write(`POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${length}\r\n\r\n{`)
	return socket
}

test("bodies that never end leave room for others, and one of an absurd length is refused", async () => {
	const { url } = await startBotel(temporaryDatabase())
	await Promise.all([1, 2, 3, 4].map(() => begin(url, "/v1/traces", `${32 * 1024 * 1024}`)))
	const refused = await send(url, "/v1/traces", `{"x":"${"x".repeat(2_000_000)}"}`)
	expect([refused.status, refused.headers.get("retry-after"), await refused.json()]).toEqual([503, "1", { error: "the server is receiving too much at once" }])
	expect((await send(url, "/v1/logs", log)).status).toBe(200)

	const [answer] = await once((await begin(url, "/nope", "18446744073709551615")).setEncoding("utf8"), "data")
	expect(answer).toMatch(/^HTTP\/1\.1 4\d\d /)
	expect((await fetch(`${url}/api/services`)).status).toBe(200)
})

test("queries are answered while telemetry waits for its turn", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const logs = JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: Array.from({ length: 40_000 }, () => ({ timeUnixNano: now(), body: { stringValue: "one of many" } })) }] }] })
	let stored = 0
	const requests = Array.from({ length: 8 }, () => send(url, "/v1/logs", logs).then(({ status }) => void (status === 200 && stored++)))
	// The first is stored and the others wait.
	await expect.poll(() => stored, { interval: 5, timeout: 10_000 }).toBeGreaterThan(0)
	const before = stored
	for (let i = 0; i < 5; i++) expect((await fetch(`${url}/api/services`)).status).toBe(200)
	expect(stored).toBeLessThanOrEqual(before + 1)
	await Promise.all(requests)
}, 60_000)

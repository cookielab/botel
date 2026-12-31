import { once } from "node:events"
import { connect } from "node:net"
import { DatabaseSync } from "node:sqlite"
import { gzipSync } from "node:zlib"
import { OTLPLogExporter as JsonLogExporter } from "@opentelemetry/exporter-logs-otlp-http"
import { OTLPLogExporter as ProtobufLogExporter } from "@opentelemetry/exporter-logs-otlp-proto"
import { OTLPTraceExporter as JsonTraceExporter } from "@opentelemetry/exporter-trace-otlp-http"
import { OTLPTraceExporter as ProtobufTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto"
import { BatchLogRecordProcessor, LoggerProvider } from "@opentelemetry/sdk-logs"
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace"
import { expect, onTestFinished, test, vi } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"

const log = JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: `${Date.now()}000000`, body: { stringValue: "small" } }] }] }] })
const zip = (text: string) => gzipSync(text)

const send = async (url: string, body: Uint8Array<ArrayBuffer>, encoding = "gzip") => {
	const response = await fetch(`${url}/v1/logs`, { method: "POST", headers: { "content-type": "application/json", "content-encoding": encoding }, body })
	const { error } = (await response.json()) as { error?: string }
	return error === undefined ? response.status : [response.status, error, response.headers.get("accept-encoding")]
}

const count = (database: string, table: "spans" | "logs") => {
	const probe = new DatabaseSync(database, { readOnly: true })
	const row = probe.prepare(`SELECT count(*) AS count FROM ${table}`).get()
	probe.close()
	return row!.count
}

test("the OpenTelemetry exporters may compress what they send", async () => {
	vi.stubEnv("OTEL_EXPORTER_OTLP_COMPRESSION", "gzip")
	onTestFinished(() => void vi.unstubAllEnvs())
	const database = temporaryDatabase()
	const { url } = await startBotel(database)
	for (const [Traces, Logs] of [[JsonTraceExporter, JsonLogExporter], [ProtobufTraceExporter, ProtobufLogExporter]] as const) {
		const spans = new TracerProvider({ spanProcessors: [new BatchSpanProcessor({ exporter: new Traces({ url: `${url}/v1/traces` }) })] })
		const logs = new LoggerProvider({ processors: [new BatchLogRecordProcessor({ exporter: new Logs({ url: `${url}/v1/logs` }) })] })
		spans.getTracer("test").startSpan("compressed").end()
		logs.getLogger("test").emit({ body: "compressed" })
		await Promise.all([spans.shutdown(), logs.shutdown()])
	}
	expect([count(database, "spans"), count(database, "logs")]).toEqual([2, 2])
})

test("a gzip body is stored if it is whole and its content is not too large", async () => {
	const database = temporaryDatabase()
	const { url, output } = await startBotel(database)
	const whole = zip(log)
	const wrong = Buffer.from(whole)
	wrong[20]! ^= 0xff
	const lying = zip(`${" ".repeat(2_000_000)}${log}`)
	lying.writeUInt32LE(10, lying.length - 4)

	// Several members are one body, and zeros after it are padding.
	for (const body of [whole, Buffer.concat([zip(log.slice(0, 40)), zip(log.slice(40))]), Buffer.concat([whole, Buffer.alloc(100)]), zip(`${" ".repeat(20_000_000)}${log}`)]) {
		expect(await send(url, body)).toBe(200)
	}
	expect([await send(url, Buffer.from(log), "identity"), await send(url, whole, "GZIP")]).toEqual([200, 200])

	const invalid = [400, expect.stringMatching(/^invalid gzip body: /), null]
	for (const body of [whole.subarray(0, -5), whole.subarray(0, 5), wrong, Buffer.concat([whole, Buffer.from("more")]), Buffer.from(log)]) {
		expect(await send(url, body)).toEqual(invalid)
	}
	for (const empty of [Buffer.alloc(0), zip("")]) expect(await send(url, empty)).toEqual([400, expect.stringContaining("invalid OTLP JSON"), null])
	expect(await send(url, zip(" ".repeat(40_000_000)))).toEqual([413, "the gzip body unpacks to over 32 MB", null])
	expect(await send(url, lying)).toEqual([413, "the gzip body unpacks to over 1 MB, but its last four bytes say less", null])
	expect(await send(url, whole, "br")).toEqual([415, "the body is compressed with br, and only gzip is supported", "gzip"])
	expect(output.stderr).toContain("refused telemetry: the body is compressed with br")
	// The terminal of the server must not obey it. These are the two bytes of U+009B.
	expect(await send(url, whole, "\u00c2\u009b2j")).toContain(415)
	expect(output.stderr).toContain("the body is compressed with \\u{009b}2j")
	expect(count(database, "logs")).toBe(6)
}, 20_000)

test("a gzip body needs room for what it unpacks to", async () => {
	const { url } = await startBotel(temporaryDatabase())
	const sockets = await Promise.all([1, 2, 3, 4].map(async () => {
		const socket = connect(Number(new URL(url).port), "127.0.0.1")
		onTestFinished(() => void socket.destroy())
		await once(socket, "connect")
		socket.write(`POST /v1/logs HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 31000000\r\n\r\n{`)
		return socket
	}))
	const large = zip(`${" ".repeat(20_000_000)}${log}`)
	await expect.poll(() => send(url, large)).toEqual([503, "the server is receiving too much at once", null])
	expect(await send(url, zip(log))).toBe(200)
	sockets[0]!.destroy()
	await expect.poll(() => send(url, large)).toBe(200)
	// It gives its room back.
	for (let i = 0; i < 5; i++) expect(await send(url, large)).toBe(200)
}, 20_000)

import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { OpenTelemetry } from "@ai-sdk/otel"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace"
import xterm from "@xterm/headless"
import { generateText, jsonSchema, stepCountIs, tool } from "ai"
import { MockLanguageModelV4 } from "ai/test"
import { describe, expect, onTestFinished, test } from "vitest"
import { binary, environment, freePort, runBotel, temporaryDatabase } from "./botel.ts"

const TOKYO_NIGHT_SELECTED = 0x283457

/** A state directory and a port of its own. Its daemon is stopped after the test. */
const setUp = async () => {
	const database = temporaryDatabase()
	const url = `http://127.0.0.1:${await freePort()}`
	const settings = { BOTEL_OTEL_BASE_URL: url, TERM: "xterm-256color", COLORTERM: "truecolor", NO_COLOR: "" }
	onTestFinished(async () => {
		await runBotel(["stop"], database, settings)
	})
	const run = (command: string) => runBotel([command], database, settings)
	/** Stores one trace of 1 s for each name, the first one as the newest. */
	const store = async (service: string, names: ReadonlyArray<string>) => {
		const spans = names.map((name, i) => {
			const start = BigInt(Date.now() - 2_000 - i * 1_000) * 1_000_000n
			const id = `${service}-${i}`
			return { traceId: id, spanId: id, name, startTimeUnixNano: `${start}`, endTimeUnixNano: `${start + 1_000_000_000n}`, status: { code: name.startsWith("fail") ? 2 : 1 } }
		})
		const body = JSON.stringify({ resourceSpans: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] }, scopeSpans: [{ spans }] }] })
		expect((await fetch(`${url}/v1/traces`, { method: "POST", headers: { "content-type": "application/json" }, body })).status).toBe(200)
	}
	return { database, settings, run, store }
}

/** Runs a shell script in a pseudo-terminal, behind an emulator that shows its screen and answers its questions. */
const openTerminal = (script: string, database: string, settings: Record<string, string>) => {
	const terminal = new xterm.Terminal({ cols: 100, rows: 16, allowProposedApi: true })
	// With a limit of 1 byte for core dumps, Linux makes none. With 0 it still gives them to a program such as systemd-coredump, and
	// a crashed process stays until that has read all its memory.
	const child = spawn("script", ["-qfec", `stty cols 100 rows 16; prlimit --pid $$ --core=1; ${script}`, "/dev/null"], {
		env: { ...environment(database, settings), SHELL: "/bin/bash" },
		stdio: ["pipe", "pipe", "inherit"],
	})
	onTestFinished(() => {
		child.kill("SIGKILL")
	})
	let output = ""
	child.stdout.on("data", (bytes: Buffer) => {
		output += bytes.toString("latin1")
		terminal.write(bytes)
	})
	// Answers can come after the program has ended.
	child.stdin.on("error", () => {})
	terminal.onData((answer) => child.stdin.write(answer))
	const lines = () => {
		const { active } = terminal.buffer
		return Array.from({ length: terminal.rows }, (_, y) => active.getLine(active.viewportY + y)!.translateToString(true))
	}
	return {
		press: (keys: string) => child.stdin.write(keys),
		shows: (text: string | RegExp) => expect.poll(() => lines().join("\n"), { timeout: 15_000 }).toMatch(text),
		lines,
		/** The text of the row with the background of the selection. */
		selected: () => {
			const { active } = terminal.buffer
			for (let y = 0; y < terminal.rows; y++) {
				const line = active.getLine(active.viewportY + y)!
				if (line.getCell(2)!.getBgColor() === TOKYO_NIGHT_SELECTED) return line.translateToString(true).trim()
			}
			return null
		},
		/** Checks that nothing is left of what the interface switched on. */
		isRestored: () => {
			expect(terminal.buffer.active.type).toBe("normal")
			expect(terminal.modes).toMatchObject({ bracketedPasteMode: false, mouseTrackingMode: "none", sendFocusMode: false })
			expect(output.lastIndexOf("\x1b[?25h")).toBeGreaterThan(output.lastIndexOf("\x1b[?25l"))
		},
	}
}

/** Runs the interface between two looks at the settings of the terminal. */
const betweenLooks = `stty -g; sh -c 'echo $$ >"$BOTEL_RUNTIME_DIR.pid"; exec ${binary}'; echo "ended with $?"; stty -g`

describe("terminal interface", () => {
	test("starts the daemon, moves, filters, switches the theme and quits, and leaves the terminal as it was", async () => {
		const { database, settings, run, store } = await setUp()
		const { press, shows, selected, lines, isRestored } = openTerminal(betweenLooks, database, settings)
		await shows("No services reporting yet")
		expect(JSON.parse((await run("status")).stdout)).toMatchObject({ running: true, managed: true })

		// Nobody named a service, so the first one with data is shown.
		await store("blog", ["GET /posts"])
		await store("shop", ["GET /orders", "fail to pay", "\x1b[2J日本語"])
		press("r")
		await shows("GET /posts")
		await shows("2 services")
		press("]")
		await shows(/TRACES 3 +2 services/)
		expect(lines()[5]).toMatch(/^ · 日本語 .* 1s +1sp +\d+s ├/)
		await expect.poll(selected).toMatch(/^· GET \/orders/)
		press("j")
		await expect.poll(selected).toMatch(/^! fail to pay/)
		press("/:error")
		await shows("TRACES 1/3 · filter: :error")
		press("\x1b")
		await shows(/TRACES 3 /)
		press("t")
		await shows("Theme: Catppuccin Mocha")
		expect(selected()).toBeNull()

		press("q")
		await shows("ended with 0")
		isRestored()
		const [before] = lines()
		expect(before).toMatch(/^[\da-f:]+$/)
		// The shell writes it after the status.
		await expect.poll(() => lines()[2]).toBe(before)
		// The daemon goes on.
		expect(JSON.parse((await run("status")).stdout)).toMatchObject({ running: true, managed: true })
	}, 60_000)

	test.for([
		{ end: "Ctrl-C", status: 0 },
		{ end: "SIGTERM", status: 143 },
		{ end: "SIGHUP", status: 129 },
		// What a crash ends with.
		{ end: "SIGSEGV", status: 139 },
	] as const)("$end leaves the terminal as it was", { timeout: 60_000 }, async ({ end, status }) => {
		const { database, settings } = await setUp()
		const { press, shows, lines, isRestored } = openTerminal(betweenLooks, database, settings)
		await shows("No services reporting yet")
		if (end === "Ctrl-C") press("\x03")
		else process.kill(Number(readFileSync(`${dirname(database)}.pid`, "utf8")), end)
		await shows(`ended with ${status}`)
		await expect.poll(() => lines().filter((line) => /^[\da-f]+:[\da-f:]+$/.test(line)).length).toBe(2)
		isRestored()
		const [before, after] = lines().filter((line) => /^[\da-f]+:[\da-f:]+$/.test(line))
		expect(after).toBe(before)
	})

	test("Ctrl-Z gives the terminal back to the shell until fg", async () => {
		const { database, settings } = await setUp()
		const { press, shows, isRestored } = openTerminal("PS1='$ ' exec bash --norc --noprofile -i", database, settings)
		await shows(/^\$ /)
		// The shell switches this on for its own line.
		press("bind 'set enable-bracketed-paste off'\r")
		press(`${binary}\r`)
		await shows("No services reporting yet")
		press("\x1a")
		await shows("Stopped")
		isRestored()
		press("echo shell $((6 * 7))\r")
		await shows("shell 42")
		press("fg\r")
		await shows("No services reporting yet")
		press("?")
		await shows("move selection")
		press("?q")
		await shows("shell 42")
		isRestored()
	}, 60_000)

	test("opens with the last service and theme, unless the environment names a service", async () => {
		const { database, settings, run, store } = await setUp()
		await run("start")
		await store("shop", ["GET /orders"])
		await store("blog", ["GET /posts"])
		const first = openTerminal(binary, database, settings)
		await first.shows("GET /posts")
		first.press("]t")
		await first.shows("GET /orders")
		first.press("q")
		await expect.poll(() => existsSync(join(dirname(database), "last-theme.txt")) && readFileSync(join(dirname(database), "last-theme.txt"), "utf8")).toBe("catppuccin")

		const second = openTerminal(binary, database, settings)
		await second.shows("GET /orders")
		// The help scrolls on a screen this low.
		second.press("?jjj")
		await second.shows("Catppuccin Mocha")
		const third = openTerminal(binary, database, { ...settings, BOTEL_OTEL_SERVICE_NAME: "blog" })
		await third.shows("GET /posts")
	}, 60_000)

	test("goes from the list to a span and to the logs, filters by an attribute, and copies and opens what is selected", async () => {
		const { database, settings, run } = await setUp()
		const directory = dirname(database)
		await run("start")
		const url = settings.BOTEL_OTEL_BASE_URL
		const attributes = (values: Record<string, string>) => Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }))
		const start = Date.now() - 5_000
		const at = (ms: number) => `${BigInt(start + ms) * 1_000_000n}`
		const post = async (path: string, body: object) =>
			expect((await fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status).toBe(200)
		const resource = { attributes: attributes({ "service.name": "shop" }) }
		const spans = ["alice", "bob"].flatMap((user, i) => [
			{ traceId: `trace-${user}`, spanId: `root-${user}`, name: `checkout ${user}`, startTimeUnixNano: at(-i * 1_000), endTimeUnixNano: at(900 - i * 1_000), attributes: attributes({ user }) },
			{ traceId: `trace-${user}`, spanId: `sql-${user}`, parentSpanId: `root-${user}`, name: "SELECT carts", startTimeUnixNano: at(100 - i * 1_000), endTimeUnixNano: at(300 - i * 1_000), attributes: attributes({ "db.statement": "SELECT *\nFROM carts\x1b[2J" }) },
		])
		await post("/v1/traces", { resourceSpans: [{ resource, scopeSpans: [{ spans }] }] })
		await post("/v1/logs", { resourceLogs: [{ resource, scopeLogs: [{ logRecords: [{ timeUnixNano: at(200), severityText: "WARN", body: { stringValue: "cart is cold" }, traceId: "trace-bob", spanId: "sql-bob" }] }] }] })
		// Programs that write down what they get.
		const programs = join(directory, "programs")
		mkdirSync(programs)
		for (const name of ["xclip", "xdg-open"]) writeFileSync(join(programs, name), `#!/bin/sh\n{ echo "$@"; cat; } >"${directory}/${name}.txt"\n`, { mode: 0o755 })
		const written = (name: string) => expect.poll(() => (existsSync(join(directory, `${name}.txt`)) ? readFileSync(join(directory, `${name}.txt`), "utf8") : ""))
		const { press, shows, selected } = openTerminal(`env -u WAYLAND_DISPLAY ${binary}`, database, { ...settings, DISPLAY: ":9", PATH: `${programs}:${process.env.PATH}` })

		await shows(/checkout alice[^]*TRACE DETAILS|TRACE DETAILS[^]*checkout alice/)
		press("\r")
		await shows("esc back")
		press("j")
		await expect.poll(selected).toMatch(/^└─· SELECT carts .* 200ms/)
		press("y")
		await written("xclip").toBe("-selection clipboard\ntraceId=trace-alice spanId=sql-alice")
		press("o")
		await written("xdg-open").toBe(`${url}/trace/trace-alice?span=sql-alice\n`)
		press("\rj")
		await shows(/▸ db\.statement\s+SELECT \*\s+FROM carts/)
		press("y")
		await written("xclip").toBe("-selection clipboard\nSELECT *\nFROM carts")

		press("\t")
		await shows("cart is cold")
		press("\r")
		await shows("Jumped to trace race-bob")
		await expect.poll(selected).toMatch(/^· checkout bob/)

		press("f")
		await shows("db.statement")
		press("user\r")
		await shows("Filter · user")
		await shows("alice  ")
		press("\r")
		await shows("[user=alice]")
		await shows(/TRACES 1 /)
		press("\x1b")
		await shows(/TRACES 2 /)
	}, 60_000)

	test("reads the conversation of an AI SDK agent with a tool call, folds it, and copies a message", async () => {
		const { database, settings, run } = await setUp()
		const directory = dirname(database)
		await run("start")
		const provider = new TracerProvider({
			resource: resourceFromAttributes({ "service.name": "assistant" }),
			spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${settings.BOTEL_OTEL_BASE_URL}/v1/traces` }) })],
		})
		const usage = { inputTokens: { total: 20, noCache: 19, cacheRead: 1, cacheWrite: undefined }, outputTokens: { total: 7, text: 7, reasoning: undefined } }
		await generateText({
			model: new MockLanguageModelV4({
				modelId: "mock-weather",
				doGenerate: [
					{ content: [{ type: "tool-call", toolCallId: "1", toolName: "weather", input: `{"path":"/cities/Brno"}` }], finishReason: { unified: "tool-calls", raw: undefined }, usage, warnings: [] },
					{ content: [{ type: "text", text: "It is sunny\nin Brno." }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] },
				],
			}),
			instructions: "Answer in one sentence.",
			prompt: "What is the weather in München?",
			stopWhen: stepCountIs(3),
			tools: { weather: tool({ inputSchema: jsonSchema<{ path: string }>({ type: "object", properties: { path: { type: "string" } } }), execute: async () => ({ sky: "sunny" }) }) },
			telemetry: { integrations: [new OpenTelemetry({ tracer: provider.getTracer("ai") })] },
		})
		await provider.shutdown()
		const programs = join(directory, "programs")
		mkdirSync(programs)
		writeFileSync(join(programs, "xclip"), `#!/bin/sh\ncat >"${directory}/copied.txt"\n`, { mode: 0o755 })
		const { press, shows, selected } = openTerminal(`env -u WAYLAND_DISPLAY ${binary}`, database, { ...settings, DISPLAY: ":9", PATH: `${programs}:${process.env.PATH}` })

		await shows("TRACES 1")
		press("/:ai Berlin")
		await shows("No traces in the current lookback")
		press(`${"\x7f".repeat("Berlin".length)}München`)
		await shows("TRACES 1 · filter: :ai München")
		press("\r\r")
		await shows("esc back")
		// The last request has the whole conversation, the tool call before it only its attributes.
		press("G")
		await expect.poll(selected).toMatch(/✦ chat/)
		press("\r")
		await shows(/AI CHAT .* chat · \d+ms · 1\/5/)
		await shows("✦ mock-weather · mock-provider · finish=stop")
		await shows("tokens in=20 cached=1 out=7")
		await shows(/SYSTEM\s+▎ Answer in one sentence\. .* 23 chars ▸/)
		await shows(/USER\s+What is the weather in München\?/)
		press("jj")
		await expect.poll(selected).toMatch(/→ weather {2}\/cities\/Brno .*▸/)
		press("l")
		await shows(`"path": "/cities/Brno"`)
		press("j")
		await expect.poll(selected).toMatch(/← weather {2}\/cities\/Brno .*▾/)
		press("j")
		await shows(/RESPONSE\s+▎ It is sunny\s+▎ in Brno\./)
		press("y")
		await expect.poll(() => existsSync(join(directory, "copied.txt")) && readFileSync(join(directory, "copied.txt"), "utf8")).toBe("It is sunny\nin Brno.")
		press("\r")
		await shows("esc close")
		press("\x1b")
		await shows("enter read")
		press("v")
		await shows("gen_ai.operation.name")
	}, 60_000)

	test("remembers the service of the very first start, which has yet to create the directory", async () => {
		const { database, settings } = await setUp()
		const { shows } = openTerminal(binary, database, { ...settings, BOTEL_OTEL_SERVICE_NAME: "shop" })
		await shows("No services reporting yet")
		expect(readFileSync(join(dirname(database), "last-service.txt"), "utf8")).toBe("shop")
	}, 60_000)

	test("restart opens the interface with a new daemon", async () => {
		const { database, settings, run } = await setUp()
		const { pid } = JSON.parse((await run("start")).stdout) as { readonly pid: number }
		const { press, shows } = openTerminal(`${binary} restart; echo "ended with $?"`, database, settings)
		await shows("No services reporting yet")
		press("q")
		await shows("ended with 0")
		const status = JSON.parse((await run("status")).stdout) as { readonly pid: number; readonly managed: boolean }
		expect(status.managed).toBe(true)
		expect(status.pid).not.toBe(pid)
	}, 60_000)

	test.for(["", "tui", "ui"])("botel %s says that it needs a terminal, and starts nothing", async (command) => {
		const { database, settings } = await setUp()
		const { code, stderr } = await runBotel(command === "" ? [] : [command], database, settings)
		expect(code).toBe(1)
		expect(stderr).toBe("botel: the interface needs a terminal. See botel --help for the other commands\n")
		expect(existsSync(dirname(database))).toBe(false)
	})
})

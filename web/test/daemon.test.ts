import { spawn } from "node:child_process"
import { once } from "node:events"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer, get, type IncomingMessage } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { DatabaseSync } from "node:sqlite"
import { describe, test, type TestContext } from "vitest"
import { binary, freePort } from "./botel.ts"

interface Status {
	readonly running: boolean
	readonly managed: boolean
	readonly pid: number | null
	readonly url: string
	readonly databasePath: string
	readonly workdir: string | null
	readonly sameWorkdir: boolean
	readonly reason: string | null
	readonly logPath: string
}

/** The processes that were started with `marker`, a path that only one test knows, in their environment. */
const processesWith = (marker: string) =>
	readdirSync("/proc").filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid).map(Number).filter((pid) => {
		try {
			return readFileSync(`/proc/${pid}/environ`, "utf8").includes(marker)
		} catch {
			return false
		}
	})

/** What the registry says about a process, as Botel reads it from `/proc`. */
const identity = (pid: number) => ({
	uid: process.getuid!(),
	started: `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}:${readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "").split(" ")[19]}`,
})

/** A state directory and a port of its own. What still runs with them is killed after the test, also if it failed. */
const setUp = async ({ onTestFinished }: TestContext) => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "botel-daemon-")))
	onTestFinished(async () => {
		while (processesWith(root).length > 0) {
			for (const pid of processesWith(root)) {
				try {
					process.kill(pid, "SIGKILL")
				} catch (error) {
					// It has just ended by itself.
					if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error
				}
			}
			await sleep(20)
		}
		rmSync(root, { recursive: true, force: true })
	})
	const port = await freePort()
	const state = join(root, "state")
	const instances = join(state, "instances")
	const { BOTEL_OTEL_HOST: _host, BOTEL_OTEL_PORT: _port, BOTEL_OTEL_DB_PATH: _path, BOTEL_DAEMON_INSTANCE_ID: _id, BOTEL_OTEL_ENABLED: _enabled, BOTEL_OTEL_EXPORTER_ENDPOINT: _endpoint, ...inherited } = process.env
	const env = { ...inherited, XDG_STATE_HOME: join(root, "xdg"), BOTEL_RUNTIME_DIR: state, BOTEL_OTEL_BASE_URL: `http://127.0.0.1:${port}` }
	/** Runs a command until it and everything that holds one of its pipes, such as the fourth, has ended. */
	const run = async (command: string, cwd = root, settings: Record<string, string> = {}) => {
		const child = spawn(binary, [command], { cwd, env: { ...env, ...settings }, stdio: ["ignore", "pipe", "pipe", "pipe"] })
		const output = { stdout: "", stderr: "" }
		child.stdout!.setEncoding("utf8").on("data", (text: string) => (output.stdout += text))
		child.stderr!.setEncoding("utf8").on("data", (text: string) => (output.stderr += text))
		child.stdio[3]!.on("error", () => {})
		;(child.stdio[3] as NodeJS.ReadableStream).resume()
		const code = await new Promise<number | null>((closed) => child.on("close", closed))
		return { code, stderr: output.stderr, status: output.stdout === "" ? null : JSON.parse(output.stdout) as Status }
	}
	const succeed = async (...args: Parameters<typeof run>) => {
		const { code, stderr, status } = await run(...args)
		if (code !== 0 || status === null) throw new Error(`botel ${args[0]} exited with ${code}: ${stderr}`)
		return status
	}
	return {
		root, port, state, instances, run, succeed,
		database: join(state, "telemetry.sqlite"),
		url: `http://127.0.0.1:${port}`,
		register: (pid: number, changes: object = {}) => {
			mkdirSync(instances, { recursive: true })
			const file = join(instances, `${pid}.json`)
			writeFileSync(file, JSON.stringify({
				pid, url: `http://127.0.0.1:${port}`, workdir: root, startedAt: "", version: "test",
				databasePath: join(state, "telemetry.sqlite"), instanceId: "test", process: identity(pid), ...changes,
			}))
			return file
		},
		/** The servers that run with this state directory. */
		servers: () => processesWith(root).filter((pid) => readFileSync(`/proc/${pid}/cmdline`, "utf8").startsWith(`${binary}\0server`)),
	}
}

/** Answers health like a server that nobody registered. */
const fakeDaemon = async ({ onTestFinished }: TestContext, port: number, delay: number, health: object) => {
	const server = createServer((_request, response) => {
		setTimeout(() => response.setHeader("content-type", "application/json").end(JSON.stringify(health)), delay)
	})
	await new Promise<void>((listening) => server.listen(port, "127.0.0.1", listening))
	onTestFinished(() => {
		server.closeAllConnections()
		server.close()
	})
}

const health = (databasePath: string, service = "botel-local-server") =>
	({ ok: true, service, databasePath, pid: process.pid, url: "", workdir: "/", startedAt: "", version: "test" })

const logs = (service: string) =>
	JSON.stringify({ resourceLogs: [{
		resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
		scopeLogs: [{ logRecords: [{ timeUnixNano: `${Date.now()}000000`, body: { stringValue: "one source log" } }] }],
	}] })

const post = (url: string, body: string) => fetch(`${url}/v1/logs`, { method: "POST", headers: { "content-type": "application/json" }, body })

/** A program of this test that is registered like the daemon. `onExport` is its code for an export. */
const fakeRegistered = async ({ database, port, register, root }: Awaited<ReturnType<typeof setUp>>, onExport: string) => {
	const answer = { ...health(database), instanceId: "test" }
	const child = spawn(process.execPath, ["-e", `
		const startedAt = Date.now()
		require("node:http").createServer((request, response) => {
			if (request.url === "/api/health") response.end(JSON.stringify({ ...${JSON.stringify(answer)}, pid: process.pid }))
			else { ${onExport} }
		}).listen(${port}, "127.0.0.1", () => console.log("ready"))
	`], { env: { MARKER: root }, stdio: ["ignore", "pipe", "inherit"] })
	await once(child.stdout, "data")
	register(child.pid!)
	return child
}

describe.concurrent("daemon manager", { timeout: 60_000 }, () => {
	test("does not report a registry-only daemon as healthy", async (context) => {
		const { expect } = context
		const { port, database, register, succeed } = await setUp(context)
		register(process.pid)
		await fakeDaemon(context, port, 5_000, health(database))
		const startedAt = performance.now()
		const status = await succeed("status")
		expect(status).toMatchObject({ running: false, managed: false, pid: process.pid })
		expect(performance.now() - startedAt).toBeGreaterThan(500)
		expect(performance.now() - startedAt).toBeLessThan(2_000)
	})

	test("refuses to adopt a responsive but unmanaged motel server", async (context) => {
		const { expect } = context
		const { port, database, run, servers } = await setUp(context)
		await fakeDaemon(context, port, 1_500, health(database))
		const { code, stderr } = await run("start")
		expect(code).toBe(1)
		expect(stderr).toContain(`http://127.0.0.1:${port} is in use by Botel with pid ${process.pid}, which is not registered`)
		expect(servers()).toEqual([])
		const quick = await setUp(context)
		await fakeDaemon(context, quick.port, 0, health(quick.database))
		expect((await quick.run("stop")).stderr).toContain(`refusing to stop pid ${process.pid}: ${quick.url} is in use by Botel`)
	})

	test("starts once, reuses the same daemon, and stops cleanly", async (context) => {
		const { expect } = context
		const { database, instances, succeed, servers } = await setUp(context)
		expect((await succeed("status")).running).toBe(false)
		const started = await succeed("start")
		expect(started).toMatchObject({ running: true, managed: true, databasePath: database, reason: null })
		expect((await succeed("daemon")).pid).toBe(started.pid)
		expect(await succeed("status")).toEqual(started)
		expect(servers()).toEqual([started.pid])
		// A session of its own keeps the signals of the terminal away.
		expect(readFileSync(`/proc/${started.pid}/stat`, "utf8").replace(/^.*\) /s, "").split(" ")[3]).toBe(`${started.pid}`)
		const restarted = await succeed("restart")
		expect(restarted.pid).not.toBe(started.pid)
		expect(servers()).toEqual([restarted.pid])
		expect((await succeed("stop")).running).toBe(false)
		expect(await succeed("stop")).toMatchObject({ running: false, pid: null })
		expect(servers()).toEqual([])
		expect(readdirSync(instances)).toEqual([])
	})

	test("health responds while ingest readiness waits for a write lock", async (context) => {
		const { expect } = context
		const { url, database, succeed } = await setUp(context)
		await succeed("start")
		await succeed("stop")
		const locker = new DatabaseSync(database, { timeout: 5_000 })
		locker.exec("BEGIN IMMEDIATE")
		const start = { settled: false }
		const starting = succeed("start").finally(() => (start.settled = true))
		await expect.poll(() => fetch(`${url}/api/health`).then(({ ok }) => ok, () => false), { timeout: 2_000 }).toBe(true)
		await sleep(1_000)
		expect(start.settled).toBe(false)
		locker.exec("ROLLBACK")
		locker.close()
		expect((await starting).managed).toBe(true)
	})

	test("force-kills an identity-verified daemon that ignores graceful shutdown", async (context) => {
		const { expect } = context
		const { instances, run, succeed, servers } = await setUp(context)
		const { pid } = await succeed("start")
		process.kill(pid!, "SIGSTOP")
		const { code, stderr, status } = await run("stop")
		expect(code).toBe(0)
		expect(status!.running).toBe(false)
		expect(stderr).toContain(`pid ${pid} still runs after 10 s, so it is killed`)
		expect(servers()).toEqual([])
		expect(readdirSync(instances)).toEqual([])
	})

	test("replaces a daemon that hangs", async (context) => {
		const { expect } = context
		const { succeed, servers } = await setUp(context)
		const { pid } = await succeed("start")
		process.kill(pid!, "SIGSTOP")
		const replaced = await succeed("start")
		expect(replaced.pid).not.toBe(pid)
		expect(servers()).toEqual([replaced.pid])
	})

	test("does not write response logs for ingest endpoints", async (context) => {
		const { expect } = context
		const { url, port, succeed } = await setUp(context)
		const { logPath } = await succeed("start")
		for (let index = 0; index < 10; index++) await post(url, "{}")
		await fetch(`${url}/api/services`)
		expect(readFileSync(logPath, "utf8")).toBe(`botel: listening on 127.0.0.1:${port}\n`)
	})

	test("repeated ingest does not recursively create Motel telemetry", async (context) => {
		const { expect } = context
		const { url, database, succeed } = await setUp(context)
		await succeed("start")
		for (let index = 0; index < 10; index++) await post(url, index === 0 ? logs("recursion-fixture") : "{}")
		await sleep(250)
		const probe = new DatabaseSync(database, { readOnly: true, timeout: 5_000 })
		expect(probe.prepare("SELECT service_name, count(*) AS count FROM logs GROUP BY 1").all()).toEqual([{ service_name: "recursion-fixture", count: 1 }])
		expect(probe.prepare("SELECT count(*) AS count FROM spans").get()).toEqual({ count: 0 })
		probe.close()
	})

	test("the daemon observes itself if the command that starts it has the setting", async (context) => {
		const { expect } = context
		const { url, root, succeed } = await setUp(context)
		await succeed("start", root, { BOTEL_OTEL_ENABLED: "1" })
		expect(await (await fetch(`${url}/api/health`)).json()).toMatchObject({ telemetryUrl: url })
		await expect.poll(async () => ((await (await fetch(`${url}/api/services`)).json()) as { data: unknown }).data, { timeout: 5000 }).toEqual(["botel"])
	})

	test("cleans a stale registry pid identity without signaling it", async (context) => {
		const { expect } = context
		const { root, register, succeed } = await setUp(context)
		// It stops at any signal that it can notice.
		const sentinel = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { env: { MARKER: root }, stdio: "ignore" })
		const ended = { signal: null as string | null }
		sentinel.on("exit", (_code, signal) => (ended.signal = signal))
		for (const command of ["stop", "start"]) {
			const file = register(sentinel.pid!, { process: { ...identity(sentinel.pid!), started: "stale" } })
			await succeed(command)
			expect(existsSync(file)).toBe(false)
		}
		await sleep(100)
		expect(ended.signal).toBe(null)
	})

	test("uses the shared global state dir regardless of caller cwd", async (context) => {
		const { expect } = context
		const { root, succeed } = await setUp(context)
		const [project, other] = ["project", "other"].map((name) => join(root, name)) as [string, string]
		mkdirSync(join(project, "deep"), { recursive: true })
		mkdirSync(other)
		// Blank counts as unset, so this is the default directory below XDG_STATE_HOME.
		const shared = { BOTEL_RUNTIME_DIR: "" }
		const started = await succeed("start", project, shared)
		expect(started).toMatchObject({
			workdir: project, sameWorkdir: true, databasePath: join(root, "xdg/botel/telemetry.sqlite"), logPath: join(root, "xdg/botel/daemon.log"),
		})
		expect(readdirSync(project)).toEqual(["deep"])
		expect(await succeed("start", join(project, "deep"), shared)).toMatchObject({ pid: started.pid, sameWorkdir: true })
		// Another way to write the same paths and address
		const spelled = { BOTEL_RUNTIME_DIR: "..//xdg/./botel/", BOTEL_OTEL_DB_PATH: `${root}/other/../xdg//botel/telemetry.sqlite`, BOTEL_OTEL_HOST: "localhost" }
		expect(await succeed("start", other, spelled)).toMatchObject({ pid: started.pid, workdir: project, sameWorkdir: false, reason: null })
		expect((await succeed("stop", other, shared)).running).toBe(false)
		expect((await succeed("status", project, shared)).running).toBe(false)
	})

	test("starts at the same moment from different directories leave one daemon", async (context) => {
		const { expect } = context
		const { root, succeed, servers } = await setUp(context)
		const directories = ["a", "b", "c", "d"].map((name) => join(root, name))
		for (const directory of directories) mkdirSync(directory)
		const started = await Promise.all(directories.map((directory) => succeed("start", directory)))
		expect(new Set(started.map(({ pid }) => pid))).toEqual(new Set(servers()))
		expect(servers()).toHaveLength(1)
	})

	test("start recovers from a killed daemon and from files that make no sense", async (context) => {
		const { expect } = context
		const { url, state, instances, database, succeed, servers } = await setUp(context)
		const first = await succeed("start")
		expect((await post(url, logs("kept"))).status).toBe(200)
		process.kill(first.pid!, "SIGKILL")
		await expect.poll(servers).toEqual([])
		writeFileSync(join(state, "daemon.lock"), `{"pid":${process.pid}}`)
		// No process has a PID this high.
		for (const [name, content] of [["4194400", ""], ["4194401", "{"], ["4194402", "[]"], ["4194403", `{"pid":${process.pid}}`]]) {
			writeFileSync(join(instances, `${name}.json`), content!)
		}
		writeFileSync(join(instances, "notes.txt"), "not an entry")
		const second = await succeed("start")
		expect(second).toMatchObject({ running: true, managed: true })
		expect(readdirSync(instances).sort()).toEqual([`${second.pid}.json`, "notes.txt"])
		const probe = new DatabaseSync(database, { readOnly: true, timeout: 5_000 })
		expect(probe.prepare("SELECT service_name FROM logs").all()).toEqual([{ service_name: "kept" }])
		probe.close()
	})

	test("start refuses a port that something else uses and names both", async (context) => {
		const { expect } = context
		const motel = await setUp(context)
		await fakeDaemon(context, motel.port, 0, health(motel.database, "motel-local-server"))
		expect((await motel.run("start")).stderr).toContain(`${motel.url} is in use by "motel-local-server"`)
		expect((await motel.run("stop")).stderr).toContain(`refusing to stop pid ${process.pid}: ${motel.url} is in use by "motel-local-server"`)

		const other = await setUp(context)
		await fakeDaemon(context, other.port, 0, { hello: "world" })
		expect(await other.run("start")).toMatchObject({ code: 1, stderr: expect.stringContaining(`${other.url} is in use`) })

		const daemon = await setUp(context)
		await daemon.succeed("start")
		const elsewhere = { BOTEL_OTEL_DB_PATH: join(daemon.root, "other.sqlite") }
		expect((await daemon.run("start", daemon.root, elsewhere)).stderr).toContain(`expected ${elsewhere.BOTEL_OTEL_DB_PATH}`)
		expect(daemon.servers()).toHaveLength(1)
	})

	test("a server in the foreground is neither adopted nor stopped", async (context) => {
		const { expect } = context
		const { root, url, run, succeed, servers } = await setUp(context)
		const serving = run("server")
		await expect.poll(async () => (await succeed("status")).running, { timeout: 5_000 }).toBe(true)
		const [pid] = servers()
		const explanation = `Botel with pid ${pid} at ${url} was started with botel server. It runs in a terminal and is stopped there.`
		const moved = { BOTEL_OTEL_PORT: `${await freePort()}` }
		for (const settings of [{}, moved]) {
			expect(await succeed("status", root, settings)).toMatchObject({ running: true, managed: false, pid, url, reason: explanation })
			for (const command of ["start", "stop", "restart"]) {
				expect(await run(command, root, settings)).toMatchObject({ code: 1, status: null, stderr: `botel: ${explanation}\n` })
			}
		}
		// It hangs, which gets a daemon replaced.
		process.kill(pid!, "SIGSTOP")
		expect((await run("start")).stderr).toBe(`botel: ${explanation}\n`)
		process.kill(pid!, "SIGCONT")
		expect(servers()).toEqual([pid])
		process.kill(pid!, "SIGINT")
		expect((await serving).code).toBe(0)
	})

	test("a registered process is not signalled if another server answers at its address", async (context) => {
		const { expect } = context
		for (const [answer, reason] of [[health("", "motel-local-server"), 'in use by "motel-local-server"'], [{ hello: "world" }, "in use by something that doesn't answer as Botel"]] as const) {
			const { port, root, register, run } = await setUp(context)
			const sentinel = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { env: { MARKER: root }, stdio: "ignore" })
			register(sentinel.pid!)
			await fakeDaemon(context, port, 100, answer)
			for (const command of ["stop", "start", "restart"]) {
				const { code, stderr } = await run(command)
				expect(code).toBe(1)
				expect(stderr).toContain(reason)
				expect(sentinel.exitCode ?? sentinel.signalCode).toBe(null)
			}
		}
	})

	test("status prints the address that a server names, also if it isn't registered", async (context) => {
		const { expect } = context
		const { root, url, port, database, succeed } = await setUp(context)
		await fakeDaemon(context, port, 0, { ...health(database), url })
		expect(await succeed("status", root, { BOTEL_OTEL_HOST: "0.0.0.0" })).toMatchObject({ running: true, managed: false, url })
	})

	test("restart stops nothing if the daemon could not start again", async (context) => {
		const { expect } = context
		const { root, port, database, run, succeed, servers } = await setUp(context)
		const { pid } = await succeed("start")
		const taken = await freePort()
		await fakeDaemon(context, taken, 0, health(database, "motel-local-server"))
		const moved = await run("restart", root, { BOTEL_OTEL_PORT: `${taken}` })
		expect(moved).toMatchObject({ code: 1, stderr: expect.stringContaining(`http://127.0.0.1:${taken} is in use by "motel-local-server"`) })
		// An address that this machine doesn't have
		for (const wanted of [port, await freePort()]) {
			expect((await run("restart", root, { BOTEL_OTEL_HOST: "192.0.2.1", BOTEL_OTEL_PORT: `${wanted}` })).stderr).toContain("cannot listen on 192.0.2.1:")
		}
		expect(servers()).toEqual([pid])

		const second = { BOTEL_OTEL_PORT: `${await freePort()}` }
		const serving = run("server", root, second)
		await expect.poll(servers).toHaveLength(2)
		const foreground = servers().find((server) => server !== pid)
		await expect.poll(async () => (await run("restart")).stderr, { timeout: 5_000 }).toContain(`Botel with pid ${foreground} at`)
		expect(servers()).toContain(pid)
		process.kill(foreground!, "SIGTERM")
		expect((await serving).code).toBe(0)
	})

	test("start shows why the daemon stopped", async (context) => {
		const { expect } = context
		const { state, database, run, servers } = await setUp(context)
		mkdirSync(state)
		appendFileSync(database, "This is no database, but it is long enough to be taken for one. ".repeat(20))
		const { code, stderr } = await run("start")
		expect(code).toBe(1)
		expect(stderr).toContain("file is not a database")
		expect(servers()).toEqual([])
	})

	test("start fails if the daemon is gone again before it returns", async (context) => {
		const { expect } = context
		const daemon = await setUp(context)
		await fakeRegistered(daemon, `response.end("{}", () => process.exit())`)
		expect(await daemon.run("start")).toMatchObject({ code: 1, status: null, stderr: expect.stringContaining("was ready, but it no longer runs") })
	})

	test("commands find the daemon of the database at another address and print that one", async (context) => {
		const { expect } = context
		const { root, url, database, run, succeed, servers } = await setUp(context)
		const { pid } = await succeed("start")
		// Both reach the daemon, but only one is its address.
		const everywhere = { BOTEL_OTEL_HOST: "0.0.0.0" }
		expect(await succeed("status", root, everywhere)).toMatchObject({ managed: true, pid, url })
		const moved = { BOTEL_OTEL_PORT: `${await freePort()}` }
		expect(await succeed("status", root, moved)).toMatchObject({ managed: true, pid, url })
		for (const [settings, wanted] of [[everywhere, url.replace("127.0.0.1", "0.0.0.0")], [moved, `http://127.0.0.1:${moved.BOTEL_OTEL_PORT}`]] as const) {
			const { code, stderr, status } = await run("start", root, settings)
			expect({ code, status }).toEqual({ code: 1, status: null })
			expect(stderr).toContain(`Botel with pid ${pid} serves ${database} at ${url}, not at ${wanted}. Run botel restart to move it.`)
		}
		const restarted = await succeed("restart", root, moved)
		expect(restarted).toMatchObject({ managed: true, url: `http://127.0.0.1:${moved.BOTEL_OTEL_PORT}` })
		expect(servers()).toEqual([restarted.pid])
		expect(await succeed("stop")).toMatchObject({ running: false, pid: null })
		expect(servers()).toEqual([])
	})

	test("of two daemons of the database, the commands mean the one at the address in the settings", async (context) => {
		const { expect } = context
		const daemon = await setUp(context)
		const first = await fakeRegistered(daemon, `response.end("{}")`)
		const port = await freePort()
		const url = `http://127.0.0.1:${port}`
		const second = await fakeRegistered({ ...daemon, port, register: (pid) => daemon.register(pid, { url }) }, `response.end("{}")`)
		const settings = { BOTEL_OTEL_PORT: `${port}` }
		expect(await daemon.succeed("status")).toMatchObject({ managed: true, pid: first.pid })
		expect(await daemon.succeed("status", daemon.root, settings)).toMatchObject({ managed: true, pid: second.pid })
		// The other one would keep `start` from replacing it.
		const restarted = await daemon.run("restart", daemon.root, settings)
		expect(restarted).toMatchObject({ code: 1, status: null, stderr: expect.stringContaining(`pid ${first.pid} at ${daemon.url}`) })
		expect(second.exitCode ?? second.signalCode).toBe(null)
		// What is left is the other one, which still runs.
		expect(await daemon.succeed("stop", daemon.root, settings)).toMatchObject({ managed: true, pid: first.pid })
		expect(second.signalCode).toBe("SIGTERM")
		expect(first.exitCode ?? first.signalCode).toBe(null)
	})

	test("stop takes the daemon and leaves a server in the foreground beside it", async (context) => {
		const { expect } = context
		const { root, run, succeed, servers } = await setUp(context)
		const { pid } = await succeed("start")
		const second = { BOTEL_OTEL_PORT: `${await freePort()}` }
		const serving = run("server", root, second)
		await expect.poll(() => fetch(`http://127.0.0.1:${second.BOTEL_OTEL_PORT}/api/health`).then(({ ok }) => ok, () => false), { timeout: 5_000 }).toBe(true)
		const foreground = servers().find((server) => server !== pid)
		expect(await succeed("status", root, second)).toMatchObject({ managed: true, pid })
		await run("stop", root, second)
		expect(servers()).toEqual([foreground])
		expect((await run("stop", root, second)).stderr).toContain(`Botel with pid ${foreground}`)
		expect(servers()).toEqual([foreground])
		process.kill(foreground!, "SIGTERM")
		expect((await serving).code).toBe(0)
	})

	test("start gives up when the database refuses for too long, but not when the queue is full", async (context) => {
		const { expect } = context
		const [busy, full] = [await setUp(context), await setUp(context)]
		const refusing = await fakeRegistered(busy, `response.writeHead(503, { "content-type": "application/json" }).end('{"error":"the database is busy"}')`)
		await fakeRegistered(full, `
			if (Date.now() - startedAt < 4_000) response.writeHead(503, { "content-type": "text/plain" }).end("Service Unavailable")
			else response.end("{}")
		`)
		const startedAt = performance.now()
		// 30 s without the setting.
		const settings = { BOTEL_DAEMON_REFUSAL_WAIT_SECONDS: "2" }
		const [refused, waited] = await Promise.all([busy, full].map((daemon) => daemon.run("start", daemon.root, settings)))
		// The refusing daemon runs, so there is no end of it to wait for.
		expect(performance.now() - startedAt).toBeLessThan(10_000)
		expect(refused).toMatchObject({ code: 1, status: null, stderr: expect.stringContaining("the database is busy") })
		expect(refusing.exitCode ?? refusing.signalCode).toBe(null)
		expect(waited).toMatchObject({ code: 0, status: { managed: true } })
	})

	test("start shows the log if the daemon ends after its connection", async (context) => {
		const { expect } = context
		const daemon = await setUp(context)
		await fakeRegistered(daemon, "request.socket.destroy(); setTimeout(() => process.exit(), 500)")
		writeFileSync(join(daemon.state, "daemon.log"), "botel: the reason\n")
		const { code, stderr } = await daemon.run("start")
		expect(code).toBe(1)
		expect(stderr).toContain("the daemon stopped before it was ready")
		expect(stderr).toContain("botel: the reason")
	})

	test("stop lets a running request finish", async (context) => {
		const { expect } = context
		const { url, database, run, succeed } = await setUp(context)
		await succeed("start")
		await succeed("stop")
		const fixture = new DatabaseSync(database, { timeout: 5_000 })
		fixture.exec(`
			WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100000)
			INSERT INTO spans SELECT 'large', 'span-' || i, NULL, 'pressure', NULL, 'op', NULL, i, i + 1, 1, 'ok', '{"a":"b"}', '{}', '[]', 0 FROM n
		`)
		fixture.close()
		await succeed("start")
		const query = get(`${url}/api/traces/large`)
		const querying = once(query, "response").then(async ([response]: Array<IncomingMessage>) => ({ status: response!.statusCode, length: Buffer.concat(await response!.toArray()).length }))
		// The server reads what has arrived in its order, so after this answer it has the query.
		await once(query, "finish")
		await fetch(`${url}/api/health`)
		const { code, stderr } = await run("stop")
		expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
		const { status, length } = await querying
		expect(status).toBe(200)
		expect(length).toBeGreaterThan(1_000_000)
	})
})

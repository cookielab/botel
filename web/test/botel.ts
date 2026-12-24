import { execFile, spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { once } from "node:events"
import { Agent, get } from "node:http"
import { type AddressInfo, createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { Effect } from "effect"
import { FetchHttpClient } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { expect, onTestFinished } from "vitest"
import { BotelHttpApi } from "../src/api.ts"

export const binary = resolve(import.meta.dirname, "../../build/botel")

export const freePort = async () => {
	const server = createServer()
	await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening))
	const { port } = server.address() as AddressInfo
	await new Promise((closed) => server.close(closed))
	return port
}

/** A new path for a database, removed after the test. Its directory does not exist yet. */
export const temporaryDatabase = () => {
	const root = mkdtempSync(join(tmpdir(), "botel-web-"))
	onTestFinished(() => rmSync(root, { recursive: true, force: true }))
	return join(root, "state", "telemetry.sqlite")
}

/** The environment for a command that uses this database and the state directory beside it. */
export const environment = (databasePath: string, settings: Record<string, string> = {}) => {
	const { BOTEL_OTEL_HOST: _host, BOTEL_OTEL_PORT: _port, BOTEL_URL: _url, BOTEL_OTEL_ENABLED: _enabled, BOTEL_OTEL_EXPORTER_ENDPOINT: _endpoint, ...env } = process.env as Record<string, string>
	return { ...env, BOTEL_OTEL_BASE_URL: "http://127.0.0.1:0", BOTEL_RUNTIME_DIR: dirname(databasePath), BOTEL_OTEL_DB_PATH: databasePath, ...settings }
}

/** Runs a command to its end. */
export const runBotel = (args: ReadonlyArray<string>, databasePath: string, settings: Record<string, string> = {}) =>
	new Promise<{ code: number | null; stdout: string; stderr: string }>((ended) => {
		const child = execFile(binary, args, { env: environment(databasePath, settings) }, (_error, stdout, stderr) => ended({ code: child.exitCode, stdout, stderr }))
	})

/** Starts the built server without waiting for it. It is killed after the test. */
export const spawnServer = (databasePath: string, settings: Record<string, string> = {}) => {
	const child = spawn(binary, ["server"], {
		env: environment(databasePath, settings),
		stdio: ["ignore", "pipe", "pipe"],
	})
	onTestFinished(() => {
		child.kill("SIGKILL")
	})
	const output = { stderr: "" }
	child.stderr.setEncoding("utf8").on("data", (text: string) => (output.stderr += text))
	const exited = once(child, "close").then(([code]) => code as number | null)
	return { child, output, exited }
}

/** Runs the server until it stops by itself. */
export const runToExit = async (databasePath: string) => {
	const { output, exited } = spawnServer(databasePath)
	const code = await exited
	return { code, stderr: output.stderr }
}

/** Starts the built server on a free port and returns once its socket is open. */
export const startBotel = async (databasePath: string, settings?: Record<string, string>) => {
	const { child, output, exited } = spawnServer(databasePath, settings)
	const port = await new Promise<string>((found, failed) => {
		child.stderr.on("data", () => {
			const match = output.stderr.match(/listening on 127\.0\.0\.1:(\d+)/)
			if (match) found(match[1]!)
		})
		void exited.then((code) => failed(new Error(`botel exited with ${code}: ${output.stderr}`)))
	})
	const url = `http://127.0.0.1:${port}`
	const client = await Effect.runPromise(
		HttpApiClient.make(BotelHttpApi, { baseUrl: url }).pipe(Effect.provide(FetchHttpClient.layer)),
	)
	return {
		url,
		output,
		api: client.telemetry,
		post: (body: string) => fetch(`${url}/v1/traces`, { method: "POST", headers: { "content-type": "application/json" }, body }),
		/** Asks the server to stop and returns its exit status. */
		stop: () => {
			child.kill("SIGTERM")
			return exited
		},
	}
}

/** Milliseconds each health answer took on one connection of its own, sent one after another while `busy` runs. */
export const measureHealth = async (url: string, busy: () => boolean) => {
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

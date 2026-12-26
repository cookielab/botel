import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { release } from "node:os"
import type { Result } from "./stacks.mts"
import { batchSize, batches, median, warmup } from "./workload.mts"

function percentiles(times: number[]) {
	const sorted = times.toSorted((a, b) => a - b)
	const percentile = (p: number) => sorted[Math.ceil(sorted.length * p / 100) - 1].toFixed(2)
	return { p50: percentile(50), p95: percentile(95), p99: percentile(99) }
}

function operationRows(server: string, runs: Result[]) {
	const operations = Map.groupBy(runs.flatMap(r => r.operations ?? []), o => o.operation)
	return Array.from(operations, ([operation, samples]) => ({ server, operation, ...percentiles(samples.flatMap(s => s.times)) }))
}

function summary(server: string, runs: Result[]) {
	const usage = {
		cpuMs: median(runs.map(r => r.cpuMs)).toFixed(1),
		"CPU %": median(runs.map(r => r.cpuPercent)).toFixed(1),
		readyMiB: median(runs.map(r => r.readyMiB)).toFixed(1),
		peakMiB: median(runs.map(r => r.peakMiB)).toFixed(1),
	}
	const timings = runs.map(r => r.timing).filter(t => t !== undefined)
	if (!timings.length) return { server, ...usage }
	const searches = timings.map(t => t.spanSearch).filter(n => n !== undefined)
	return {
		server, "records/s": median(timings.map(t => t.rate)).toFixed(0),
		...percentiles(timings.flatMap(t => t.times)),
		firstRead: median(timings.map(t => t.delay)).toFixed(2),
		warmRead: median(timings.map(t => t.latency)).toFixed(2),
		...(searches.length && { spanSearch: median(searches).toFixed(2) }),
		...usage,
	}
}

export function createReport(rounds: number, images: string) {
	const started = new Date().toISOString()
	const command = (program: string, ...args: string[]) => execFileSync(program, args, { encoding: "utf8" }).trim()
	const revision = existsSync(".git") ? command("git", "rev-parse", "HEAD") : undefined
	const dirty = revision && command("git", "status", "--porcelain") ? " (modified)" : ""
	const docker = command("docker", "version", "--format", "{{.Server.Version}}")
	const compose = command("docker", "compose", "version", "--short")
	const cpus = readFileSync("/proc/self/status", "utf8").match(/^Cpus_allowed_list:\s*(.+)$/m)?.[1]
	const report = [
		"# OTLP benchmark", "",
		`- Started ${started}`,
		`- Botel revision ${revision ?? "unavailable"}${dirty}`,
		`- Linux ${release()} ${process.arch}, Node ${process.version}, Docker ${docker}, Compose ${compose}`,
		`- Client CPUs ${cpus}, container CPUs ${process.env.BENCH_CPUSET || "Docker default"}`,
		`- Rounds per server ${rounds}, ${warmup} warm-up and ${batches} timed writes per round, ${batchSize} records per write`,
		"",
		`Write percentiles pool ${rounds * batches} acknowledgements per server and signal. Concurrent percentiles pool every request of an operation. Other figures are medians.`,
		"OTLP protobuf. Times are in ms. CPU includes reads and polling. 100% CPU equals one core.",
		"Single-signal peak memory includes startup. Mixed and concurrent peaks sample total memory every 10 ms from readiness through reads.",
		"",
	]
	mkdirSync("build/bench-stacks", { recursive: true })
	const dir = mkdtempSync(`build/bench-stacks/${started}-`)
	const csv = `${dir}/trials.csv`
	const columns = [
		"signal", "server", "round", "records_per_second", "first_correct_read_ms", "warm_read_ms", "span_search_ms",
		"cpu_ms", "cpu_percent", "ready_MiB", "peak_MiB", ...Array.from({ length: batches }, (_, i) => `write_${i + 1}_ms`),
	]
	writeFileSync(csv, columns.join(",") + "\n")
	const requests = `${dir}/requests.csv`
	writeFileSync(requests, "server,round,operation,request,ms\n")
	console.log(`Recording trials in ${csv}`)

	function table(rows: Record<string, string>[]) {
		console.table(rows)
		const keys = Object.keys(rows[0])
		report.push(keys.join(" | "), keys.map(() => "---").join(" | "))
		for (const row of rows) report.push(Object.values(row).join(" | "))
		report.push("")
	}

	return {
		record(signal: string, server: string, round: number, result: Result) {
			const { timing, operations = [], ...usage } = result
			console.log(JSON.stringify({ signal, server, round, ...timing, ...usage }))
			const row = [
				signal, server, round, timing?.rate, timing?.delay, timing?.latency, timing?.spanSearch,
				result.cpuMs, result.cpuPercent, result.readyMiB, result.peakMiB, ...(timing?.times ?? Array<string>(batches).fill("")),
			]
			appendFileSync(csv, row.join(",") + "\n")
			for (const { operation, times } of operations) {
				appendFileSync(requests, times.map((ms, i) => `${server},${round},${operation},${i + 1},${ms}\n`).join(""))
			}
		},
		summarize(signal: string, results: ReadonlyMap<string, Result[]>) {
			const isStack = signal === "mixed" || signal === "concurrent"
			console.log(isStack ? `${signal} · total stack resources` : `${signal} · pooled write percentiles and median reads in ms · 100% CPU = one core`)
			report.push(`## ${signal}`, "")
			if (isStack) {
				report.push(signal === "mixed" ? "Each cycle writes spans, logs and metrics." : "Spans, logs and metrics are written while four queries repeat.")
				report.push("The Victoria row combines VictoriaTraces, VictoriaLogs and VictoriaMetrics.", "")
			}
			table(Array.from(results, ([server, runs]) => summary(server, runs)))
			if (signal === "concurrent") {
				console.log("concurrent · latency per request in ms while writes and reads overlap")
				table(Array.from(results, ([server, runs]) => operationRows(server, runs)).flat())
			}
		},
		finish() {
			report.push("## Configured images", "", ...images.split("\n").sort().map(image => `- \`${image}\``), "")
			writeFileSync(`${dir}/summary.md`, report.join("\n"))
			console.log(`Report saved to ${dir}/summary.md`)
		},
	}
}

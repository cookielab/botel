import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"

// Follow the container's actual cgroup so the same counters include all LGTM processes.
export function resources(container: string) {
	const pid = execFileSync("docker", ["inspect", "-f", "{{.State.Pid}}", container], { encoding: "utf8" }).trim()
	const group = readFileSync(`/proc/${pid}/cgroup`, "utf8").match(/^0::(.+)$/m)?.[1]
	assert(group && group.includes(container), "bench-stacks needs local Docker with a readable cgroup v2 per container")
	const read = (file: string) => readFileSync(join("/sys/fs/cgroup", group, file), "utf8")
	const cpuMs = () => Number(read("cpu.stat").match(/^usage_usec (\d+)/m)?.[1]) / 1000
	const readyMiB = Number(read("memory.current")) / 2 ** 20
	const initial = cpuMs()
	const start = performance.now()

	return () => {
		const elapsed = performance.now() - start
		const cpu = cpuMs() - initial
		const peakMiB = Number(read("memory.peak")) / 2 ** 20
		assert(cpu > 0 && readyMiB > 0 && peakMiB >= readyMiB, "Invalid container resource counters")
		return { cpuMs: cpu, cpuPercent: 100 * cpu / elapsed, readyMiB, peakMiB }
	}
}

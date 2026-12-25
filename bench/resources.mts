import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"

// Follow the actual cgroup so the same counters include all processes in each container.
function counters(container: string) {
	const pid = execFileSync("docker", ["inspect", "-f", "{{.State.Pid}}", container], { encoding: "utf8" }).trim()
	const group = readFileSync(`/proc/${pid}/cgroup`, "utf8").match(/^0::(.+)$/m)?.[1]
	assert(group && group.includes(container), "bench-stacks needs local Docker with a readable cgroup v2 per container")
	const read = (file: string) => readFileSync(join("/sys/fs/cgroup", group, file), "utf8")
	return {
		cpuMs: () => Number(read("cpu.stat").match(/^usage_usec (\d+)/m)?.[1]) / 1000,
		currentMiB: () => Number(read("memory.current")) / 2 ** 20,
		peakMiB: () => Number(read("memory.peak")) / 2 ** 20,
	}
}

export function resources(containers: string[], mixed: boolean) {
	const groups = containers.map(counters)
	const cpuMs = () => groups.reduce((sum, group) => sum + group.cpuMs(), 0)
	const currentMiB = () => groups.reduce((sum, group) => sum + group.currentMiB(), 0)
	const readyMiB = currentMiB()
	// Sample the sum for every mixed stack. Individual peaks need not coincide.
	let peakMiB = readyMiB
	const sample = () => { peakMiB = Math.max(peakMiB, currentMiB()) }
	const timer = mixed ? setInterval(sample, 10) : undefined
	const initial = cpuMs()
	const start = performance.now()

	return {
		[Symbol.dispose]() { clearInterval(timer) },
		finish() {
			const elapsed = performance.now() - start
			const cpu = cpuMs() - initial
			clearInterval(timer)
			if (mixed) sample()
			else peakMiB = groups[0].peakMiB()
			assert(cpu > 0 && readyMiB > 0 && peakMiB >= readyMiB, "Invalid container resource counters")
			return { cpuMs: cpu, cpuPercent: 100 * cpu / elapsed, readyMiB, peakMiB }
		},
	}
}

import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { extname, join, resolve } from "node:path"

const usage = `Usage: node clear-botel-debug.ts [directory]

Removes every block between the markers "#region botel debug" and "#endregion botel debug" from the JavaScript and
TypeScript files below the directory, by default the current one. A marker is a comment on a line of its own. If one has
no partner, no file is changed.`

// Only whole lines, so code beside a marker or that mentions one stays. The second form is for JSX and CSS in JS.
const marker = /^\s*(?:\/\/\s*#(end)?region botel debug|\{?\s*\/\*+\s*#(end)?region botel debug\s*\*+\/\s*\}?)\s*$/
const extensions = new Set([".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"])
const ignored = new Set([".git", "node_modules", "dist", "build", "coverage", ".next", ".turbo"])

const sourceFiles = (directory: string): Array<string> =>
	readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name)
		if (entry.isDirectory()) return ignored.has(entry.name) ? [] : sourceFiles(path)
		return entry.isFile() && extensions.has(extname(entry.name)) ? [path] : []
	})

/** The text without its blocks, and the lines of markers that have no partner. */
const withoutBlocks = (text: string) => {
	const kept: Array<string> = []
	const open: Array<number> = []
	const unmatched: Array<number> = []
	for (const [index, line] of text.split("\n").entries()) {
		const match = marker.exec(line)
		if (match === null) {
			if (open.length === 0) kept.push(line)
		} else if ((match[1] ?? match[2]) === undefined) {
			open.push(index + 1)
		} else if (open.pop() === undefined) {
			unmatched.push(index + 1)
		}
	}
	return { text: kept.join("\n"), unmatched: [...unmatched, ...open] }
}

const argument = process.argv[2]
if (argument === "--help" || argument === "-h") {
	console.log(usage)
} else {
	const root = resolve(argument ?? ".")
	// One character for each byte, so files that aren't UTF-8 stay intact too.
	const files = sourceFiles(root).map((path) => {
		const before = readFileSync(path, "latin1")
		return { path, before, ...withoutBlocks(before) }
	})
	const unmatched = files.flatMap((file) => file.unmatched.map((line) => `${file.path}:${line}`))
	const changed = files.filter((file) => file.text !== file.before)
	if (unmatched.length > 0) {
		console.error(`These markers have no partner, so nothing was changed:\n${unmatched.join("\n")}`)
		process.exitCode = 1
	} else if (changed.length === 0) {
		console.log(`No debug blocks below ${root}`)
	} else {
		for (const file of changed) writeFileSync(file.path, file.text, "latin1")
		console.log(`Removed the debug blocks from:\n${changed.map((file) => file.path).join("\n")}`)
	}
}

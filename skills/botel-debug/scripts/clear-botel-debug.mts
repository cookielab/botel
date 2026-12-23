import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { extname, join, resolve } from "node:path"

// Projects hold copies of this file. So it must not contain a marker itself, and it is `.mts`, because Node reads `.ts` as
// CommonJS in some of them.
const usage = `Usage: node clear-botel-debug.mts [directory]

Removes every block that starts with a "#region" and ends with an "#endregion" named "botel debug" from the JavaScript and
TypeScript files below the directory, by default the current one. A marker is a comment on a line of its own. If a marker
has no partner, or a line only resembles one, no file is changed.`

/** A line comment, a block comment, or a block comment in braces, as in JSX. */
const marker = /^\s*(?:\/\/\s*#(?:end)?region botel debug|\/\*+\s*#(?:end)?region botel debug\s*\*+\/|\{\s*\/\*+\s*#(?:end)?region botel debug\s*\*+\/\s*\})\s*$/
const lookalike = /#\s*(?:end)?region\s+botel\s+debug/i
/** After an LF, CRLF or single CR, so that every line keeps its own end. */
const lineEnd = /(?<=\n)|(?<=\r)(?!\n)/
const extensions = new Set([".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"])
const ignored = new Set([".git", "node_modules", "dist", "build", "coverage", ".next", ".turbo"])

const sourceFiles = (directory: string): Array<string> =>
	readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name)
		if (entry.isDirectory()) return ignored.has(entry.name) ? [] : sourceFiles(path)
		return entry.isFile() && extensions.has(extname(entry.name)) ? [path] : []
	})

/** The text without its blocks, and why it isn't safe to remove them, by line. */
const withoutBlocks = (text: string) => {
	const kept: Array<string> = []
	const open: Array<number> = []
	const problems: Array<string> = []
	for (const [index, line] of text.split(lineEnd).entries()) {
		if (marker.test(line)) {
			if (!line.includes("#end")) open.push(index + 1)
			else if (open.pop() === undefined) problems.push(`${index + 1}: this marker has no partner`)
		} else if (lookalike.test(line)) {
			problems.push(`${index + 1}: this is no marker, because it isn't exactly the comment on a line of its own`)
		} else if (open.length === 0) {
			kept.push(line)
		}
	}
	return { text: kept.join(""), problems: [...problems, ...open.map((line) => `${line}: this marker has no partner`)] }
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
	const problems = files.flatMap((file) => file.problems.map((problem) => `${file.path}:${problem}`))
	const changed = files.filter((file) => file.text !== file.before)
	if (problems.length > 0) {
		console.error(`Nothing was changed:\n${problems.join("\n")}`)
		process.exitCode = 1
	} else if (changed.length === 0) {
		console.log(`No debug blocks below ${root}`)
	} else {
		for (const file of changed) {
			try {
				writeFileSync(file.path, file.text, "latin1")
				console.log(`Removed the debug blocks from ${file.path}`)
			} catch (error) {
				console.error(`Could not write ${file.path}: ${error instanceof Error ? error.message : error}`)
				process.exitCode = 1
			}
		}
	}
}

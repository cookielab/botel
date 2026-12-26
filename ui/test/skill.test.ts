import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { expect, onTestFinished, test } from "vitest"

const script = resolve(import.meta.dirname, "../../skills/botel-debug/scripts/clear-botel-debug.mts")

/** Writes the files into a new directory and returns a function that reads one. */
const project = (files: Record<string, string | Buffer>) => {
	const root = mkdtempSync(join(tmpdir(), "botel-clear-"))
	onTestFinished(() => rmSync(root, { recursive: true, force: true }))
	for (const [name, content] of Object.entries(files)) {
		mkdirSync(dirname(join(root, name)), { recursive: true })
		writeFileSync(join(root, name), content)
	}
	return { root, read: (name: string) => readFileSync(join(root, name)) }
}

test("the clean-up script removes marked blocks and nothing else", () => {
	const { root, read } = project({
		"a.ts": "one\r\n\t// #region botel debug\r\n\tlog()\r\n\t// #region botel debug\r\n\t// #endregion botel debug\r\n\t// #endregion botel debug\r\ntwo\r\n",
		"end.ts": "keep()\r\n// #region botel debug\r\nlog()\r\n// #endregion botel debug",
		"src/b.jsx": "<a>\n{/* #region botel debug */}\n<b/>\n{/* #endregion botel debug */}\n</a>",
		"latin.js": Buffer.from([0xe9, 0x0a, ...Buffer.from("// #region botel debug\nx\n// #endregion botel debug\n"), 0xff]),
		// A project can hold a copy of the skill.
		"skills/clear.mts": readFileSync(script),
		"other.ts": "// #region other\nkeep()\n// #endregion other\n",
		"notes.md": "// #region botel debug\n",
		"node_modules/c.js": "// #region botel debug\n",
	})
	execFileSync(process.execPath, [script, root])
	expect(read("a.ts").toString()).toBe("one\r\ntwo\r\n")
	expect(read("end.ts").toString()).toBe("keep()\r\n")
	expect(read("src/b.jsx").toString()).toBe("<a>\n</a>")
	expect([...read("latin.js")]).toEqual([0xe9, 0x0a, 0xff])
	expect(read("skills/clear.mts")).toEqual(readFileSync(script))
	expect(read("other.ts").toString()).toContain("keep()")
	expect(read("notes.md").toString()).toBe("// #region botel debug\n")
	expect(read("node_modules/c.js").toString()).toBe("// #region botel debug\n")
})

test("the clean-up script changes nothing if a marker has no partner or a line only resembles one", () => {
	const start = "// #region botel debug\n"
	const end = "// #endregion botel debug\n"
	const complete = `${start}log()\n${end}`
	const cases: Array<[broken: string, line: number]> = [
		[`a\n${start}b\n`, 2],
		[`a\n${end}b\n`, 2],
		[`${complete}${end}${start}`, 4],
		// A label
		[`${start}log(1)\nIMPORTANT()\n// #region botel debug: B\nlog(2)\n${end}`, 4],
		// Beside code
		[`${start}if (x) {\n} // #endregion botel debug\nIMPORTANT()\nlog(2) // #region botel debug\n${end}`, 3],
		[`/* #region botel debug */ IMPORTANT()\n${complete}`, 1],
		// One brace
		["function f() { /* #region botel debug */\nIMPORTANT()\n/* #endregion botel debug */ }\n", 1],
		["{ /* #region botel debug */\nIMPORTANT()\n/* #endregion botel debug */ }\n", 1],
		// Braces on lines of their own, which end with a single CR
		["function f()\n{\r/* #region botel debug */\r}\n", 3],
		// Spelled differently
		[`${start}log(1)\nIMPORTANT()\n// # Region  botel debug\nlog(2)\n${end}`, 4],
		[`const text = "#region botel debug"\n`, 1],
	]
	for (const [broken, line] of cases) {
		const { root, read } = project({ "a.ts": complete, "b.ts": broken, "c.ts": complete })
		const { status, stderr } = spawnSync(process.execPath, [script, root], { encoding: "utf8" })
		expect([broken, status]).toEqual([broken, 1])
		expect(stderr).toContain(`b.ts:${line}: `)
		expect([read("a.ts"), read("b.ts"), read("c.ts")].map(String)).toEqual([complete, broken, complete])
	}
})

test("the clean-up script runs from a copy of the skill in a project of either module format", () => {
	const copy = `.claude/skills/${basename(script)}`
	for (const type of ["commonjs", "module"]) {
		const { root, read } = project({
			"package.json": JSON.stringify({ type }),
			[copy]: readFileSync(script),
			"a.js": "keep()\n// #region botel debug\n// #endregion botel debug\n",
		})
		execFileSync(process.execPath, [copy, "."], { cwd: root })
		expect(read("a.js").toString()).toBe("keep()\n")
	}
})

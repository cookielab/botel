import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { expect, onTestFinished, test } from "vitest"

const script = resolve(import.meta.dirname, "../../skills/botel-debug/scripts/clear-botel-debug.ts")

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
	const mention = `const text = "// #region botel debug"\n`
	const beside = "/* #region botel debug */ keep()\nkeep()\n/* #endregion botel debug */ keep()\n"
	const { root, read } = project({
		"a.ts": "one\r\n\t// #region botel debug\r\n\tlog()\r\n\t// #region botel debug\r\n\t// #endregion botel debug\r\n\t// #endregion botel debug\r\ntwo\r\n",
		"src/b.jsx": "<a>\n{/* #region botel debug */}\n<b/>\n{/* #endregion botel debug */}\n</a>",
		"latin.js": Buffer.from([0xe9, 0x0a, ...Buffer.from("// #region botel debug\nx\n// #endregion botel debug\n"), 0xff]),
		"mention.ts": mention,
		"beside.ts": beside,
		"other.ts": "// #region other\nkeep()\n// #endregion other\n",
		"notes.md": "// #region botel debug\n",
		"node_modules/c.js": "// #region botel debug\n",
	})
	execFileSync(process.execPath, [script, root])
	expect(read("a.ts").toString()).toBe("one\r\ntwo\r\n")
	expect(read("src/b.jsx").toString()).toBe("<a>\n</a>")
	expect([...read("latin.js")]).toEqual([0xe9, 0x0a, 0xff])
	expect(read("mention.ts").toString()).toBe(mention)
	expect(read("beside.ts").toString()).toBe(beside)
	expect(read("other.ts").toString()).toContain("keep()")
	expect(read("notes.md").toString()).toBe("// #region botel debug\n")
	expect(read("node_modules/c.js").toString()).toBe("// #region botel debug\n")
})

test("the clean-up script changes nothing if a marker has no partner", () => {
	const complete = "// #region botel debug\nlog()\n// #endregion botel debug\n"
	for (const broken of ["a\n// #region botel debug\nb\n", "a\n// #endregion botel debug\nb\n", `${complete}// #endregion botel debug\n// #region botel debug\n`]) {
		const { root, read } = project({ "a.ts": complete, "b.ts": broken, "c.ts": complete })
		const { status, stderr } = spawnSync(process.execPath, [script, root], { encoding: "utf8" })
		expect(status).toBe(1)
		expect(stderr).toContain("b.ts:")
		expect([read("a.ts"), read("b.ts"), read("c.ts")].map(String)).toEqual([complete, broken, complete])
	}
})

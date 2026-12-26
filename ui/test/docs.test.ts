import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { Effect } from "effect"
import { expect, test } from "vitest"
import { startBotel, temporaryDatabase } from "./botel.ts"

const run = Effect.runPromise
const skill = resolve(import.meta.dirname, "../../skills/botel-debug")

test("the skill, its Effect reference and the guides for Blood apps and Sentry SDKs are served as documents", async () => {
	const { url, api } = await startBotel(temporaryDatabase())
	const { docs } = await run(api.docs())
	expect(docs.map((doc) => doc.name)).toEqual(["debug", "effect", "blood", "sentry"])
	const texts = await Promise.all(docs.map(async (doc) => (await fetch(`${url}${doc.path}`)).text()))
	expect(texts).toEqual(["SKILL.md", "references/effect.md", "../../docs/blood-apps.md", "../../docs/sentry-apps.md"].map((file) => readFileSync(join(skill, file), "utf8")))
	expect(await run(api.doc({ params: { name: "effect" } }))).toBe(texts[1])
	expect((await fetch(`${url}/api/docs/other`)).status).toBe(404)
})

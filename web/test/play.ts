import { Effect, type Scope } from "effect"
import type { Renderer } from "effect/ui"
import { HtmlLocator } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"

/** Runs a test of a mounted component. */
export const runPlay = <A, E>(effect: Effect.Effect<A, E, TestHost.TestHost | Renderer.Renderer | Scope.Scope>) =>
	Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(TestHost.layer())))

/** The accessible names of all elements with a role, from top to bottom. */
export const namesOf = (play: { readonly root: { readonly container: TestHost.TestElement } }, role: "row" | "link", name?: RegExp) =>
	HtmlLocator.queryAllByRole(play.root.container, role, name && { name }).map((node) => HtmlLocator.nameOf(play.root.container, node))

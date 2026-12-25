---
name: effect
description: |
  Guide for writing TypeScript code with the Effect library. Use when implementing Effect workflows, services, layers, schemas, configuration, schedules, caches, streams, HTTP clients, or tests.
license: MIT
---

# Effect

Before writing any Effect code, read `node_modules/effect/AGENTS.md` **completely**, and follow the links in the file when required.

If you need to learn more about particular Effect APIs and concepts that the guide doesn't cover, search through the source code in `node_modules/effect/src`.

In a monorepo, `effect` may be installed only in the workspace package that depends on it, not in the monorepo root. Use that package's `node_modules/effect`.

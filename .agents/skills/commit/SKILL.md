---
name: commit
description: Create atomic, minimal Git commits in the Conventional Commits format.
---

# Atomic commit skill

One logical change per commit. Every commit leaves the codebase working.

## Format

```text
<type>(<scope>): <description>
```

- **Types:** `feat` | `fix` | `refactor` | `chore`
- **Subject:** imperative mood, lowercase, no period, max 72 chars
- **Scope:** optional area (e.g., `auth`, `api`, `ui`)
- **Breaking changes:** `feat(api)!: ...` + `BREAKING CHANGE:` footer
- **Body:** optional, explain _why_ not _what_

## Procedure

1. Run `git status` and `git diff`.
2. Group changes into logical units. Split unrelated changes into separate commits.
3. Stage precisely with `git add <file>` (never `git add .` unless all changes are one unit).
4. Verify with `git diff --cached`.
5. Commit:

   ```bash
   git commit -m "<type>(<scope>): <description>"
   ```

6. Repeat for the remaining logical units.

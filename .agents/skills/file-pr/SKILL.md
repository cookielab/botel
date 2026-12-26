---
name: file-pr
description: Use this skill whenever you create a merge request or pull request.
---

# Write merge and pull request descriptions

Each description should cover four things:

- A brief summary of the problem it solves.
- A brief summary of how it solves the problem.
- Any decisions you made without user input and why. If there were none, say so.
- Evidence that the change solves the problem, such as tests.

## Measurements

Include performance and efficiency measurements in the description whenever the change can affect them.

## Screenshots

If the change affects anything a user sees, the evidence must include before-and-after screenshots of each affected screen. Use a short video or GIF for a change to a flow. Take them from the running app, for example with Playwright. If you can't capture them, say why in the description.

Embed each returned URL in the description as `![before](<url>)`, then update the PR.

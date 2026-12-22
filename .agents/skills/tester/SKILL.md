---
name: tester
description: Use this skill whenever you write tests.
---

# Writing tests

Before adding a test, name the observable behavior, the regression it would catch, and the gap in the existing suite. Take the expected result from the requirement, a worked example, or a documented invariant. Exercise the code through the interface its callers use.

For a bug fix, run the same test on the buggy and fixed code. Show that it fails at the intended assertion on the buggy version. For a behavior-preserving refactor, run the existing tests before and after. If a test breaks, identify whether behavior changed or the test depended on an internal detail before editing the assertion.

Write unit tests only for critical parts. Cover most functions with integration tests, end-to-end tests, or formal verification.

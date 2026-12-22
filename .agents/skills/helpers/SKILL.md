---
name: helpers
description: >-
  Multi-model helper council (code reviewer, security reviewer, simplificator, decisioner) with scored rounds. Use when the user or agent says "helper", "use helpers", "code review helper", "security helper", "simplificator" or "decisioner". Do NOT load for ordinary single-agent reviews or questions that don't mention helpers.
---

# Helpers

There are multiple helpers that can help you generate better code.

Before an audit, address outstanding PR comments, fix known issues, and run relevant checks. Give the council the updated implementation with the known issues fixed. If the user wants to discard the implementation and explore new ideas, skip fixes to code being replaced.

Bring in two delegates to help with the user's request, usually for review or feedback, or an automated decision. Use one strong model from each of two different providers, at high reasoning effort. If the user's instructions name council members, use those. Otherwise, pick the latest flagship model from each provider, such as Claude Opus and GPT Sol.

In T3 Code, use `orchestrator_capabilities` to resolve the models, then `delegate_task` to start one delegate per model in parallel. Elsewhere, use the harness's subagent tools. If you cannot reach two providers, or a named member is unavailable, report it instead of substituting.

Give each delegate the request and relevant context. Keep their work read-only when they review, give feedback, or help you make a decision. Collect their responses and summarize the useful findings, disagreements, and recommended next steps.

- [Code reviewer](./HELPER-CODE-REVIEWER.md) has a maximum of 3 rounds.
- [Security reviewer](./HELPER-SECURITY-REVIEWER.md) has a maximum of 5 rounds.
- [Decisioner](./HELPER-DECISIONER.md) has a maximum of 5 rounds.

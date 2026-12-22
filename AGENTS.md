# Botel

This is a rewrite of [Motel](https://github.com/kitlangton/motel) to [Blood](https://github.com/anomalyco/blood).

With SQLite as storage and integrated support for Sentry protocol and metrics so even frontend can be connected to it.

We should dogfood this project. So this project it self should use Botel for observability.

## Phases

1. Motel port (1:1 code + tests to Blood)
2. Adopation to blood ecosystem
3. Metrics support
4. Sentry support (Sentry SDK as frontend this is backend)

## Documentation and context

All researches and other stuff thats worth of preserving you should store in `./docs/`.

## Workflow

Always split work into small chunks and deliver each one in a merge request or pull request. Then babysit each request and merge it into `main`.

Use atomic commits.

## Development

Before you start work, think through the problem, do some research, and write a spec that defines the intended result. When you finish, verify that the result meets the spec.

Follow existing patterns and make the smallest readable change that solves the problem. Before wrapping up, trim the diff to what the task requires.

Mise manages the Blood compiler. Ignore the install and update steps in the `blood` skill and follow `./docs/toolchain.md`.

## Helpers

The skills include helpers for development.

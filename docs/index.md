---
title: 'Stately Test'
description: 'Test any app with a model. Generate event sequences, check them against your implementation, and replay every failure.'
---

`@statelyai/test` is a model-based testing library. You describe the behavior you expect as a model. The library generates event sequences from the model, sends each sequence to the model and to your implementation, and fails when the two disagree or when a property you declared stops holding.

The implementation, called the system under test (SUT), can be anything you can drive from a test: a React component, a web page through Playwright, an HTTP API, a CLI, or a plain object. It does not need to use XState.

Models are usually state machines written with [XState](https://github.com/statelyai/xstate) v6, which gives you graph paths and coverage. A [standalone model](./standalone-models.md) written as plain TypeScript functions works too.

```bash
pnpm add -D @statelyai/test@beta xstate@beta fast-check
```

## Two ways to generate tests

- `testPaths()` walks the machine's state graph and runs every path it finds.
- `propertyTest()` generates random sequences with [fast-check](https://fast-check.dev) and shrinks a failing one to a minimal counterexample.

Both take the same `events` and `sut` options, return the same coverage object, and throw the same `ModelTestFailureError`. See [`testPaths()` or `propertyTest()`](./concepts.md#testpaths-or-propertytest) to choose.

## Where to start

- [Quick start](./quick-start.md): test a cart against its model.
- [Concepts](./concepts.md): models, oracles, modes, and coverage.
- [Test a web page with Playwright](./playwright.md).
- [Cart example](https://github.com/statelyai/test/tree/main/examples/property-testing-cart): a complete project, with a deliberate bug and its replay.
- [API reference](./reference.md): every option.

`@statelyai/test` was previously published as `@xstate/test`. See [Migrate from `@xstate/test`](./migration.md).

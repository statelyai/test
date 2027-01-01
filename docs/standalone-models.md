---
title: 'Standalone models'
description: 'Write a model as plain TypeScript functions with createTestModel(), without a state machine.'
---

<!-- Standalone model methods and driver from src/model.ts; OpenCode example from test/openCodeModel.ts. -->

Use the experimental `createTestModel()` API for a pure specification written
with TypeScript functions. Import it from `@statelyai/test/paths` or
`@statelyai/test`.

| Model member | Purpose |
| --- | --- |
| `initial()` | Returns the initial model state. |
| `choices(state)` | Returns the exact enabled events, including payloads. Return an empty array when no events are enabled. |
| `step(state, event)` | Returns the next model state without mutating the current state. |
| `observe(state)` | Returns the expected observable behavior. |
| `check(state)` | Optionally throws to report an invariant violation. |

`model.test()` runs each exact choice from every reachable state. It takes
one shortest path to the choice's source state, then sends the choice's event.
Choices with the same destination each get a run, including events that leave
the state unchanged. Use deterministic, JSON-serializable states and events.
If later behavior depends on how a state was reached, include that history
in the model state. Pass `limit` to cap the number of planned paths, including
the initial state check.

Pass `sut` to compare the model with an implementation. It creates a fresh
driver for each path. The driver exposes `send(event)` and `read()`, and can
provide `settle()` and `dispose()`. The runner compares `read()` with
`observe(state)` at the initial state and after each event.

The [two-script OpenCode model](https://github.com/statelyai/test/blob/main/test/openCodeModel.ts) enumerates actions for
each eligible script ID. It lists Ctrl+B and the 10-second timeout as
separate choices that both move a script to the background. Its
[test](https://github.com/statelyai/test/blob/main/test/model.test.ts) checks that either handoff can fail independently
and records a duplicate background completion notice as a JSON fixture.
Pass that fixture to `model.replay(fixture, { sut })` to replay the recorded
event sequence. It resolves with the `ModelTestFailureError` when the replay
fails at the recorded step, and throws when nothing fails or a different step
fails. A different bug at the same step also resolves, so check the error's
`cause`. See [Replay a failure](./failures.md#replay-a-failure). Use
`expect: 'pass'` to check the fixed driver against the same fixture.

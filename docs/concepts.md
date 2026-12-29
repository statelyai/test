---
title: 'Concepts'
description: 'How a model, a system under test, oracles, modes and coverage fit together in @statelyai/test.'
---

## Model and system under test

The **model** is an XState machine that describes the expected behavior. The
**system under test** (SUT) is the code being tested: a class, a store, a
service, or a web page. A run starts both, sends them the same events, and
checks them after every **stable step**, which is the point at which an event
or command has been fully processed.

The model runs in memory. By default it is stepped through XState's pure
`transition()` function, so no actions run and no actors start.

## The `sut` option

`sut` describes the system under test. Both entry points accept the same
shape:

```ts
sut: {
  create: () => {
    const cart = createCart();
    return {
      send: (event) => { /* perform the event */ },
      read: () => cart.items(),
      dispose: () => { /* tear down */ }
    };
  },
  projectModel: (snapshot) => snapshot.context.items
}
```

`create()` runs once per run: once per generated sequence, per shrink attempt,
or per path. The session it returns is disposed at the end of the run, whether
the run passed or failed. After every stable step, the runner compares
`projectSut(read())` with `projectModel(snapshot)` using `equivalent`, which
defaults to structural, key-order-insensitive deep equality. Provide both
`read()` and `projectModel()` for observation comparison. Use
`assertTestCoverage(coverage, { sutComparisons: 1 })` to require at least one
comparison. For a projection-only replay, require one comparison for the
initial state and one for each event. Assertion-only tests can omit the
projection.

The [session members](./reference.md#sut) are listed in the reference.

## Oracles

An **oracle** decides whether a step is correct. Every oracle runs on every
stable step:

| Oracle | Option | Fails when |
| --- | --- | --- |
| Invariant | `invariant` | The function throws. |
| Temporal property | `temporal` | An `always`, `never`, `eventually`, `until`, `respond`, or `monitor` property is violated, or is stuck when the run ends. |
| SUT comparison | `sut.projectModel` with `session.read` | The SUT's observation differs from the model's projection. |
| State assertions | `states`, `session.states`, `meta.test` | An assertion for a matching state throws. |
| SUT check | `session.check` | The function throws, such as the page oracles of `@statelyai/test/playwright`. |
| Reference implementation | `reference` | A second implementation of the same logic disagrees with the model. |

Two oracles are checked once, when the campaign ends, and fail it with a
`TestCampaignError`:

| Oracle | Option | Fails when |
| --- | --- | --- |
| `sometimes` property | `temporal` | The predicate held on no step of any run. |
| Reachability | `reachable` | No run entered a listed state. |

`states` is keyed by state value (`'shopping'`, `'form.email'`), by state node
id (`'#cart.shopping'`), or `'*'`, which runs when no other key matches. A
`states` map on the session replaces the top-level one. Functions in a state
node's `meta.test` run too, and receive the session and the snapshot.

## Modes

`mode` decides how the model runs:

- `'pure'` (the default) steps the machine through `transition()`. No action
  runs and no invoked actor starts. Invoke results and `after` delays are
  reached only by sending the internal events for them.
- `'executed'` runs the machine as a real actor on a `SimulatedClock`. Invoked
  and spawned actors start, `onDone` and `onError` fire, and `after`
  transitions fire when the clock is advanced. A SUT session with an
  `advance(ms)` hook is advanced by the same amount.

See [Steer invoked services](./services-and-timers.md#steer-invoked-services) and
[Test delayed transitions](./services-and-timers.md#test-delayed-transitions).

## `testPaths()` or `propertyTest()`

| | `testPaths()` | `propertyTest()` |
| --- | --- | --- |
| Sequences | Paths through the reachable state graph | Random sequences |
| Payloads | Sampled once before traversal, `samples` per case | Generated per run |
| On failure | Throws on the first failing path | Throws a shrunk counterexample |
| `onDone`, `onError`, `after` | Traversed as internal events | Reached with `mode: 'executed'` |
| Budget | Every path | `numRuns`, or `until` with `maxRuns` |
| Offline suites | No | `generateTestSuite()` |

Use `testPaths()` when the reachable graph is finite and you want every path
through it. Use `propertyTest()` when payloads, ordering, or timing matter, or
when the graph is too large to enumerate.

## Coverage

Both entry points resolve with `{ coverage }`. Coverage counts what the runs
exercised across these dimensions: `states`, `stateNodes`, `configurations`,
`statuses`, `eventTypes`, `transitions`, `transitionTargets`,
`transitionPairs`, `requirements`, and `frontiers`. Each dimension sorts its
ids into `covered`, `uncovered`, `unreachable`, and `unknown`. Transition hits
come from the microsteps XState took, not from the states that were visited.

A function transition, such as `on: { SUBMIT: ({ event }) => ... }`, is one
transition definition with one id in `transitions`, whichever target it
returns. `transitionTargets` records each transition together with the target
state nodes it resolved to, so each branch of a function transition gets its
own id. Static transitions are declared up front with their config targets.
Function transition branches are added when a run takes them: a branch that no
run took is not listed in `uncovered`, and the dimension's total grows as runs
take new branches.

Ids are built from targets, not from return statements. Two branches of one
function transition that return the same targets share an id. To tell them
apart, use [source-backed transition coverage](https://github.com/statelyai/xstate/blob/next/docs/model-based-testing.md#source-backed-transition-coverage).

Reachability is computed from config targets, starting at the initial state.
A state node that only a function transition targets is `unknown` until a run
visits it, and so are the transitions out of it. A state node that only a
`start` snapshot activates is `unreachable` until a run visits it. Once a run
visits a state node, even one it leaves within the same step, that node, the
state nodes reachable from it through config targets, and the transitions out
of them are `uncovered` until a run covers them. Parts of the machine that no
run reached keep their `unreachable` or `unknown` status. `stateNodes` counts
only settled snapshots, so a state node that runs only pass through stays
`uncovered`. When a run takes a transition to a history state, only its settled
snapshots count as visits, because the state nodes it enters depend on the
saved history.

Coverage is relative to the events you supplied and the bounds you set. Full
transition coverage means every declared transition was taken at least once,
not that every behavior was tested. See [Coverage](./reference.md#coverage) in the
reference.

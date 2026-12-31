---
title: 'Services and timers'
description: 'Control invoked services, follow outcomes from the system under test, and test delayed transitions.'
---

## Steer invoked services

Run the machine with `mode: 'executed'` to reach `onDone` and `onError`
transitions. Replace real services with `actors` or `outcomes`, so a run
never reaches the network.

`actors` substitutes fixed logic through `machine.provide({ actors })`:

```ts
await propertyTest(orderMachine, {
  mode: 'executed',
  actors: {
    chargeCard: createAsyncLogic({ run: async () => ({ id: 'ch_1' }) })
  },
  events: { SUBMIT: fc.constant({}) }
});
```

`outcomes` replaces a named invoke source with a stub. The stub stays pending
until the run generates an `outcome` command for it, so fast-check chooses the
result and when it arrives, and shrinks both:

```ts
await propertyTest(orderMachine, {
  mode: 'executed',
  outcomes: {
    chargeCard: fc.oneof(
      fc.record({ ok: fc.constant(true as const), output: fc.record({ id: fc.string() }) }),
      fc.record({ ok: fc.constant(false as const), error: fc.constant('declined') })
    )
  },
  events: { SUBMIT: fc.constant({}) }
});
```

An outcome is `{ ok: true, output }` or `{ ok: false, error }`. A stub that
never receives an outcome stays pending, and the run ends with the machine in
the invoking state. `propertyTest()` rejects `actors` and `outcomes` in pure
mode.

`testPaths()` already traverses `onDone` and `onError`: the state graph
contains `xstate.done.actor` and `xstate.error.actor` transitions. It samples
`outcomes` the same way it samples `events`:

- In pure mode, it sends the internal event with the sampled `output` or
  `error` as its payload.
- In executed mode, it stubs every invoke source a path resolves and resolves
  the stub with the sampled outcome for the branch the path took. A branch
  with no matching outcome gets a synthesized one: `{ ok: true, output: undefined }`
  or `{ ok: false, error: new Error('generated failure') }`.

A source named in `outcomes` needs no implementation in either mode.

```ts
const { coverage } = await testPaths(orderMachine, {
  mode: 'executed',
  outcomes: {
    chargeCard: fc.constant({ ok: true as const, output: { id: 'ch_1' } })
  }
});
```

This run reaches `declined` too: no `ok: false` outcome is declared, so the
error branch resolves with a synthesized failure.

Executed mode is deterministic for everything that goes through the actor
system and the simulated clock. Real network calls, timers created outside the
actor clock, `Date.now()`, and `Math.random()` are not intercepted. A step
settles once the actor system has produced no new events for two consecutive
macrotask turns. An invoked actor whose promise is still pending at that point
is listed in the step's `pendingActors`, and
`coverage.exploration.pendingActorSteps` counts such steps: its result may
land in a later step.

## Follow outcomes from the system under test

Use `sut.create().receive({ signal })` with `propertyTest()` when an
observation needs to advance the model. For example, model `FLIP` entering
`flipping`. Define ordinary transitions for `HEADS` and `TAILS` out of that
state. Only the `HEADS` branch handles `CLAIM_PRIZE`.

```ts
await propertyTest(coinMachine, {
  events: {
    FLIP: { generate: fc.constant({}), when: ({ snapshot, event }) => snapshot.can(event) },
    CLAIM_PRIZE: { generate: fc.constant({}), when: ({ snapshot, event }) => snapshot.can(event) }
  },
  sut: {
    create: () => ({
      send: (event) => driver.send(event),
      receive: ({ signal }) => driver.nextOutput(signal)
    })
  }
});
```

With `receive()`, the explicit `events` entries are the generated inputs.
The runner applies a ready output before the next input. When the model has
output transitions and no configured input transition, it waits up to one
second for an output. In a mixed state, the runner can send the next input
while the receive is pending. The SUT session should deliver outputs in order
and honor the signal so pending reads can be cancelled. Keep `read()` for
snapshot comparison. The runner defers comparison while it awaits a model
output.

For live runs, any output the current model allows can advance it. Replays
check the recorded output before proceeding. A different legal output raises
`ReplayNotReproducedError` with both events. An output the model disallows
raises `ModelTestFailureError`. Control the SUT's outcome or schedule in the
adapter when you need to reproduce an exact path. Observable outputs count
toward model transition coverage.

## Test delayed transitions

In executed mode, time moves only through `advance` commands. With
`propertyTest()`, configure a generator for them:

```ts
await propertyTest(orderMachine, {
  mode: 'executed',
  outcomes: { chargeCard: fc.constant({ ok: true as const, output: { id: 'ch_1' } }) },
  events: { SUBMIT: fc.constant({}) },
  commands: { advance: fc.integer({ min: 1_000, max: 10_000 }) }
});
```

`testPaths()` needs no configuration. Traversal offers only the `after`
transition that is due first, counting the time already spent in enclosing
states. In executed mode, each `xstate.after` step advances the clock to that
timer's due time, read from the actor's scheduler, so a delay computed at
runtime works too.

Paths from `xstate/graph` can list these events themselves. In executed mode,
`testPaths()` stubs the invoked actor with the listed result, so the real
service does not run. The actor must be registered by name in `actors`;
otherwise `testPaths()` throws before it runs any path.
`actorId` is the invoke's `id`, which defaults to the state's id and a number:

```ts
import { getShortestPaths } from 'xstate/graph';

const paths = getShortestPaths(orderMachine, {
  events: [
    { type: 'SUBMIT' },
    {
      type: 'xstate.done.actor',
      actorId: 'order.charging:0',
      output: { id: 'ch_1' }
    }
  ]
});

await testPaths(orderMachine, { mode: 'executed', paths });
```

When several running actors share a source, `actorId` decides which one gets
the result.

`propertyTest()` accepts the same paths as `frontiers`. In executed mode,
declare the sources they resolve in `outcomes`. The frontier's own results are
used up to its end, and generated ones after it:

```ts
await propertyTest(orderMachine, {
  mode: 'executed',
  outcomes: { chargeCard: fc.constant({ ok: true as const, output: { id: 'ch_2' } }) },
  events: { SUBMIT: fc.constant({}) },
  frontiers: paths
});
```

A source that is not in `outcomes` runs its real actor. The run fails with
`Frontier not reached` if that leads to a different state. It also fails if a
path takes a delay before one that is due earlier.

In executed mode, the runner also calls `session.advance(ms)` with the same
amount before it compares the SUT with the model, so a SUT on fake timers or a
deterministic simulation runtime keeps time with the model. Events the hook
returns are not applied to the model: the model's own clock decides which
delayed transitions fire.

In pure mode, the model has no clock. A SUT that owns its clock can implement
`session.advance(ms)` and return the events that fired; the runner applies
them to the model before the next comparison.

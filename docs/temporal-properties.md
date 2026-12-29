---
title: 'Temporal properties'
description: 'Check what must eventually, always or never happen, on test runs or on the model itself.'
---

## Check liveness and reachability

`always` and `never` check every step. Three more checks cover behavior that
must happen:

- `respond` requires every step on which `trigger` holds to be followed,
  within `within` steps, by a step on which `response` holds. The response may
  hold on the trigger step itself.
- `sometimes` requires the predicate to hold on at least one step of at least
  one run. A run in which it never holds does not fail; the campaign fails
  when no run satisfied it.
- `reachable` lists states that at least one run must enter, as state values,
  state node ids, or tags.

This cart machine invokes `pay` from a `paying` state, which moves to `done`
on success and back to `shopping` on failure, as in the
[cart example](https://github.com/statelyai/test/tree/main/examples/property-testing-cart):

```ts
const whileShopping = ({ snapshot }) => snapshot.matches('shopping');

await propertyTest(cartMachine, {
  events: {
    ADD: { generate: fc.record({ sku }), when: whileShopping },
    CHECKOUT: { generate: fc.constant({}), when: whileShopping }
  },
  mode: 'executed',
  outcomes: {
    pay: fc.oneof(
      fc.constant({ ok: true as const, output: {} }),
      fc.constant({ ok: false as const, error: 'declined' })
    )
  },
  temporal: [
    {
      type: 'respond',
      id: 'payment-settles',
      within: 1,
      trigger: ({ snapshot }) => snapshot.matches('paying'),
      response: ({ snapshot }) => !snapshot.matches('paying')
    },
    {
      type: 'sometimes',
      id: 'declined',
      predicate: ({ snapshot }) => snapshot.context.lastError !== null
    }
  ],
  reachable: ['#cart.done']
});
```

`payment-settles` holds because `when` offers the cart's events only while
shopping: after `CHECKOUT`, the next step is the payment's outcome. Without
`when`, an `ADD` the machine ignores while paying would be a step without a
response.

When no run satisfies a `sometimes` property or enters a `reachable` state,
the campaign throws a `TestCampaignError`:

```
Campaign assertions failed:
  - sometimes "declined" did not hold in 100 run(s)
  - reachable "#cart.done" was not entered in 100 run(s)
```

`coverage.temporal.counts` records, per property, how many runs satisfied it,
failed it, and ended before it was decided. A `reachable` target appears as
`reachable:<target>`.

A bounded property whose `within` is larger than the longest sequence a
campaign can produce can never fail. The campaign lists it in
`coverage.temporal.warnings`, and `formatTestCoverage()` prints the warning
under `temporal`:

```
temporal: 1 satisfied, 0 failed, 0 inconclusive
  - checks-out: 2 satisfied, 0 failed, 23 inconclusive
  warning: eventually "checks-out" has within 20, but the longest sequence is 10 steps, so it can never fail
```

The longest sequence is `maxCommands` for `propertyTest()`, plus the longest
frontier prefix, and the longest path for `testPaths()`.

## Finish a run before deciding

A random run can end in the middle of something: right after `CHECKOUT`,
with the payment still in flight. Deciding `respond` or `eventually` there
would blame the system for a run that was cut short. So when a run ends with
a property still waiting, the runner drains it first. In executed mode it
keeps stepping with environment steps only, never new input:

1. A stub from `outcomes` that is still waiting receives an outcome, drawn
   from its generator with a fixed seed.
2. Otherwise the simulated clock advances to the next due delay.
3. Under an eventual [`sut.agreement`](./reference.md#sut), a quiet model gets a
   `checkpoint('drain')` step that settles and reads the SUT again.

It stops when nothing is waiting, when the system is quiet (nothing left but
new input), or after `drain.maxSteps` steps (default 10). Then each open
property is decided: still waiting on a quiet system is **stuck** and fails,
and still waiting when the drain ran out is **inconclusive**. Pure-mode
models have no clock or actors of their own, so they are quiet at once.

With draining, `payment-settles` from [Check liveness and reachability](#check-liveness-and-reachability) needs no
`within`:

```ts
await propertyTest(cartMachine, {
  events,
  mode: 'executed',
  outcomes: { pay },
  temporal: [
    {
      type: 'respond',
      id: 'payment-settles',
      trigger: ({ snapshot }) => snapshot.matches('paying'),
      response: ({ snapshot }) => !snapshot.matches('paying')
    }
  ]
});
```

Drain steps are part of the trace and the fixture, marked `drain`, and
`coverage.exploration.drainSteps` counts them:

```
3. drain outcome pay {"ok":true,"output":{}} -> {"value":"done",...}
```

An unbounded `eventually` that only new input can satisfy, such as
"eventually checks out", fails as stuck on the empty run. The summary says
so and suggests `sometimes` or `reachable`, which say "some run gets there".
Pass `drain: false` to decide at the last generated step instead.

## Bound a property in time

`within` takes `{ ms }` as well as steps. In executed mode the bound is on the
simulated clock, so it is deterministic:

```ts
await propertyTest(toastMachine, {
  mode: 'executed',
  events: { SAVE: fc.constant({}) },
  temporal: [
    {
      type: 'respond',
      id: 'toast-clears',
      within: { ms: 5000 },
      trigger: ({ snapshot }) => snapshot.matches('toast'),
      response: ({ snapshot }) => !snapshot.matches('toast')
    }
  ]
});
```

A step bound counts generated steps, including events the model ignores, so
it measures the generator as much as the system. Prefer `{ ms }` for
deadlines.

## Check properties of the SUT

Temporal predicates receive `observation`, the SUT's `read()` after
`projectSut`, so a property can cover what the model leaves out:

```ts
await propertyTest(formMachine, {
  events,
  sut: formSut,
  temporal: [
    {
      type: 'never',
      id: 'no-double-spinner',
      // `observation` is `unknown`: it is whatever `read()` returns.
      predicate: ({ observation }) =>
        (observation as { spinners: number }).spinners > 1
    }
  ]
});
```

For a SUT that catches up with the model asynchronously, set
`sut.agreement`. Each observation may then match the model's projection
from any of the last `within` steps, and the run must end with the SUT
caught up:

```ts
await propertyTest(counterMachine, {
  events,
  sut: { ...replicatedCounterSut, agreement: { within: 2 } }
});
```

## Write a property as a monitor machine

For a property the six built-in types can't say, such as "never shipped
before paid" or "A, then B, then C", write a small machine that watches the
run. It receives a `test.step` event on every stable step. A state tagged
`'violation'` fails the run at once. A state tagged `'hot'` means the
monitor is waiting for something: ending the run there fails it as stuck.

```ts
const paidBeforeShipped = createMachine({
  id: 'paidBeforeShipped',
  schemas: { events: { 'test.step': types<{ snapshot: OrderSnapshot }>() } },
  initial: 'unpaid',
  states: {
    unpaid: {
      on: {
        'test.step': ({ event }) =>
          event.snapshot.matches('shipped')
            ? { target: 'violated' }
            : event.snapshot.matches('paid')
              ? { target: 'paid' }
              : undefined
      }
    },
    paid: {},
    violated: { tags: ['violation'] }
  }
});

await propertyTest(orderMachine, {
  events,
  temporal: [
    { type: 'monitor', id: 'paid-before-shipped', machine: paidBeforeShipped }
  ]
});
```

## Prove properties on the model

A property that reads only the model (`snapshot`, `previousSnapshot`,
`initialSnapshot`, `event`) is a property of the model. `checkModel()`
decides it on the model's state graph instead of sampling runs, before any
SUT is involved:

```ts
import { checkModel } from '@statelyai/test';

const result = await checkModel(cartMachine, {
  temporal: [
    {
      type: 'respond',
      id: 'payment-settles',
      trigger: ({ snapshot }) => snapshot.matches('paying'),
      response: ({ snapshot }) => !snapshot.matches('paying')
    },
    {
      type: 'eventually',
      id: 'checks-out',
      predicate: ({ snapshot }) => snapshot.matches('done')
    }
  ]
});

result.holds; // ['payment-settles']
result.violations[0].message;
// 'eventually "checks-out" can wait forever: from the initial state,
//  nothing but new input could satisfy it'
```

`always` and `never` come back with the shortest path to a violating step,
and `sometimes` fails when no reachable step satisfies it. Unbounded
`eventually`, `until` and `respond` are liveness properties: a violation is
a lasso, a `prefix` of events to a place where the run can stop (`idle`) or
a `cycle` it can repeat forever without satisfying the property.

By default, invoke results and delays are weakly fair (`fairness:
'environment'`): one that stays possible eventually happens, while input is
never assumed. With `fairness: 'none'`, a pending result may never arrive.

| Option | Default | Description |
| --- | --- | --- |
| `temporal` | required | The properties. Bounded (`within`) and `monitor` properties are listed in `result.skipped`. |
| `cases` | none | Payloads per event type, as in `xstate/graph`. |
| `input` | none | Machine input. |
| `maxStates` | `10000` | The most states to explore. A larger graph sets `result.truncated`. |
| `fairness` | `'environment'` | `'environment'` or `'none'`. |

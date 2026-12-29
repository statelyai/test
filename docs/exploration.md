---
title: 'Steer exploration'
description: 'Weight events, start from frontiers or snapshots, search toward a target, and write a custom adapter.'
---

The examples use `cartMachine`, `events`, and `cartSut` from the [quick start](./quick-start.md).

These `propertyTest()` options change which sequences a campaign generates.

`weight` on an event case or command changes how often it is drawn, relative
to the others:

```ts
events: {
  ADD: { generate: fc.record({ sku }), weight: 5 },
  REMOVE: fc.record({ sku }),
  CHECKOUT: { generate: fc.constant({}), weight: 0.5 }
}
```

`frontiers` starts runs from paths that reach a state of interest. The prefix
is replayed as-is, and shrinking only shortens the generated continuation:

<!-- graph frontier samples from packages/core/src/graph/types.ts and the cart event schema in quick-start.md -->

```ts
import { getShortestPaths } from 'xstate/graph';

await propertyTest(cartMachine, {
  events,
  frontiers: {
    paths: getShortestPaths(cartMachine, {
      events: {
        ADD: [{ sku: 'apple' }],
        REMOVE: [{ sku: 'apple' }]
      },
      toState: (snapshot) => Object.keys(snapshot.context.items).length > 0,
      stopWhen: (snapshot) =>
        Object.values(snapshot.context.items).some((qty) => qty >= 2)
    }),
    runsPerFrontier: 50
  }
});
```

`frontiers: 'auto'` does this for coverage. Between batches, it finds the
shortest path to each state node that still owns an uncovered transition and
uses those paths as prefixes. Combine it with `until`:

```ts
await propertyTest(cartMachine, {
  events,
  frontiers: 'auto',
  until: { transitions: 1 },
  maxRuns: 200
});
```

`swarm: true` enables a seeded random subset of at least half the event cases
in each run, so frequent events do not crowd out rare combinations. The
enabled cases are recorded on the trace and the fixture, and are frozen while
a failure shrinks.

`target` hill-climbs toward high values of a number. With
`frontiers: { strategy: 'target' }`, the prefixes that reached the best values
become the next batch's frontiers:

```ts
const { coverage } = await propertyTest(cartMachine, {
  events,
  target: ({ snapshot }) => snapshot.context.items.apple ?? 0,
  frontiers: { strategy: 'target' },
  until: (coverage) => coverage.exploration.target.best >= 8,
  maxRuns: 400
});
```

## Start from a snapshot or input

`input` is passed to the machine's initial transition in every run. `start`
starts every run from an existing snapshot instead, and requires
`serializeSnapshot` so fixtures can record the start:

```ts
const [cartWithApple] = transition(
  cartMachine,
  initialTransition(cartMachine)[0],
  { type: 'ADD', sku: 'apple' }
);

await propertyTest(cartMachine, {
  events,
  start: {
    snapshot: cartWithApple,
    serializeSnapshot: (snapshot) => snapshot.context
  }
});
```

Replaying such a fixture requires `restoreSnapshot`, which turns the recorded
value back into a snapshot.

## Write a custom adapter

`propertyTest()` uses the built-in fast-check adapter unless you pass
`adapter`: an object with a
`run(request)` method that drives runners and returns a result. See
[`TestAdapter`](./reference.md#testadapter) in the reference for the request and the runner
lifecycle, and
[`test/randomAdapter.ts`](https://github.com/statelyai/test/blob/main/test/randomAdapter.ts) for a dependency-free
adapter without shrinking.

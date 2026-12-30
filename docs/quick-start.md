---
title: 'Quick start'
description: 'Install @statelyai/test and test a cart against its model with random sequences and graph paths.'
---

## Installation

```bash
pnpm add -D @statelyai/test@beta fast-check xstate@beta
```

`fast-check` is needed for the root `@statelyai/test` import. The
[`@statelyai/test/paths` entry point](#run-tests-without-fast-check) works
without it. `xstate` is a dependency of `@statelyai/test`; install it yourself
to write models with `createMachine()`, and keep it on the same v6 beta so
both share one copy. Install the optional peers needed by the integrations you
use:

| Package | Needed for |
| --- | --- |
| `zod` (v3.25+ or v4) | Deriving event generators from Zod event schemas. |
| `effect` (v4) | Deriving event generators from Effect Schemas, through `@statelyai/test/effect-schema`. |
| `@playwright/test` or `playwright` (1.40+) | `@statelyai/test/playwright`. |

## Write the model

This guide tests a hand-written cart against a cart machine, first with
`propertyTest()` and then with `testPaths()`.

The machine is the model. It says what the cart must do:

```ts
// cart.machine.ts
import { createMachine, types } from 'xstate';

export const cartMachine = createMachine({
  id: 'cart',
  schemas: {
    context: types<{ items: Record<string, number> }>(),
    events: {
      ADD: types<{ sku: string }>(),
      REMOVE: types<{ sku: string }>(),
      CHECKOUT: types<{}>()
    }
  },
  context: { items: {} },
  initial: 'shopping',
  states: {
    shopping: {
      on: {
        ADD: ({ context, event }) => ({
          context: {
            items: {
              ...context.items,
              [event.sku]: (context.items[event.sku] ?? 0) + 1
            }
          }
        }),
        REMOVE: ({ context, event }) => {
          const { [event.sku]: _removed, ...items } = context.items;
          return { context: { items } };
        },
        CHECKOUT: ({ context }) =>
          Object.keys(context.items).length
            ? { target: 'checkedOut' }
            : undefined
      }
    },
    checkedOut: { type: 'final' }
  }
});
```

The implementation is the code under test:

```ts
// cart.ts
export function createCart() {
  const items: Record<string, number> = {};
  return {
    add: (sku: string) => {
      items[sku] = (items[sku] ?? 0) + 1;
    },
    remove: (sku: string) => {
      delete items[sku];
    },
    items: () => ({ ...items })
  };
}
```

## Describe the events and the SUT

The runner's `events` map generates payloads. The SUT's `events` map
performs the generated events against a fresh cart for each run.

```ts
// cart.test.ts
import * as fc from 'fast-check';
import { createSut, formatTestCoverage, propertyTest } from '@statelyai/test';
import { createCart } from './cart';
import { cartMachine } from './cart.machine';

const sku = fc.constantFrom('apple', 'pear');
const events = {
  ADD: fc.record({ sku }),
  REMOVE: fc.record({ sku }),
  CHECKOUT: fc.constant({})
};

const cartSut = createSut(cartMachine, {
  create: () => {
    const cart = createCart();
    return {
      events: {
        ADD: ({ sku }) => cart.add(sku),
        REMOVE: ({ sku }) => cart.remove(sku),
        CHECKOUT: () => {} // Checkout leaves the cart's items unchanged.
      },
      read: () => cart.items()
    };
  },
  projectModel: (snapshot) => snapshot.context.items
});
```

## Generate random sequences with `propertyTest()`

```ts
test('the cart matches the model', async () => {
  const { coverage } = await propertyTest(cartMachine, {
    seed: 1,
    numRuns: 100,
    events,
    sut: cartSut
  });
  console.log(formatTestCoverage(coverage));
});
```

`propertyTest()` generates 100 sequences of `ADD`, `REMOVE`, and `CHECKOUT`.
For every step, it applies the event to the machine, sends it to the cart
through its event handler, and compares `read()` with `projectModel(snapshot)`.
The printed coverage starts with:

```
Test coverage

states: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
stateNodes: 3/3 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
configurations: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
statuses: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
eventTypes: 4/4 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
transitions: 3/3 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
...
event cases:
  - ADD / default: 154 generated, 115 applicable, 115 executed, 39 ignored
  - CHECKOUT / default: 170 generated, 126 applicable, 126 executed, 44 ignored
  - REMOVE / default: 147 generated, 112 applicable, 112 executed, 35 ignored
```

An event case is `ignored` when it is not applicable to the current step. Here,
that is every event generated after `CHECKOUT` reaches the final `checkedOut`
state and the actor stops. A case is also inapplicable when its `when` returns
`false`, its `resolve` or `pick()` returns nothing, or `swarm` leaves it out of
the run. Whether the machine has a transition for the event does not matter:
`CHECKOUT` on an empty cart is sent to the machine and the cart, the machine
stays in `shopping`, and the case counts as executed. See [Events](./events.md) to
skip such events.

## Walk the state graph with `testPaths()`

`testPaths()` takes the same `events` and the same `sut`:

```ts
import { testPaths } from '@statelyai/test';

test('every simple path matches the model', async () => {
  const { coverage, results } = await testPaths(cartMachine, {
    pathGenerator: 'simple',
    events,
    sut: cartSut,
    // Quantities grow without bound; stop expanding at 2.
    stopWhen: (snapshot) =>
      Object.values(snapshot.context.items).some((qty) => qty >= 2)
  });
  console.log(`${results.length} paths`);
  console.log(formatTestCoverage(coverage));
});
```

Each `fc` arbitrary is sampled into three concrete payloads before traversal
(`samples` defaults to `3`), and each path runs once. The output starts with:

```
15 paths
Test coverage

states: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
stateNodes: 3/3 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
configurations: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
statuses: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
eventTypes: 4/4 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
transitions: 3/3 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
```

`pathGenerator: 'simple'` is needed here. `REMOVE` of the only item returns
the cart to a state that is already reachable, so the default `'shortest'`
generator never takes it.

When the cart and the machine disagree, both functions throw a
`ModelTestFailureError` that shows the failing sequence step by step. See
[What a failure looks like](https://github.com/statelyai/test/tree/main/examples/property-testing-cart#what-a-failure-looks-like)
in the cart example.

## Run tests without fast-check

<!-- Deterministic exports from src/paths.ts and package.json. -->

Install `@statelyai/test@beta`, then import from
`@statelyai/test/paths`. Use `testPaths()` with shortest, simple, or cover
planning, an explicit event sequence, or paths computed with `xstate/graph`.
Use `replayTest()` to run a saved fixture.

```ts
import { testPaths } from '@statelyai/test/paths';

await testPaths(cartMachine, {
  pathGenerator: 'shortest',
  events: { ADD: () => ({ sku: 'apple' }) },
  sut: cartSut,
  stopWhen: (snapshot) =>
    Object.values(snapshot.context.items).some((qty) => qty >= 2)
});
```

Supply payload cases as functions from a seeded random number source, or as
objects with a `sample(rng)` method. Both forms can also be used in a named
event case. Provide payloads explicitly when the machine needs them. Use
`assertTestCoverage()` and `formatTestCoverage()` to check or display
coverage, `serializeTestTrace()` to attach a trace to a failure report, and
`formatTestTrace(trace)` to render a trace as the step-by-step text used in
failure messages.

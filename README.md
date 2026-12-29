# `@statelyai/test`

Test any app with a model.

You write a small model of how a feature should behave. Stately Test generates sequences of events from it, runs each one against the model and your app, and fails when the two disagree. A failing random sequence is shrunk to a short one that you can replay.

Your app doesn't need to use XState. Anything a test can drive works: a React component, a web page through Playwright, an HTTP API, a CLI, or a plain class.

**[Read the docs](https://stately.ai/docs/packages/test)**

![Playwright runs three generated paths through a checkout app while the Stately editor follows the model](./videos/every-path.gif)

## Install

```bash
pnpm add -D @statelyai/test@beta xstate@beta fast-check
```

## Example

This cart has a bug: removing the last item leaves it in the cart with a quantity of zero.

```ts
class Cart {
  items: Record<string, number> = {};
  add(sku: string) {
    this.items[sku] = (this.items[sku] ?? 0) + 1;
  }
  remove(sku: string) {
    if (this.items[sku]) this.items[sku]--;
  }
}
```

The model says what should happen: `REMOVE` lowers the item's quantity by one, and takes the item out of the cart when none are left.

```ts
import { createMachine, types } from 'xstate';

const cartMachine = createMachine({
  schemas: {
    context: types<{ items: Record<string, number> }>(),
    events: {
      ADD: types<{ sku: string }>(),
      REMOVE: types<{ sku: string }>()
    }
  },
  context: { items: {} },
  on: {
    ADD: ({ context, event }) => {
      const quantity = (context.items[event.sku] ?? 0) + 1;
      return { context: { items: { ...context.items, [event.sku]: quantity } } };
    },
    REMOVE: ({ context, event }) => {
      const { [event.sku]: quantity = 0, ...items } = context.items;
      if (quantity > 1) items[event.sku] = quantity - 1;
      return { context: { items } };
    }
  }
});
```

The test connects the two. It says which events to generate, how to send them to the cart, and what to compare after every step.

```ts
import * as fc from 'fast-check';
import { propertyTest } from '@statelyai/test';

const sku = fc.constantFrom('apple', 'pear');

test('the cart matches the model', async () => {
  await propertyTest(cartMachine, {
    events: { ADD: fc.record({ sku }), REMOVE: fc.record({ sku }) },
    sut: {
      create: () => {
        const cart = new Cart();
        return {
          send: (event) =>
            event.type === 'ADD' ? cart.add(event.sku) : cart.remove(event.sku),
          read: () => ({ ...cart.items })
        };
      },
      projectModel: (snapshot) => snapshot.context.items
    }
  });
});
```

You didn't write a test for removing the last item, but it finds the bug and reduces it to two steps:

```
1. generator ADD {"sku":"pear"} -> {"value":{},"context":{"items":{"pear":1}}}
2. generator REMOVE {"sku":"pear"} -> {"value":{},"context":{"items":{}}}
   sut diverged
     model:    {}
     observed: {"pear":0}
```

Here is the same idea in a browser. Random steps find a coupon bug, and the failing run shrinks from nine steps to four:

![A random run finds a coupon bug, which is shrunk from nine steps to four and replayed](./videos/find-bug.gif)

## What you can do with it

- [Walk paths](https://stately.ai/docs/packages/test/quick-start#walk-the-state-graph-with-testpaths) through a model, or generate random sequences.
- [Test a web page](https://stately.ai/docs/packages/test/playwright) with Playwright.
- [Replay failures](https://stately.ai/docs/packages/test/failures) from JSON, and run saved ones first.
- [Watch a test run live](https://stately.ai/docs/packages/test/watch) in the Stately inspector.
- [Require coverage](https://stately.ai/docs/packages/test/coverage) of states and transitions in CI.
- [Find race conditions](https://stately.ai/docs/packages/test/concurrency) with concurrent events.
- [Control time and randomness](https://stately.ai/docs/packages/test/deterministic-simulation-testing) so timing bugs reproduce.
- [Check rules over time](https://stately.ai/docs/packages/test/temporal-properties), such as "every payment settles".

New here? Start with the [quick start](https://stately.ai/docs/packages/test/quick-start) or the [examples](./examples). Coming from `@xstate/test`? See the [migration guide](https://stately.ai/docs/packages/test/migration).

## License

MIT

---
title: 'Migrate from @xstate/test'
description: 'Move from @xstate/test 2.0 beta, 1.0 beta or 0.x to @statelyai/test.'
---

`@statelyai/test` is the new name of `@xstate/test`. It was renamed because it
tests any app, not only apps built with XState.

## From `@xstate/test` 2.0 beta

The API is the same. Change the package and the imports:

```bash
pnpm remove @xstate/test
pnpm add -D @statelyai/test@beta
```

| `@xstate/test` 2.0 beta | `@statelyai/test` |
| --- | --- |
| `@xstate/test` | `@statelyai/test` |
| `@xstate/test/paths` | `@statelyai/test/paths` |
| `@xstate/test/schema` | `@statelyai/test/schema` |
| `@xstate/test/effect-schema` | `@statelyai/test/effect-schema` |
| `@xstate/test/vitest` | `@statelyai/test/vitest` |
| `@xstate/test/playwright` | `@statelyai/test/playwright` |

`@xstate/test` 2.0 is a deprecated package that re-exports `@statelyai/test`,
so existing imports keep working until the next major version. Saved failures
stay in `.xstate-test/` and replay as before.

## From `@xstate/test` 0.x and 1.0 beta

Version 2.0 requires XState v6. The path functions
(`getShortestPaths()`, `getSimplePaths()`) moved to `xstate/graph`.

### From 1.0 beta

The `sut` option of `testPaths()` replaces `path.test({ events, states })`,
and adds coverage and replay fixtures. Pass `paths` to run specific paths.

Before:

```ts
const model = createTestModel(machine);

for (const path of model.getShortestPaths()) {
  it(path.description, async () => {
    await path.test({
      events: { SUBMIT: ({ event }) => page.click('#submit') },
      states: { submitted: () => expect(page.locator('#done')).toBeVisible() }
    });
  });
}
```

After:

```ts
import { getShortestPaths } from 'xstate/graph';

for (const path of getShortestPaths(machine)) {
  const title = path.steps.map((step) => step.event.type).join(' → ');
  it(title, async () => {
    await testPaths(machine, {
      paths: [path],
      sut: {
        create: () => ({
          send: (event) => (event.type === 'SUBMIT' ? page.click('#submit') : undefined),
          states: { submitted: () => expect(page.locator('#done')).toBeVisible() }
        })
      }
    });
  });
}
```

Other changes:

| 1.0 beta | 2.0 |
| --- | --- |
| `createTestMachine(config)` | `createMachine(config)` |
| `path.testSync(params)` | `await testPaths(machine, { paths: [path], sut })` |
| `model.testState(state, params)`, `model.testTransition(step, params)` | The `states` option, checked on every stable step. |
| `TestPathResult`, `TestStepResult` | `TestPathRunResult`: `{ path, passed, error }`. Use `ModelTestFailureError.trace` for step detail. |
| `meta.test(testContext, state)` | `meta.test(session, snapshot)`: the first argument is the SUT session. |

### From 0.x

| 0.x | 2.0 |
| --- | --- |
| `createModel(machine).withEvents({ E: { exec, cases } })` | `events: { E: [...] }` for payloads, and a `createSut()` handler for `exec`. |
| `model.getShortestPathPlans()`, `plan.paths` | `testPaths(machine, options)`, or `getShortestPaths(machine)` from `xstate/graph`. |
| `model.getSimplePathPlans()` | `testPaths(machine, { pathGenerator: 'simple' })`. |
| `path.test(page)` | `testPaths(machine, { sut })`. The SUT session holds the page. |
| `meta.test(page, state)` | `meta.test(session, snapshot)`, or `states` on the session. |
| `model.testCoverage()` | `assertTestCoverage(coverage, { stateNodes: 1 })`. |

`cases` become event cases:

```ts
// 0.x
createModel(machine).withEvents({
  ADD: {
    exec: (page, event) => page.fill('#sku', event.sku),
    cases: [{ sku: 'apple' }, { sku: 'pear' }]
  }
});

// 2.0
await testPaths(machine, {
  events: {
    ADD: [
      { case: 'apple', generate: fc.constant({ sku: 'apple' }) },
      { case: 'pear', generate: fc.constant({ sku: 'pear' }) }
    ]
  },
  samples: 1,
  sut: { create: () => ({ send: (event) => page.fill('#sku', event.sku) }) }
});
```

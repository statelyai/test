---
title: 'Run model tests with Vitest'
description: 'Register model tests with it.model and it.paths from @statelyai/test/vitest.'
---

The examples use `cartMachine`, `events`, and `cartSut` from the [quick start](./quick-start.md).

`@statelyai/test/vitest` registers a model test in one call. `it.model` runs
`propertyTest()`, and `it.paths` runs `testPaths()`:

```ts
import { it } from '@statelyai/test/vitest';

it.model('the cart matches the model', cartMachine, {
  events,
  sut: cartSut
});

it.paths('every path matches the model', cartMachine, {
  pathGenerator: 'simple',
  events,
  sut: cartSut,
  stopWhen: (snapshot) =>
    Object.values(snapshot.context.items).some((qty) => qty >= 2)
});
```

Each test:

- saves failures, keyed by the test file and the test's full name, and
  replays them first on the next run. See
  [Save failures and replay them first](./failures.md#save-failures-and-replay-them-first).
  Pass `failures: false` to turn this off, or `failures: { dir, replay }` to
  change the directory or the replay mode.
- sets the test timeout to `until.timeMs` plus 5 seconds when `until` has a
  `timeMs`. A fourth argument sets the timeout explicitly.
- prints `formatTestCoverage(coverage)` when the campaign fails.
- stores `testCoverageToJSON(coverage)` as `task.meta.xstateTestCoverage`,
  where custom reporters can read it.

`it.model.fails` passes only when the campaign fails, and, with `message`,
only when the failure message matches:

```ts
it.model.fails('finds the remove bug', cartMachine, buggyOptions, {
  message: /Property observation diverged/
});
```

`it` and `test` from `@statelyai/test/vitest` use Vitest's global `it` and
`test`, so they need `test.globals: true`. Without globals, wrap Vitest's own:

```ts
import { it as vitestIt } from 'vitest';
import { withModelTests } from '@statelyai/test/vitest';

const it = withModelTests(vitestIt);
```

`vitest` is an optional peer dependency. `@statelyai/test/vitest` imports only
its types.

---
title: 'Replay and save failures'
description: 'Replay a failing run from a JSON fixture, save failures to replay first, and record a regression suite.'
---

The examples use `cartMachine`, `events`, and `cartSut` from the [quick start](./quick-start.md).

## Replay a failure

A `ModelTestFailureError` carries a `fixture`: a JSON-safe record of the sequence
that failed. A `testPaths()` path that diverges from its planned states has no
`fixture`, because a replay does not compare the run with the planned path.
Save the fixture, and replay it with `replayTest()`:

```ts
import { replayTest, type TestFixture } from '@statelyai/test';
import fixture from './cart-failure.json';

test('removing an item still fails', async () => {
  await replayTest(cartMachine, fixture as TestFixture, { sut: cartSut });
});
```

By default (`expect: 'failure'`), `replayTest()` expects a failure at the
recorded failing step. It stops there and resolves with the
`ModelTestFailureError`. A different bug that fails at the same step also
resolves, so check the error's `message` or `cause` to confirm that it is the
original one. When nothing fails, `replayTest()` throws
`ReplayNotReproducedError`. When the replay fails at a different step, it throws
that failure. A fixture from a passing run records no failure, so any failure
is thrown.

Once the bug is fixed, pass `expect: 'pass'` to keep the fixture as a
regression test. The whole fixture must then replay without failing:

```ts
await replayTest(cartMachine, fixture as TestFixture, {
  sut: cartSut,
  expect: 'pass'
});
```

Fixtures from executed runs record every invoke outcome, and replay stubs
those sources, so no real service is called. The machine's `id` and `version`
are checked against the fixture.

To rerun the same fast-check sequence instead, pass the recorded `seed`,
`path`, and `replayPath` back to `propertyTest()`:

```ts
await propertyTest(cartMachine, {
  events,
  sut: cartSut,
  seed: failure.replay!.seed,
  path: failure.replay!.path,
  replayPath: failure.replay!.replayPath
});
```

This depends on the same generators and the same fast-check version, which
the fixture does not.

## Save failures and replay them first

`failures` saves the fixture of a failing campaign to disk, and replays saved
fixtures before the next campaign:

```ts
await propertyTest(cartMachine, {
  events,
  sut: cartSut,
  failures: { dir: '.xstate-test', key: 'cart-store' }
});
```

A failing campaign writes `<dir>/<key>/<hash>.json`, with the fixture, the
summary, and the fast-check seed, and adds a line to the failure message.
`<hash>` is the first 12 hexadecimal digits of the fixture's SHA-256 hash:

```
Saved: .xstate-test/cart-store/<hash>.json
```

The next campaign replays every saved fixture with `replayTest()` before it
generates anything. A fixture that still fails throws that failure at once,
with `(replayed from <file>)` added to its summary. A fixture that no longer
fails is deleted, and the campaign runs. `testPaths()` plans its paths
first, so with `replay: 'first'` a path-planning error throws before any
fixture replays. To replay saved fixtures for a model that path planning
cannot finish, use `replay: 'only'` with an explicit `key`.

| Option | Default | Description |
| --- | --- | --- |
| `dir` | `'.xstate-test'` | The directory failures are saved in. |
| `replay` | `'first'` | `'first'` replays saved fixtures, then runs the campaign. `'only'` replays them and skips the campaign; `testPaths()` replays them even when path planning fails, if `key` is set. `false` saves without replaying. |
| `key` | machine id and a hash | The subdirectory of `dir`. Defaults to the machine's `id` plus a hash of the event cases, the oracles configured, and the mode. |

`failures: true` uses the defaults. `testPaths()` accepts the same option,
from both `@statelyai/test` and `@statelyai/test/paths`.
Two tests that run the same machine with different oracles, such as a
`sut` that differs only in its implementation, share the default key; set
`key` so each replays only its own failures.

Add `.xstate-test/` to `.gitignore` to keep failures local, or commit it so
CI replays the failures found on developer machines first. A run that
starts from a `start` snapshot is not saved. A `testPaths()` path that
diverges from its planned states is not saved either: replaying a fixture
re-sends its events but does not compare the run with the planned path.

`createTestFailureStore(options)` returns the store `failures` creates. Any
object with `load(key)`, `onFailure(fixture, key, failure)`, and optionally
`remove(stored, key)` works as a store, such as one backed by a database;
this is the `TestFailureStore` interface.

`failures: true` and `failures: { dir, replay, key }` use the file-system
store, which requires Node.js: it loads `node:fs/promises`, `node:path`, and
`node:crypto` when a run reads or writes failures. Importing `@statelyai/test`
or `@statelyai/test/paths` does not load them. In other runtimes, pass a custom
`TestFailureStore`.

## Record an offline regression suite

`generateTestSuite()` runs a passing campaign and keeps a small set of fixtures
that preserves the covered transitions and state nodes:

```ts
import { writeFile } from 'node:fs/promises';
import { generateTestSuite, testSuiteToJSON } from '@statelyai/test';

const suite = await generateTestSuite(cartMachine, {
  seed: 1,
  numRuns: 200,
  events,
  sut: cartSut
});
await writeFile('cart.suite.json', testSuiteToJSON(suite));
```

Replaying generates nothing, so the suite runs the same way every time:

```ts
import { readFile } from 'node:fs/promises';
import { describeTestSuite, parseTestSuite } from '@statelyai/test';

const suite = parseTestSuite(await readFile('cart.suite.json', 'utf8'));

describeTestSuite(suite, cartMachine, { invariant: () => {}, sut: cartSut });
```

`describeTestSuite()` registers one test per fixture with the global `it` and
`describe` of Vitest or Jest; pass `it` and `describe` to use others.
`replayTestSuite()` replays every fixture and resolves with
`{ passed, failed }` instead. Every fixture is expected to pass.

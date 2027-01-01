---
title: 'Test with tear'
description: 'Run a model test on tear, a deterministic simulation runtime, or let tear run the test and a machine judge the app.'
---

[tear](https://github.com/anomalyco/tear) is a deterministic simulation runtime. It controls time, randomness, and the network, so a race that shows up once replays every time. `@statelyai/test/tear` connects it to a model.

```bash
pnpm add -D @statelyai/test@beta xstate@beta fast-check @anomaly/tear
```

tear 0.4 runs `tear test` files on [Bun](https://bun.sh), even in a Node project. Its Vitest runner needs Vitest 5.

## Which one to use

| You want to test | Use | Who picks the events |
| --- | --- | --- |
| One app, with timers or randomness | [`withTearSut()`](#run-a-model-test-on-tears-clock) | `propertyTest()` or `testPaths()` |
| One app, with calls that overlap | [`machineTest()`](#let-tear-run-the-test) | tear |
| Several processes and the network between them | [`checkLog()`](#check-a-log-in-a-system-test) | tear |

Start with `withTearSut()`: you keep `@statelyai/test`'s coverage, fixtures, and saved failures. Move to tear's own tests for bugs that need several calls or processes at once.

The examples on this page are shortened from [`examples/tear`](https://github.com/statelyai/test/tree/main/examples/tear), where one machine describes an app that autosaves a note.

## Run a model test on tear's clock

Wrap the SUT in `withTearSut()` and use `mode: 'executed'`. The app calls the global `setTimeout`, `Date`, and `Math.random`:

```ts
// autosave.dst.test.ts
import { test } from 'bun:test';
import * as fc from 'fast-check';
import { propertyTest } from '@statelyai/test';
import { withTearSut } from '@statelyai/test/tear';

test('autosave follows the machine', async () => {
  await propertyTest(autosaveMachine, {
    mode: 'executed',
    events: { EDIT: fc.record({ text: fc.constantFrom('one', 'two') }) },
    commands: { advance: fc.constantFrom(100, 300, 1000) },
    sut: withTearSut({
      create: () => {
        const app = createAutosave();
        return {
          send: (event) => app.edit(event.text),
          read: () => app.read()
        };
      },
      projectModel: (snapshot) => ({
        status: snapshot.value,
        text: snapshot.context.text
      })
    })
  });
});
```

For each run, `withTearSut()`:

- starts a fresh clock with no timers, seeded with the run's seed, so `replayTest()` replays the failure's `fixture` with the same random draws
- moves the clock whenever the model's clock moves
- waits for the app's work that is already due before each comparison

Keep your own `settle()`, `advance()`, and `dispose()` if you need them. They run as well.

The test file has to run under tear:

- **Bun**: add `preload = ["@anomaly/tear/bun/preload"]` under `[test]` in `bunfig.toml`, and name the file `*.dst.test.ts`. tear only takes over files with that name or files that import `@anomaly/tear/dst` themselves. In CI, run it as `CI=false bun test`: tear 0.4 reads `test.only` as it loads, and Bun refuses that when `CI` is set.
- **Vitest 5**: add `tearVitestPlugin()` from `@anomaly/tear/vitest` to `plugins`.

## Let tear run the test

`machineTest()` declares a tear test for one app. tear picks the events and shrinks a failure, and the machine says what the app may show:

```ts
// autosave.tear.ts, run with `tear test autosave.tear.ts`
import { host } from '@anomaly/tear/mbt';
import { machineTest } from '@statelyai/test/tear';

const app = host({
  clock: 'virtual',
  open: () => createAutosave(),
  act: (autosave, event: { type: 'EDIT'; text: string }) =>
    autosave.edit(event.text),
  observe: (autosave) => autosave.read()
});

export default machineTest(autosaveMachine, {
  id: 'autosave',
  host: app,
  cases: { EDIT: [{ text: 'one' }, { text: 'two' }] },
  advance: [100, 300, 1000],
  projectModel: (snapshot) => ({
    status: snapshot.value,
    text: snapshot.context.text
  })
});
```

A failure names what the app showed and what the machine allows, and prints the command that replays it:

```text
follows-machine: the app shows {"status":"offline","text":"one"}, the machine allows {"status":"error","text":"one"}
replay: tear test tests/autosave.tear.ts --test autosave --replay tpbt1_VFBCVAEB1vbg…
```

Events the machine has no transition for are sent too, less often, and must leave the app as it is. To leave some out, make the entry in `cases` a function of the model's snapshot: `SAVE_OK: (snapshot) => (snapshot.matches('saving') ? [{}] : [])`.

With `concurrency: 2`, tear sends up to two events in the same tick. The app may handle them in any order. The test fails when no order explains what the app shows, now or in a later step.

`cover: { offline: 5 }` fails the test when fewer than 5% of passing runs reach `offline`.

`machineTest()` takes an app in the test's own process. The machine runs as a pure model: its delayed transitions run on the app's clock, and its actions and invoked actors don't run. Write what an invoked actor would report as an event, such as `SAVE_OK`.

## Check a log in a system test

When several processes talk over tear's simulated network, no single snapshot says whether each one followed its spec. Have the app log what it does, and check the log against the machine with `checkLog()` in the test's `check`:

```ts
// notes.system.ts, run with `tear test notes.system.ts`
check(w) {
  const { log, startedAt, shown } = w.snapshots.tab;
  checkLog(autosaveMachine, log, {
    name: 'tab',
    toStep: (entry, index) =>
      entry.type === 'SAVE_STARTED'
        ? { after: log[index - 1].type === 'SAVE_FAILED' ? 1000 : 300 }
        : entry,
    time: (entry) => entry.at,
    startedAt,
    now: Number(w.nowNs / 1_000_000n),
    observed: shown,
    projectModel: (snapshot) => ({
      status: snapshot.value,
      text: snapshot.context.text
    })
  });
}
```

`toStep` turns a log entry into an event, into `{ after }` for a delayed transition that fired, or into `undefined` for an entry the machine doesn't care about. Log what the app did, not what it was asked to do: an entry with no transition in the machine fails the check.

With `time`, a delayed transition must be logged exactly when it is due. A retry after 500 ms fails when the machine says 1000:

```text
tabB: entry 4: the transition after 1000 fired at 1767225600800, and is due at 1767225601300
  1. {"at":1767225600000,"type":"EDIT","text":"tabB"}
  2. {"at":1767225600300,"type":"SAVE_STARTED"}
  3. {"at":1767225600300,"type":"SAVE_FAILED"}
  4. {"at":1767225600800,"type":"SAVE_STARTED"}
```

The machine describes one process. Rules about several of them, such as "the newest edit wins", are still assertions you write in `check`. The example has both.

## Next steps

- [Deterministic simulation testing](./deterministic-simulation-testing.md): the same idea with fake timers, Effect, and fast-check's scheduler
- [Options of `@statelyai/test/tear`](./reference.md#statelyaitesttear)
- [Test concurrency](./concurrency.md)

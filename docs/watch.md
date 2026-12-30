---
title: 'Watch a test run live'
description: 'See the model move through its states in a live inspector while a test drives your app.'
---

The examples use `cartMachine`, `events`, and `cartSut` from the [quick start](./quick-start.md).

Pass `inspect` to see the model move through its states while the test drives
the system under test. It is off unless you set it, and takes the same callback
as the `inspect` option of XState's `createActor()`, such as the one from
[`@statelyai/sdk`](https://www.npmjs.com/package/@statelyai/sdk):

```ts
import { createInspector } from '@statelyai/sdk/inspect';

// Only when asked for: WATCH=1 npx vitest run cart.test.ts
const inspector = process.env.WATCH
  ? createInspector({ launch: 'browser' })
  : undefined;
await inspector?.ready;

await testPaths(cartMachine, {
  events,
  sut: cartSut,
  // Quantities grow without bound; stop expanding at 2.
  stopWhen: (snapshot) =>
    Object.values(snapshot.context.items).some((qty) => qty >= 2),
  inspect: inspector && { inspector: inspector.inspect, stepDelay: 500 }
});

inspector?.destroy();
```

`stepDelay` waits that many real milliseconds after each step, so you can follow
along. Raise the test timeout to match. Once a run fails, any steps not shown yet
appear without waiting, so the failure is reported right away. To show every
step without a delay, pass `inspect: inspector.inspect`.

The model appears as one actor that restarts for every run, also across calls
that share an inspector and a machine. Each step is normally shown just before
your app performs it, so the latest step is the one being run. With `concurrency` above 1
(pure mode only), your app receives all the events of a
[concurrent round](./concurrency.md) before the steps of that round are shown.
While more than one order of a round's events still fits, the runner also waits
for `send()` to finish for each later event before showing its step. Steps
caused by advancing the clock are shown after your app's clock has advanced.
A run that passes ends with
a `test.passed` event. A failing run ends
with a `test.failed` event, in the state it failed in. So does a run that
`interruptAfterTimeLimit` cuts off, even when the test passes, and a
`replayTest()` call that throws `ReplayNotReproducedError`. Runs that shrink the
failure are not shown; to watch the shrunk sequence, pass `inspect` to
[`replayTest()`](./failures.md#replay-a-failure). Only the model's own steps are shown, not its child actors.

The inspector receives the events with their payloads, full snapshots with
context, action parameters, and the error of a failing run, which carries its
trace and fixture. A hosted inspector gets this data too, so keep secrets out of
the model and its events. An inspector must not modify the objects it receives:
the test uses the same ones.

---
title: 'Test concurrency'
description: 'Find races with delayed and lost calls, a controlled scheduler, linearizability checks, parallel branches and concurrent rounds.'
---

A sequential run sends one event at a time, so it never observes a race. Five
tools look for concurrency bugs: `withTiming()`, `scheduler`,
`checkLinearizable()`, `runParallelPropertyCommands()`, and the `concurrency`
option.

## Delay, reorder and lose calls

A request can be slow enough that a later one overtakes it, or its response can
get lost. That timing doesn't belong in the model, which only says what is
correct. Wrap the SUT with `withTiming()` (experimental) and start its requests
through `context.timing`. Each run then holds some of them back for a few steps
and runs them in another order.

This model saves a document. The newest edit should win:

```ts
const documentMachine = createMachine({
  schemas: {
    context: types<{ latest: number; inFlight: number }>(),
    events: { SAVE: types<{}>(), RESPONSE: types<{}>() }
  },
  context: { latest: 0, inFlight: 0 },
  on: {
    SAVE: ({ context }) => ({
      context: { latest: context.latest + 1, inFlight: context.inFlight + 1 }
    }),
    RESPONSE: ({ context }) => ({
      context: { ...context, inFlight: context.inFlight - 1 }
    })
  }
});
```

This server keeps whichever request reaches it last. Sent straight to the
server, requests arrive in order and the test passes. With `withTiming()`, an
older save can land after a newer one, and the test fails:

```ts
import { propertyTest, withTiming, type TestTimedCall } from '@statelyai/test';

await propertyTest(documentMachine, {
  events: {
    SAVE: fc.constant({}),
    RESPONSE: {
      generate: fc.constant({}),
      when: ({ snapshot }) => snapshot.context.inFlight > 0
    }
  },
  sut: withTiming({
    create: ({ timing }) => {
      let stored = 0;
      let edits = 0;
      const requests: TestTimedCall<void>[] = [];
      return {
        send: async (event) => {
          if (event.type === 'SAVE') {
            const edit = ++edits;
            requests.push(timing.call(() => void (stored = edit), 'PUT'));
          } else {
            await requests.shift()!.finish();
          }
        },
        read: () => (requests.length ? 'saving' : stored)
      };
    },
    projectModel: ({ context }) =>
      context.inFlight ? 'saving' : context.latest
  })
});
```

`context.timing` has three methods:

- `call(run, label)` starts a call whose result the test controls. `finish()`
  waits for the result. `lose()` gives up on it, as when a connection drops:
  the call then either never runs or still runs late.
- `wrap(fn, label)` returns an async function whose calls may be held back
  before they run and again before their results arrive. Use it for `fetch` or
  a database client that the app calls itself.
- `until(promise)` runs held calls until `promise` settles. `create()` and
  `send()` are already run this way, so they can await wrapped calls. Other
  session hooks, such as `advance()` and `settle()`, don't release held calls
  while they run. Calls whose delay is over run right after `advance()`. If a
  hook has to wait for a wrapped call, await it with `timing.until(...)`, or the
  hook waits forever.

`withTiming(sut, options)` accepts:

- `maxHold` (default `4`): the most events and clock advances a call is held
  back for.
- `dropRatio` (default `0.5`): how often a lost call never runs.
- `tick`: moves a SUT on fake timers while a step waits for a result, such as
  `() => vi.advanceTimersByTimeAsync(1)`. Without it, a step that waits for a
  fake timer hangs until the test times out. The SUT's clock gets that far ahead of
  the model's, so keep generated `advance` amounts well above a few
  milliseconds.
- `maxTicks` (default `10000`): how many times in a row `tick` may be called
  before the clock stops, for work that never finishes. Must be a positive
  integer. Raise it when the SUT waits longer than that.

All timing comes from `context.seed`. A failure lists when each call ran, and
`replayTest()` repeats the timing from the failure's `fixture`. Shrinking
removes events but doesn't simplify the timing itself.

Replay is only exact when the SUT's work doesn't take real time. Held calls keep
being released while a step waits, so a real request or timer that is slower or
faster on replay can change which ones run. Use fakes and fake timers, as for any
[deterministic simulation](./deterministic-simulation-testing.md).

Only calls that go through `context.timing` are affected. Timers stay on the
clock that `advance` moves, and work in other processes is out of reach. If more
than one order is correct, the comparison has to accept each of them. The
example above does that by comparing the document only when no save is in flight.

## Schedule async work with fast-check

`scheduler: true` gives every run an `fc.scheduler()`. Wrap the SUT with
`withScheduledSut()` and its `send`, `read`, `settle`, and `advance` calls
resolve in an order fast-check chooses. Schedule the SUT's own background work
on `getCurrentScheduler()`. This SUT commits each increment asynchronously, so
some orderings let `read()` return a stale count, and the campaign fails:

```ts
import { getCurrentScheduler, withScheduledSut } from '@statelyai/test';

await propertyTest(counterMachine, {
  scheduler: true,
  deriveEvents: false,
  events: { INC: fc.record({ by: fc.constant(1) }) },
  sut: withScheduledSut({
    create: () => {
      const scheduler = getCurrentScheduler()!;
      let count = 0;
      return {
        send: () => {
          void scheduler.schedule(Promise.resolve(), 'commit').then(() => {
            count++;
          });
        },
        read: () => count
      };
    },
    projectModel: (snapshot) => snapshot.context.count
  })
});
```

The ordering of a failing run is recorded as `failure.replay.data.scheduler`.
Rebuild it with `fc.schedulerFor(ordering)`. Only work that goes through the
scheduler is reordered. It runs scheduled work as soon as the test waits for
anything, so a call rarely stays pending across several steps. Use
`withTiming()` for that.

## Check a recorded history

`checkLinearizable(history, model)` decides whether a history of overlapping
operations could have come from some sequential order:

```ts
import { checkLinearizable } from '@statelyai/test';

const result = checkLinearizable(
  [
    { id: 'a', invocation: { type: 'write', value: 1 }, response: undefined, start: 0, end: 4 },
    { id: 'b', invocation: { type: 'read' }, response: 1, start: 1, end: 5 }
  ],
  {
    initial: 0,
    apply: (state: number, event: { type: string; value?: number }) =>
      event.type === 'write'
        ? { state: event.value!, response: undefined }
        : { state, response: state }
  }
);

result.linearizable; // true
result.witness; // the sequential order that explains the history
```

`truncated: true` means the search stopped at `maxExplored` (default `100000`)
before deciding. It is not proof of a bug.

Responses are compared with deep equality. Pass `equalResponse(model,
observed)` on the model when the SUT returns a value that only needs to match
in part, such as a record with a server-generated id.

## Run branches in parallel

`runParallelPropertyCommands(machine, options)` runs a sequential `prefix`,
then runs `branches` concurrently against the SUT, and checks the recorded
history against the machine's own `transition()`:

```ts
import { runParallelPropertyCommands } from '@statelyai/test';

const result = await runParallelPropertyCommands(counterMachine, {
  prefix: [{ type: 'INC', by: 1 }],
  branches: [[{ type: 'INC', by: 1 }], [{ type: 'INC', by: 2 }]],
  sut: {
    create: () => {
      let count = 0;
      return {
        send: async (event) => (count += event.type === 'INC' ? event.by : 0)
      };
    },
    projectModel: (snapshot) => snapshot.context.count
  }
});

result.linearizable; // true
```

When `send` resolves to `undefined`, the response is read with `read()`.
`runParallelPropertyCommands()` also accepts `input`, `maxExplored`, and
`equalResponse`, with the same meaning as for `checkLinearizable()`.

## Send events in the same tick

`concurrency` (2 to 4, `mode: 'pure'` only) makes `propertyTest()` generate
**rounds** as well as single steps. A round sends up to that many events in
the same tick, waits for every reply, then reads the SUT once. It passes when
some order of its events explains the replies (with `sut.accepted`) and the
observation. This finds races such as a check-then-write that lets two holds
take the same seat:

```ts
await propertyTest(bookingMachine, {
  mode: 'pure',
  concurrency: 2,
  events,
  sut // with send, accepted, read, and projectModel
});
// Round [HOLD | HOLD] matches no order of its events: no sequence explains the
// SUT's replies and observation
```

A round counts as one generated command and one stable step: state assertions,
`check()`, invariants, and temporal properties run once, after the whole round.
The order is not known while the events are sent, so a round's `send()` gets
`context.round` (`{ index, size }`), and its `context.snapshot` is the snapshot
that event alone would give from the state before the round. An
`offModel: 'unsendable'` event joins a round only when no order of the round
reaches it off-model.

When several orders fit a round, the run keeps all of them and drops each one
that a later step contradicts, so an ambiguous round is never a false failure.
If more than 64 model states fit, the round fails as inconclusive; compare more
of the state in `projectModel`, or lower `concurrency`. Failure traces mark
round steps with `[round N]`, and `replayTest()` replays a round's events in
the order they were sent. Unlike `runParallelPropertyCommands()`, rounds come from the
normal generators, so shrinking, coverage, and fixtures work as usual.

By default any order of a round may explain it, because a concurrent SUT
(requests to a server, workers) may handle calls in a different order than they
were sent. When the SUT handles each call at the moment it is made, such as an
in-process object whose methods change its state synchronously, only the send
order is real. Set `roundOrder: 'sent'` to check just that order. A SUT that
drops or reorders calls within a tick is then caught, even when some other
order would explain it:

```ts
await propertyTest(cacheMachine, {
  concurrency: 3,
  roundOrder: 'sent', // fetch() and cancel() act when they are called
  events,
  sut
});
```

Use it only when every send acts synchronously. An `async` send that awaits
before it changes the SUT lets the later sends of its round act first, so the
send order no longer describes what happened. Fixtures record the setting,
and `replayTest()` uses it.

---
title: 'Test concurrency'
description: 'Find races with a controlled scheduler, linearizability checks, parallel branches and concurrent rounds.'
---

A sequential run sends one event at a time, so it never observes a race. Four
tools look for concurrency bugs: `scheduler`, `checkLinearizable()`,
`runParallelPropertyCommands()`, and the `concurrency` option.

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
scheduler is reordered.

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

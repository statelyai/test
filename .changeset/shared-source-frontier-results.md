---
"@statelyai/test": minor
---

In `executed` mode, an invoke result on a path now resolves the actor named by its `actorId`. Previously, when several running actors shared a source, the result went to the oldest one and the path failed. Fixtures record the `actorId`; fixtures saved by earlier versions still replay.

`propertyTest()` accepts `frontiers` that contain invoke results and delays, and delivers them in `executed` mode. Previously, the actor rejected these events and the run continued from the wrong state. Declare the invoke sources that a frontier resolves in `outcomes`:

```ts
await propertyTest(orderMachine, {
  mode: 'executed',
  events: { SUBMIT: fc.constant({}) },
  outcomes: {
    chargeCard: fc.constant({ ok: true as const, output: { id: 'ch_2' } })
  },
  frontiers: paths
});
```

A run that ends up in a different state than such a frontier now fails with `Frontier not reached`.

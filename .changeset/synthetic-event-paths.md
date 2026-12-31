---
"@statelyai/test": minor
---

`testPaths()` accepts `paths` and `fromEvents` that contain invoke results and delays. In `executed` mode, it stubs the invoked actor with the listed result. Previously, the real service ran and the path failed.

```ts
const paths = getShortestPaths(orderMachine, {
  events: [
    { type: 'SUBMIT' },
    {
      type: 'xstate.done.actor',
      actorId: 'order.charging:0',
      output: { id: 'ch_1' }
    }
  ]
});

await testPaths(orderMachine, { mode: 'executed', paths });
```

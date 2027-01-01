---
"@statelyai/test": patch
---

`testPaths()` no longer repeats identical samples. An event without a payload was sampled three times by default, so it counted three times towards `limit`, and `pathGenerator: 'edges'` ran the same path three times.

```ts
await testPaths(machine, {
  pathGenerator: 'edges',
  events: { NEXT: fc.constant({}) }, // one run per state that handles NEXT, not three
  sut
});
```

Repeated `outcomes` samples are dropped too. Values that can't be compared reliably, such as `Error` and `File` instances, are kept unless they are the same object.

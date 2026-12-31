---
"@statelyai/test": minor
---

`replayTest()` with `expect: 'failure'` (the default) now resolves when the recorded failure happens again, instead of throwing it. It resolves with the reproduced `ModelTestFailureError`. It still throws `ReplayNotReproducedError` when nothing fails, and throws the failure when the replay fails at a different step than the recorded one or the fixture comes from a passing run. The same applies to `replay()` on a standalone model.

```ts
// Before
await expect(replayTest(machine, fixture, { sut })).rejects.toBeInstanceOf(
  ModelTestFailureError
);

// After
const failure = await replayTest(machine, fixture, { sut });
console.log(failure.message);
```

`expect: 'pass'` is unchanged.

---
"@statelyai/test": minor
---

`replayTest()` with `expect: 'failure'` (the default) now resolves with the `ModelTestFailureError` when the replay fails at the recorded step, instead of throwing it. A different bug that fails at the same step also resolves, so check the error's `cause`. It still throws `ReplayNotReproducedError` when nothing fails, and throws the failure when the replay fails at a different step than the recorded one or the fixture comes from a passing run. The same applies to `replay()` on a standalone model.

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

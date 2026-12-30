---
"@statelyai/test": minor
---

Added `withTiming()` (experimental), which finds bugs that only show up when a request is slow, overtaken by a later one, or lost. The model doesn't change. Calls the SUT makes through `context.timing` are held back for some steps and run in an order drawn from the run's seed, so `replayTest()` repeats a failure's timing from its fixture. The failure message lists when each call ran.

```ts
sut: withTiming({
  create: ({ timing }) => {
    const app = createApp({ fetch: timing.wrap(fakeFetch, 'fetch') });
    return { send: (event) => app.send(event), read: () => app.state() };
  },
  projectModel: (snapshot) => snapshot.context
})
```

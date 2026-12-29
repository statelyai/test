---
"@statelyai/test": minor
---

`testPaths()`, `propertyTest()`, `generateTestSuite()`, and `replayTest()` accept an opt-in `inspect` option that shows each step of the model in a live inspector while the test runs. `stepDelay` slows the steps down enough to watch.

```ts
import { createInspector } from "@statelyai/sdk/inspect";

const inspector = createInspector({ launch: "browser" });
await inspector.ready;

await testPaths(cartMachine, {
  events,
  sut,
  inspect: { inspector: inspector.inspect, stepDelay: 500 },
});
```

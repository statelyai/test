---
"@statelyai/test": minor
---

New `@statelyai/test/tear` entry point, for testing with [tear](https://github.com/anomalyco/tear), a deterministic simulation runtime. `@anomaly/tear` is an optional peer dependency.

- `withTearSut(sut)` runs a system under test on tear's virtual clock and seeded randomness, while `propertyTest()` or `testPaths()` runs the test.
- `machineTest(machine, options)` declares a `tear test` that a machine drives and judges, including delayed transitions and events sent in the same tick.
- `checkLog(machine, log, options)` checks what an app logged against a machine, for tear tests over several processes.

```ts
import { withTearSut } from "@statelyai/test/tear";

await propertyTest(autosaveMachine, {
  mode: "executed",
  events,
  commands: { advance: fc.constantFrom(100, 300, 1000) },
  sut: withTearSut(sut),
});
```

The `vitest` peer range now includes Vitest 5.

---
'@statelyai/test': minor
---

Temporal properties now finish a run before deciding, and gain time bounds, SUT observations, monitor machines, and a model checker.

- **Drain before deciding.** When a run ends with `respond`, `eventually` or `until` still waiting, executed-mode runs keep going with environment steps only (pending `outcomes`, then due delays) before the verdict. A run that goes quiet with the property still waiting fails as **stuck**; one that runs out of drain steps is inconclusive. An unbounded `respond` no longer fails just because the run ended mid-payment. Configure with `drain: { maxSteps }`, or `drain: false`.

  ```ts
  await propertyTest(cartMachine, {
    mode: 'executed',
    outcomes: { pay },
    temporal: [
      {
        type: 'respond',
        id: 'payment-settles',
        trigger: ({ snapshot }) => snapshot.matches('paying'),
        response: ({ snapshot }) => !snapshot.matches('paying')
      }
    ]
  });
  ```

- **Time bounds:** `within: { ms: 5000 }` on the run's clock, beside step counts.
- **SUT observations:** temporal predicates receive `observation` (the SUT's `read()`) and `elapsed`. `sut.agreement: { within }` lets a SUT lag the model by a bounded number of steps or milliseconds.
- **Monitor machines:** `{ type: 'monitor', machine }` watches every step; a `'violation'` tag fails the run, ending in a `'hot'` state fails it as stuck.
- **`checkModel(machine, { temporal })`** proves properties on the model's state graph and returns lasso counterexamples for liveness violations, under weak fairness for invoke results and delays.

`runner.finish()` is now async; custom adapters must `await` it.

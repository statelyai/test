---
title: 'Coverage in CI'
description: 'Fail CI when coverage drops, write coverage reports, and inspect what a campaign generated.'
---

The examples use `cartMachine`, `events`, and `cartSut` from the [quick start](./quick-start.md).

## Gate CI on coverage

`assertTestCoverage()` throws when a dimension's ratio of
`covered / (covered + uncovered)` is below its threshold. The error message
contains the formatted report:

```ts
const { coverage } = await propertyTest(cartMachine, { events, sut: cartSut });

assertTestCoverage(coverage, { transitions: 1, stateNodes: 1, unknown: 'fail' });
```

`unknown: 'fail'` rejects unknown entries in every dimension with a threshold.
By default, ratios use covered and uncovered entries. Unknown entries and
entries classified as unreachable are excluded from that ratio. Add
`sutComparisons: 1` to require at least one model-to-SUT comparison.

A `transitionTargets` threshold counts static transitions and the function
transition branches that runs took. It cannot detect a function transition
branch that no run took. To require specific branches, check
`coverage.transitionTargets.covered` for their ids.

To stop a campaign as soon as coverage is reached, use `until`. Runs are
executed in batches of `batchRuns` (default `25`), up to `maxRuns` (default
`100`), and the condition is checked between batches:

```ts
const { coverage } = await propertyTest(cartMachine, {
  events,
  sut: cartSut,
  until: { transitions: 1 },
  maxRuns: 500
});

coverage.exploration.stoppedBecause; // 'until', 'budget', or 'failure'
```

Write reports as CI artifacts with the formatters. Each is deterministic for
the same coverage:

```ts
import { writeFile } from 'node:fs/promises';
import {
  formatTestCoverage,
  formatTestCoverageHTML,
  formatTestCoverageJUnit,
  testCoverageToJSON
} from '@statelyai/test';

await writeFile('coverage.md', formatTestCoverage(coverage, { format: 'markdown' }));
await writeFile('coverage.json', JSON.stringify(testCoverageToJSON(coverage)));
await writeFile('coverage.xml', formatTestCoverageJUnit(coverage, { suiteName: 'cart' }));
await writeFile('coverage.html', formatTestCoverageHTML(coverage, { title: 'Cart' }));
```

`testCoverageToJSON()` returns versioned, JSON-safe data:
`{ formatVersion: 1, totals, dimensions, eventCases, temporal, ... }`.
`totals` holds the campaign counters (`runs`, `steps`, `skipped`,
`generatedSteps`, `offModelSteps`, `invariantChecks`, `temporalChecks`,
`clockAdvances`, `sutComparisons`, and so on), and `dimensions` holds the
covered, uncovered, and unreachable ids for each coverage dimension.

The JUnit report has one `<testcase>` per transition and per state node:
`<failure>` for uncovered ids and `<skipped>` for unreachable or unknown ones.

To require that generated sequences reach a situation often enough, record it
with `classify()` or `label()` and set `expectLabels`:

```ts
await propertyTest(cartMachine, {
  events,
  invariant: ({ snapshot, classify }) => {
    classify(Object.keys(snapshot.context.items).length >= 2, 'two-skus');
  },
  expectLabels: { 'two-skus': { min: 0.1 } }
});
```

`min` is the share of attempted runs, from `0` to `1`, that recorded the label
at least once. `minCount` is a minimum total number of occurrences. Shrink
attempts are not counted.

## Inspect the distribution of generated data

`statistics: true` prints how executed events split across event cases, and
the share of runs that recorded each label, after a passing campaign:

```ts
await propertyTest(cartMachine, {
  seed: 1,
  events,
  statistics: true,
  invariant: ({ snapshot, classify }) => {
    classify(Object.keys(snapshot.context.items).length >= 2, 'two-skus');
  }
});
```

```
Test statistics (100 runs)

event cases (share of executed events):
   32.6%  ADD / default: 115 executed, 39 ignored
   35.7%  CHECKOUT / default: 126 executed, 44 ignored
   31.7%  REMOVE / default: 112 executed, 35 ignored

labels (share of runs):
   14.0%  two-skus: 26 recorded
```

`formatTestStatistics(coverage)` returns the same text for any coverage
object. Runs started while fast-check shrinks a counterexample are left out
of the labels and the event cases; `coverage.exploration.shrinkRuns` counts
them.

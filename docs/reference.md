---
title: 'API reference'
description: 'Every export, option, and result type of @statelyai/test.'
---

## Exports

<!-- Public exports from src/index.ts. -->

`createTestModel(model)` runs and replays [standalone models](./standalone-models.md).
It is also available from `@statelyai/test/paths`.

Other entry points and helpers include:

| Export | Description |
| --- | --- |
| `propertyTest(source, options)` | Runs a random-sequence campaign. Resolves with `{ coverage }`. |
| `testPaths(source, options?)` | Runs generated paths. Resolves with `{ coverage, results }`. |
| `createSut(logic, config)` | Creates a SUT with a typed event handler map. Also available from `@statelyai/test/paths`. |
| `createSourceCoverageSession(machine, control, options)` | Experimental execution sessions for instrumented source coverage. Requires the instrumented module's file-local `control` and an exact `options.runtimeId`. See [source-backed transition coverage](https://github.com/statelyai/xstate/blob/next/docs/model-based-testing.md#source-backed-transition-coverage). |
| `generateTestSuite(source, options)` | Records an offline suite from a passing campaign. |
| `pick(select, toPayload?)` | An event case that picks its payload from the current snapshot, with a fast-check index. |
| `createTestFailureStore(options?)` | The file-system store behind the `failures` option. |
| `fastCheckAdapter(options?)` | The fast-check `TestAdapter`. |
| `extractReplayPath(counterexample)` | Reads `replayPath` from a raw `fc.commands()` counterexample. |
| `eventsFromSchemas(machine, options?)` | Derives the `events` map from `schemas.events`. |
| `arbitraryFromSchema(schema, options?)` | Converts one Zod schema to an arbitrary. |
| `mergeEventGenerators(derived, explicit)` | Merges two `events` maps; explicit entries win. |
| `withScheduledSut(sut)`, `withScheduledReference(reference)` | Route async boundaries through the run's scheduler. |
| `withTiming(sut, options?)` | Delays, reorders and loses calls made through `context.timing`. See [Test concurrency](./concurrency.md#delay-reorder-and-lose-calls). |
| `getCurrentScheduler()` | The running `fc.Scheduler`, or `undefined`. |

The source coverage adapter also exports the types `SourceCoverageControl`,
`SourceCoverageSessionStep` and `SourceCoverageSessionOptions`.

`propertyTest()`, `testPaths()`, and `generateTestSuite()` take fast-check
options at the top level, derive events from schemas, and accept
`failures: true`, `{ dir, replay, key }`, or a `TestFailureStore`.

Replay, reporting, suites, and linearizability:

| Export | Description |
| --- | --- |
| `replayTest(source, fixture, options)` | Replays a `TestFixture`. |
| `ModelTestFailureError`, `ReplayNotReproducedError` | Error classes. |
| `serializeTestTrace(trace)` | Renders a trace as JSON-safe data. |
| `formatTestCoverage`, `formatTestCoverageJUnit`, `formatTestCoverageHTML`, `testCoverageToJSON` | Coverage reports. |
| `formatTestStatistics(coverage)` | The event-case and label distribution `statistics: true` prints. |
| `TestCampaignError` | Thrown when a `sometimes` property or a `reachable` target is never satisfied. |
| `assertTestCoverage(coverage, thresholds)` | Throws when coverage is below thresholds. |
| `replayTestSuite`, `replayTestSuiteFixture`, `describeTestSuite`, `testSuiteToJSON`, `parseTestSuite` | Offline suites. |
| `checkLinearizable(history, model, options?)` | Linearizability check. |
| `checkModel(machine, options)` | Checks temporal properties on the model's state graph. Also available from `@statelyai/test/paths`. See [Prove properties on the model](./temporal-properties.md#prove-properties-on-the-model). |
| `runParallelPropertyCommands(machine, options)` | Concurrent branches checked for linearizability. |

Subpath entrypoints:

| Entrypoint | Exports |
| --- | --- |
| `@statelyai/test/playwright` | `createPlaywrightSut`, `PlaywrightOracleError`, and the types `PlaywrightPage`, `PlaywrightSutConfig`, `PlaywrightEventAction`, `PlaywrightMock`, `PlaywrightOracles`, `PlaywrightTestInfo`. |
| `@statelyai/test/vitest` | `it` and `test` with `.model` and `.paths`, and `withModelTests`. |
| `@statelyai/test/effect-schema` | `eventsFromSchemas` with Effect Schema support, `fromEffectSchema`, `fromEffectSchemas`. |
| `@statelyai/test/tear` | `withTearSut`, `machineTest`, `checkLog`. See [below](#statelyaitesttear). |
| `@statelyai/test/schema` | `eventsFromSchemas`, `arbitraryFromSchema`, `mergeEventGenerators`. |

### `@statelyai/test/tear`

Needs `@anomaly/tear`. See [Test with tear](./tear.md).

`withTearSut(sut)` takes and returns a [`sut`](#sut).

`machineTest(machine, options)` returns a tear test:

| Option | Default | Description |
| --- | --- | --- |
| `id` | required | The test's id. |
| `host` | required | A local tear `host()`. `act` receives the machine's events, and `observe` returns what `projectModel` does. |
| `cases` | required | Payload arrays, or functions of the model's snapshot that return them, by event type. |
| `projectModel(snapshot)` | required | The model's side of the comparison, as JSON. |
| `advance` | `[]` | Clock moves tear may make, in milliseconds. Needs a host with `clock: 'virtual'`. |
| `concurrency` | none | Most events sent in the same tick, at least 2. |
| `cover` | none | The least percentage of passing runs that must reach a state, by state value. |
| `input`, `maxSteps`, `bug` | none | The machine's input, steps per run, and the name of a planted bug. |

`checkLog(machine, log, options?)` throws when the machine doesn't allow the log:

| Option | Default | Description |
| --- | --- | --- |
| `toStep(entry, index)` | the entry | An event, `{ after }` for a delayed transition that fired, or `undefined` to skip the entry. |
| `time(entry)` | none | When the entry was logged, in milliseconds. Delayed transitions must then be logged exactly when they are due. |
| `now` | none | The time now. Fails when a delayed transition is overdue. Needs `time`. |
| `startedAt` | the first entry's time, or `now` when the log is empty | When the app started. Pass it to check delays of the initial state: without it, one that is overdue can pass. |
| `observed`, `projectModel` | none | What the app shows now, and the model's side of the comparison. |
| `input` | none | The machine's input. |
| `name` | the machine's id | Names the failure. |

## Shared options

`propertyTest()`, `testPaths()`, and `generateTestSuite()` accept these:

| Option | Default | Description |
| --- | --- | --- |
| `events` | `{}` | Event types and their generators. See [Events](./events.md). |
| `deriveEvents` | `true` | Derives generators for event types with a runtime schema that `events` does not configure. `@statelyai/test` only. |
| `sut` | none | The system under test. See [`sut`](#sut). |
| `states` | none | Per-state assertions, run after every stable step. |
| `invariant` | none | `(context) => void`. Throws to fail the step. |
| `temporal` | `[]` | Temporal properties. See [Temporal properties](#temporal-properties). |
| `reachable` | none | State values, `'#id'` state node ids, or tags that at least one run must enter. |
| `failures` | none | Saves failing fixtures and replays them first. `true`, `{ dir?, replay?, key? }`, or a `TestFailureStore`. |
| `statistics` | `false` | Prints `formatTestStatistics(coverage)` after a passing campaign. |
| `reference` | none | A second implementation compared with the model. |
| `mode` | `'pure'` | `'pure'` or `'executed'`. See [Modes](./concepts.md#modes). |
| `actors` | none | Logic substituted for named actor sources. Executed mode only. |
| `outcomes` | none | Invoke sources replaced by stubs, with generators of `{ ok, output }` or `{ ok, error }`. |
| `input` | none | Machine input for every run. |
| `start` | none | `{ snapshot, serializeSnapshot }` to start every run from a snapshot. |
| `target` | none | `(context) => number`, recorded on every stable step for targeted search. |
| `collect` | none | `(trace, { passed, runIndex })`, called after every run. |
| `expectLabels` | none | `{ [label]: { min?, minCount? } }`. Fails the campaign when a label is too rare. |
| `inspect` | none | Shows the model's steps in a live inspector. An `inspect` callback, or `{ inspector, stepDelay? }`. See [Watch a test run live](./watch.md). |
| `drain` | `{ maxSteps: 10 }` | How a run ends while a temporal property or a lagging SUT is still waiting. See [Finish a run before deciding](./temporal-properties.md#finish-a-run-before-deciding). `false` decides at the last generated step. |

The `invariant`, `temporal`, and `target` functions receive a
`TestInvariantContext`: `snapshot`, `previousSnapshot`, `initialSnapshot`,
`event`, `effects` (the actions the step produced), `step`, `elapsed` (the
milliseconds advanced on the run's clock), `observation` (the SUT's `read()`
after `projectSut`, read only for runs with temporal properties), and
`label()`, `classify()`, and `target()`.

## `testPaths()` options

<!-- Options from PathOptions in src/engine/testPaths.ts -->

In addition to the shared options:

| Option | Default | Description |
| --- | --- | --- |
| `pathGenerator` | `'shortest'` | `'shortest'`, `'simple'`, `'edges'`, or a custom `PathGenerator`. |
| `cases` | none | Exact payload arrays or snapshot functions, keyed by event type. An entry overrides any generator for that type. Implies `'edges'`. |
| `checkUnhandled` | none | A map of event types to `true` or predicates receiving `{ snapshot, event }`. Adds no-op checks only where the machine cannot handle the event. Implies `'edges'`. |
| `paths` | none | Runs these paths instead of generating any. They can contain invoke results (`xstate.done.actor`, `xstate.error.actor`) and delays (`xstate.after`). |
| `fromEvents` | none | Runs the single path built from this event sequence. Accepts the same events as `paths`. |
| `strictReplay` | none | With `fromEvents` on an XState machine, rejects unhandled events before SUT setup. Use `start.snapshot` or `fromState` to replay from a snapshot. Pass `true` or `{ allowUnhandled: ({ snapshot, event }) => boolean }` for intentional no-ops. |
| `cover` | none | Plans walks that collectively cover the named steps or consecutive step sequences before executing them. |
| `samples` | `3` | Payloads sampled from each event case and outcome generator. An integer of at least `1`. |
| `seed` | `0` | Sampling seed. Each case samples from its own stream, so adding a case leaves the other cases' payloads unchanged. |
| `limit` | `10_000` | Traversal steps before path generation throws. A context that grows without bound reaches it; merge states with `serializeState` or prune with `stopWhen`. |
| `stopWhen` | none | Stops expanding a state when it returns `true`. |
| `toState` | none | Keeps only paths that end in a matching state. |
| `fromState` | initial state | Starts traversal from this snapshot. |
| `allowDuplicatePaths` | `false` | Keeps prefix paths in strategies that deduplicate paths. |
| `serializeState`, `serializeEvent` | built in | Identity functions for traversal. |

`'edges'` plans one run per enabled event from each reachable active
machine snapshot, including events with shared destinations and enabled
events that leave state unchanged. Each run uses a shortest prefix to the
source snapshot. It discovers concrete event types from the machine and uses
`cases`, configured or derived generators, or an empty payload. Supply
concrete event names for wildcard handlers. Timers and invoke outcomes follow
the same rules as other path strategies. Edge mode keeps each planned path
and concrete event case, so `allowDuplicatePaths` and `serializeEvent` do not
apply.

Edge traversal collects machine invariant and transition `ensures` violations
during planning. After exploring the remaining branches, it throws
`TestContractViolationError` with the original errors and their event traces.

`checkUnhandled` adds one path ending in a selected unhandled event. The
event must leave the model snapshot unchanged, and when `sut.read()` and
`sut.projectModel()` are supplied, the runner compares the resulting SUT
observation with that same model snapshot. Probes do not expand the graph.
`stopWhen` stops expansion at matching snapshots. `toState` keeps only paths
ending at matching snapshots. `limit` counts planned paths, including the
initial check, before filtering by `toState`.

`cover.requirements` maps a name to a predicate or a nonempty array of
predicates that must match consecutive steps. Predicates receive the event,
its case name, the current snapshot, and `snapshots` in chronological order.
By default the window contains the previous and current snapshots. Set
`snapshotWindow` to look further back. The current snapshot is always
`snapshots.at(-1)`.

The experimental planner prefers fewer walks, then fewer total events. Each
walk starts a fresh SUT session and contains at most `maxStepsPerPath` events
(20 by default). Set `cover.maxPaths` to cap fresh SUT sessions. Stored fixture
replays count toward the cap when enabled. If the stored fixtures and planned
walks would exceed the cap, the run fails before creating a session.
A sequence must match within one walk, and every walk must end at `toState`
when supplied.

When `cover` starts from `fromState`, a failure fixture records the model's
persisted snapshot. Save `error.fixture` yourself for snapshot-starting runs.
To replay a fixture generated from the same machine, restore the persisted
snapshot through `restoreSnapshot`:

```ts
import type { Snapshot } from 'xstate';
import { restoreActor } from 'xstate/persist';
import { replayTest } from '@statelyai/test/paths';

await replayTest(machine, fixture, {
  restoreSnapshot: (snapshot) =>
    restoreActor(machine, snapshot as Snapshot<unknown>).getSnapshot(),
  sut
});
```

Planning uses user events, including no-ops, in pure mode. The `limit` budget
applies to both finding and combining walks. If planning fails,
`testPaths()` reports the reason and any missing requirements before creating
SUT sessions. With `failures: { replay: 'only', key }`, it replays the saved
failures instead.

`testPaths()` rejects `commands`. It resolves with `results`, one
`{ path, passed, error }` per path, and sets `coverage.exploration.strategy`
to `'paths'` and `stoppedBecause` to `'paths'`. It throws on the first failing
path.

After every step, the run's snapshot is compared with the snapshot traversal
planned for that step, using `serializeState`. A run that departs from its
path, such as an event the machine no longer accepts or a service that
resolved on its own, fails with
`Path diverged at step N: expected <state>, got <state>`.

## `propertyTest()` options

In addition to the shared options:

| Option | Default | Description |
| --- | --- | --- |
| `commands` | none | Generators for `advance` (milliseconds), `checkpoint` (`{ label? }`), and `stop` (`{}`) commands. Each may be `{ generate, weight }`. |
| `until` | none | Stop condition. See below. Enables batching. |
| `batchRuns` | `25` | Runs per batch when batching. |
| `maxRuns` | `100` | Total runs when batching. In `@statelyai/test`, defaults to `numRuns` when that is set. |
| `frontiers` | none | Paths to start runs from, which [can contain invoke results and delays](./services-and-timers.md#test-delayed-transitions): an array, `{ paths, select?, runsPerFrontier? }`, `'auto'`, `{ strategy: 'uncovered', maxFrontiers?, runsPerFrontier?, limit? }`, or `{ strategy: 'target', maxFrontiers?, runsPerFrontier? }`. |
| `swarm` | `false` | `true`, or `{ minCases?, seed? }`. |
| `offModelRatio` | none | Share of off-model steps (0 to 1) each run steers toward. See [Events](./events.md). |
| `concurrency` | `1` | Most events per concurrent round (2 to 4). Needs `mode: 'pure'`. See [Test concurrency](./concurrency.md). |
| `roundOrder` | `'any'` | Which orders of a round may explain the SUT: `'any'`, or `'sent'` for a SUT that acts on each call when it is made. See [Test concurrency](./concurrency.md). |
| `adapter` | fast-check | Replaces the generator engine. |

Without `until` and without `frontiers: 'auto'` or `{ strategy: 'target' }`,
the adapter runs once with its own `numRuns`.

`until` is a function `(coverage) => boolean`, or an object in which every
key must hold:

| Key | Holds when |
| --- | --- |
| `stateNodes`, `transitions`, `transitionPairs`, `requirements` | `covered / (covered + uncovered)` is at least the value. |
| `unknown: 'fail'` | Every coverage dimension with a threshold has zero unknown entries, including conditions nested under `any`. |
| `eventCases` | The share of event cases executed at least once is at least the value. |
| `runs` | At least this many runs completed. |
| `timeMs` | At least this many milliseconds elapsed. |
| `any` | At least one of the listed conditions holds. |

`frontiers` defaults: `maxFrontiers` is `5`, `runsPerFrontier` is an even
split of the batch, and `limit` is `1000`. `swarm` defaults: `minCases` is
half the declared cases, rounded up, and `seed` is `0`.

## fast-check options

`propertyTest()` and `generateTestSuite()` from `@statelyai/test` pass these
options to fast-check:

| Option | Description |
| --- | --- |
| `seed`, `path`, `replayPath` | Reproduce a run. `replayPath` is the `fc.commands()` replay path. |
| `numRuns` | Runs per adapter call. fast-check defaults to `100`. |
| `maxCommands` | Maximum generated commands per run. |
| `scheduler` | `true` or `{ act }`. See [Test concurrency](./concurrency.md). |
| `endOnFailure`, `interruptAfterTimeLimit`, `markInterruptAsFailure`, `skipAllAfterTimeLimit`, `timeout`, `maxSkipsPerRun` | Run limits. |
| `reporter`, `asyncReporter` | Called with fast-check's run details after every adapter run: once per campaign, or once per batch with `until` or `frontiers`. |
| `verbose`, `includeErrorInReport` | With `verbose` set to `1` (or `true`) or above, the failure message ends with fast-check's report, `fc.defaultReportMessage()`. |
| `randomType`, `unbiased`, `skipEqualValues`, `ignoreEqualValues`, `plugins` | Generation. |

## `sut`

<!-- createSut() and the session hooks from src/createSut.ts and src/engine/propertyTest.ts. -->

`createSut(logic, config)` takes an actor logic such as the model machine
and uses it to infer the event and snapshot types. Return an `events` map
from `config.create()`, alongside hooks such as `read`, `settle`, and
`dispose`. Each handler gets `(event, context)`, with the payload narrowed
to its event type and the same step context as `send()`.

With named event types, the map requires a handler for each declared event.
Use an explicit no-op for events that intentionally have no effect. If the
logic accepts arbitrary event types, a missing handler fails when the
runner sends that event. Configure payload generation in the runner's
`events` or `cases` options.

`TestSut`:

| Member | Description |
| --- | --- |
| `create(context)` | Creates a session for one run. `context` has `logic`, `input`, `snapshot` (the start snapshot, if any), `seed` (a 32-bit seed for the run; shrinks and `replayTest()` reuse it), `label`, `classify`, and `target`. |
| `projectModel(snapshot)` | Projects the model snapshot to compare with `read()`. |
| `projectSut(observed)` | Normalizes the value from `read()`. Defaults to identity. |
| `equivalent(model, observed)` | Compares the projections. Defaults to structural deep equality. |
| `agreement` | `'every-step'` (the default) fails on the first step where the projections differ. `{ within }` lets the SUT lag: each observation may match the model's projection from any of the last `within` steps (or `{ ms }`), and the run must end, after draining, with the two equal. |
| `accepted(result, event)` | Says whether the SUT accepted the event, from `send()`'s result. Must be `true` for on-model events and `false` for off-model ones. A throwing send for an off-model event counts as `false`; for an on-model event it fails with `SUT send failed`. |
| `complete({ passed, failure })` | Called once when the campaign ends, after every session was disposed. A run that exceeded its time limit may leave a session open for longer: one that takes more than a second to dispose, or one whose `create()` is still pending, which is disposed once it is created. `failure` is the error the campaign throws. |

`TestSutSession`, returned by `create()`:

| Member | Description |
| --- | --- |
| `send(event, context)` | Performs the event. May return a reply for `accepted()`. `context.snapshot` is the model snapshot after the event (in a concurrency round, after this event alone; `context.round` is then set). `context.case` is `{ type, name }` for generated events. |
| `read()` | Reads the observable state for comparison. |
| `states` | Per-state assertions, `(snapshot, session) => void`. Replaces the top-level `states`. |
| `settle()` | Waits for quiescence before each comparison. |
| `receive({ signal })` | Returns the next SUT output as a model event for `propertyTest()` and `replayTest()`. |
| `advance(ms)` | Advances the SUT's clock and returns the events that fired. In executed mode it is called whenever the model's clock moves, and the returned events are ignored. |
| `checkpoint(label?)` | Handles a `checkpoint` command. |
| `stop()` | Handles a `stop` command. |
| `check()` | Runs after every stable step, after the comparison. Throws to fail the step with `SUT check failed after N steps`. |
| `dispose({ passed, failure })` | Tears the session down at the end of the run. `failure` is the run's `ModelTestFailureError`, when an oracle failed. A run that exceeds `timeout` or `interruptAfterTimeLimit` is disposed right away, with `passed: false`, even if one of its hooks never settles. A `dispose` that was already running at that point keeps the result it was given. |

`reference` has the same structure: `create()` returns
`{ transition(event), read(), stop?, dispose? }`, and `projectModel` is
required. `projectReference(observed)` optionally normalizes what the
reference's `read()` returns before the comparison. `transition()` receives only the
events a run sends. In executed mode it does not receive invoke results or
delays, including those in `frontiers`.

## Temporal properties

Each property has a `type`, an `id`, and an optional `description`, and is
checked on every stable step:

| `type` | Fields | Fails when |
| --- | --- | --- |
| `always` | `predicate` | `predicate` is false on some step. |
| `never` | `predicate` | `predicate` is true on some step. |
| `eventually` | `predicate`, `within?` | `predicate` is not true within `within`, or before the run ends. |
| `until` | `hold`, `until`, `within?` | `hold` stops holding before `until` holds, or `until` does not hold within `within`, or before the run ends. |
| `respond` | `trigger`, `response`, `within?` | A step on which `trigger` holds is not followed by a step on which `response` holds within `within`, or before the run ends. The response may hold on the trigger step. |
| `monitor` | `machine` | The monitor machine enters a state tagged `'violation'`, or ends the run in a state tagged `'hot'`. It receives a `TestMonitorEvent` (`type: 'test.step'`, plus `snapshot`, `previousSnapshot`, `event`, `effects`, `step`, `elapsed` and `observation`) on every stable step. |
| `sometimes` | `predicate` | `predicate` holds on no step of any run. Checked when the campaign ends. |

`within` is a number of stable steps, `{ steps }`, or `{ ms }` on the run's
clock: the simulated clock in executed mode, the sum of `advance` commands in
pure mode. A step bound counts every step, including generated events the
model ignores. A time bound is checked when the response arrives, so a
response that lands late inside one long `advance` still fails.

When a run ends, each open property gets one of four verdicts, after the
run [drains](./temporal-properties.md#finish-a-run-before-deciding):

| Verdict | When | Counted as |
| --- | --- | --- |
| satisfied | The property held. | `satisfied` |
| violated | A step broke it. | `failed` |
| stuck | The run went quiet (nothing left to deliver but new input) while the property was still waiting, and no step bound remains. The failure's summary says `stuck`, and `fixture.temporalFailure.verdict` is `'stuck'`. | `failed` |
| inconclusive | The drain ran out before the run went quiet, or a step bound has not elapsed. | `inconclusive` |

An id that is inconclusive in every run and satisfied in none is listed in
`coverage.temporal.inconclusive`.

## Coverage

`TestCoverage`:

| Field | Description |
| --- | --- |
| `states`, `stateNodes`, `configurations`, `statuses`, `eventTypes`, `transitions`, `frontiers` | `TestCoverageDimension`: `counts`, `covered`, `uncovered`, `unreachable`, `unknown`. |
| `transitionTargets` | A dimension of `["transitionTarget", source, eventType, index, targetIds]` ids. `targetIds` is the sorted list of target state node ids the transition resolved to, or `[]` for a targetless transition. `source`, `eventType`, and `index` match the transition's id in `transitions`, `["transition", source, eventType, index]`. Static transitions are declared up front; function transition branches appear once a run takes them. |
| `transitionPairs` | A dimension of `"<first> -> <second>"` ids plus `truncated`. Only pairs of transitions with static targets are declared up front, up to 2,000; a pair involving a transition whose target is computed by a function appears once a run takes it. |
| `requirements` | A dimension of `meta.requirements` ids plus `sources`, the state nodes and transitions that declare each id. |
| `eventCases` | `{ [caseId]: { weight, generated, applicable, executed, ignored } }`. |
| `labels` | `{ [name]: { count, values, share } }`. `share` is the fraction of attempted runs that recorded the label. Shrink attempts are not counted. |
| `temporal` | `satisfied`, `failed`, and `inconclusive` property ids; `counts`, `{ [id]: { satisfied, failed, inconclusive } }` in runs; and `warnings` for bounds that can never fail. |
| `exploration` | `TestExplorationBounds`. See below. |
| `runs`, `steps`, `skipped`, `prefixSteps`, `generatedSteps`, `offModelSteps`, `invariantChecks`, `temporalChecks`, `clockAdvances`, `checkpoints`, `stops`, `sutComparisons`, `oracleComparisons` | Counters. |

`exploration`:

| Field | Description |
| --- | --- |
| `strategy` | `'property'` or `'paths'`. |
| `pathCount`, `pathGenerator` | Paths only. |
| `mode` | `'pure'` or `'executed'`. |
| `configuredRuns`, `completedRuns`, `attemptedRuns` | `attemptedRuns` includes shrink attempts. |
| `shrinkRuns` | Runs started after the first failing run, while the counterexample was shrunk. |
| `maximumSequenceLength`, `maximumObservedSequenceLength` | Configured and observed sequence lengths. |
| `frontiers`, `seeds` | Per-frontier budgets, and the adapter seeds and paths used. |
| `swarm` | `{ runs, averageEnabled }`, or `null`. |
| `target` | `{ best, label, improvements }`. `best` is `-Infinity` when unused. |
| `stoppedBecause` | `'until'`, `'budget'`, `'failure'`, `'paths'` (`testPaths()` ran every path), or `'replay'` (`failures.replay` was `'only'`). |
| `truncated`, `truncationReasons` | Why exploration was cut short. |
| `pendingActorSteps` | Executed-mode steps that settled while an invoked or spawned actor's asynchronous work was still in flight. Those timeline entries list the actors in `pendingActors`. |

Add requirement ids with `meta.requirements` (a string or an array) on state
nodes and transitions. A requirement is covered when any state node or
transition that declares it is covered.

## `ModelTestFailureError`

<!-- ModelTestFailureError and failure traces from src/engine/propertyTest.ts -->

| Field | Description |
| --- | --- |
| `summary` | The short message, such as `Property observation diverged`. `testPaths()` prefixes it with the failing path: `Path 2 (ADD → REMOVE) failed: …`. |
| `message` | `summary` and the cause's message; a `Reproduce:` line with the fast-check `seed`, `path`, and `replayPath`; a `Fixture:` line when `fixture` is set; `Shrunk N time(s)` when fast-check shrank the counterexample; `Saved: <file>` when `failures` saved it; then the trace, one line per entry, and fast-check's report when `verbose` is set. |
| `trace` | `TestTrace`: `start`, `initialSnapshot`, `timeline`, `events`, `commands`, `steps`, `finalSnapshot`, `finalObservation`, `swarm`, `mode`, `outcomes`. |
| `cause` | The error thrown by the oracle or the SUT. |
| `fixture` | A `TestFixture` for `replayTest()`. Not set when a `testPaths()` path diverged from its planned states. |
| `replay` | fast-check metadata: `engine`, `engineVersion`, `seed`, `path`, `replayPath`, `numShrinks`, `data`. |
| `coverage` | Coverage up to the failure. |

`trace.timeline` entries have a `kind`: `'event'`, `'command'` (`advance`,
`checkpoint`, `outcome`, `stop`), or, in executed mode, `'actorEvent'` for a
transition the actor system made on its own.

The trace in `message` has one line per entry:
`N. <origin> <event> -> <state>`. The origin is `generator`, `prefix`, or
`clock` for sent events, `timer` for `xstate.after` events and `advance`
commands, `outcome` for invoke results, and `actor(<id>)` for a child actor's
own transition. `<state>` is `formatSnapshot(snapshot)`, which defaults to
`{ value, context }`; pass `formatSnapshot` to `propertyTest()`,
`testPaths()`, or `replayTest()` to print something else. A step whose SUT or
reference observation differs from the model adds `model:` and `observed:`
lines.

If the SUT's `send()` throws or rejects, the error keeps the original `cause`. The
trace marks the attempted event with `sutSendFailed: true` and retains the
completed steps. The fixture replays those steps and tries the failed send again.

## `TestFixture`

```ts
interface TestFixture {
  formatVersion: 2;
  machine?: { id?: string; version?: string };
  start: { type: 'input'; input: unknown } | { type: 'snapshot'; snapshot: unknown };
  timeline: { kind: 'event' | 'command'; command: TestCommand }[];
  failedAt?: number; // absent on fixtures from passing runs
  temporalFailure?: { type; id; description?; within?; atStep: number };
  swarm?: string[];
  mode?: 'pure' | 'executed';
  outcomes?: { src: string; actorId?: string; occurrence: number; outcome: TestActorOutcome }[];
  stubs?: string[]; // invoke sources the run stubbed, resolved or not
}
```

Errors in commands and outcomes are recorded as
`{ "@error": name, message }`, since `JSON.stringify()` turns an
`Error` into `{}`. `replayTest()` turns them back into `Error` objects.

A `TestCommand` is `{ type: 'event', event, phase, origin, caseId? }`,
`{ type: 'advance', milliseconds, deliveredEvents }`,
`{ type: 'checkpoint', label? }`,
`{ type: 'outcome', src, actorId?, outcome }`, or
`{ type: 'stop' }`. Received output events have `origin: 'receive'`. A
failed receive is recorded as a `receive` command. Events delivered by a SUT
clock appear twice: in the
`advance` command's `deliveredEvents`, and as the following `event` entries
with `origin: 'clock'`. `replayTest()` rejects a fixture in which the two
disagree.

## `replayTest()`

`replayTest(source, fixture, options)` resolves with the
`ModelTestFailureError` thrown at the recorded step, or with the replayed `TestTrace` when `expect` is `'pass'`.

| Option | Default | Description |
| --- | --- | --- |
| `expect` | `'failure'` | `'failure'` stops at `failedAt` and resolves with the failure at that step, whatever its cause. It throws `ReplayNotReproducedError` when nothing fails, and the failure itself when it happens at another step or the fixture records no failure. `'pass'` replays everything, resolves with the trace, and throws any failure. |
| `invariant`, `temporal`, `sut`, `reference`, `states` | none | The oracles to replay against. |
| `mode` | the fixture's mode | `'executed'` replays against a real actor with recorded outcomes stubbed. |
| `actors` | none | Logic to provide before replaying. Executed mode only. |
| `restoreSnapshot` | none | Required for fixtures that start from a snapshot. |

## `TestSuite`

`{ formatVersion: 1, machineId?, machineVersion?, generatedAt?, fixtures, coverage }`,
where `coverage` is `testCoverageToJSON()` of the whole campaign.
`generateTestSuite()` takes the `propertyTest()` options plus:

| Option | Default | Description |
| --- | --- | --- |
| `select` | `'minimal'` | `'minimal'` keeps the smallest greedy subset of traces that preserves the covered set. `'all'` keeps every distinct trace. |
| `maxFixtures` | none | Upper bound on fixtures. |
| `generatedAt` | none | Recorded as-is. Omit it to keep the file byte-stable. |

## `TestAdapter`

`TestAdapter.run(request)` receives:

| Field | Description |
| --- | --- |
| `events` | `{ type, caseId, generator, weight }` per event case. |
| `commands` | `{ type, generator, weight, src? }` per configured command. `type` is `'advance'`, `'checkpoint'`, `'stop'`, or `'outcome'`; `src` is set for `'outcome'`. |
| `runBudget` | Runs to use, when a frontier or batch fixes it. |
| `runOffset` | Runs completed by earlier batches. Offset a fixed seed by it. |
| `createEvent(type, payload)` | Builds a typed event. |
| `createRunner()` | Creates a `PropertyScenarioRunner` for one run or shrink attempt. |

Each run:

1. `createRunner()`, then `await runner.start()`.
2. For each step: an event (`runner.canRunGenerated(type, generated, caseId)`,
   then `await runner.runGenerated(type, generated, caseId)`), a command
   (`runner.canRunCommand(true)`, then `advance(ms)`, `checkpoint(label)`, or
   `stop()`), or an outcome (`runner.canRunOutcome()`, then
   `outcome(src, outcome)`). An outcome goes to the oldest waiting actor of
   `src`.
3. `await runner.finish()`. It drains pending temporal obligations, so it can
   run more steps and throw.
4. `await runner.dispose()`, always.

To support `receive()`, call `runner.start('live')`. Call
`runner.receiveBeforeInput()` before checking a generated input and before
finishing the run. If runtime commands can release a pending output, pass
`false` to receive only ready outputs before processing those commands.
Use the default at the end of the sequence to wait for a required response.

`run()` resolves with `{ runs, exploration, error?, replay? }`.
`exploration` has `configuredRuns`, `maximumSequenceLength`, and optionally
`engine`, `seed`, `path`, `truncated`, and `truncationReasons`.

## `eventsFromSchemas()`

`eventsFromSchemas(machine, options?)`:

| Option | Default | Description |
| --- | --- | --- |
| `eventsWithoutSchema` | `'empty'` | `'empty'` generates `{}` for handled event types with no schema. `'skip'` leaves them out. |
| `fallback` | none | `(schema, path) => arbitrary \| undefined` for unrecognized schemas. |

Supported Zod (v3 and v4) kinds: `object`, `interface`, `string`, `number`,
`int`, `bigint`, `boolean`, `date`, `literal`, `enum`, `nativeEnum`, `union`,
`array`, `set`, `tuple`, `record`, `optional`, `nullable`, `default`,
`prefault`, `catch`, `readonly`, `nonoptional`, `lazy`, `null`, `undefined`,
`void`, `any`, and `unknown`. Mapped checks: lengths, numeric ranges, `int`,
`multipleOf`, `email`, `uuid`, `url`, `regex`, `startsWith`, `endsWith`,
`includes`, `trim`, `toLowerCase`, and `toUpperCase`. An unsupported kind or
check, a recursive schema, a string with two formats, or a schema that no value
satisfies throws an error naming the schema path, such as `'SET.when'`. A
`type` field in a generated payload is removed.

A handled event type without its own schema key uses the schema of the first
wildcard key it matches, such as `'user.*'`, in both `eventsWithoutSchema`
modes.

## `createPlaywrightSut()`

`createPlaywrightSut(page, config)` returns a `TestSut`. `page` is any object
with the parts of Playwright's `Page` the configuration uses; a real `Page` is
assignable.

| Option | Default | Description |
| --- | --- | --- |
| `events` | required | `(page, event) => void` per event type. |
| `read` | none | Projects the page to a value comparable with `projectModel`. |
| `projectModel` | none | Projects the model snapshot. |
| `states` | none | `(page, snapshot) => void` per state key. |
| `projectSut` | identity | Normalizes the value from `read`. |
| `equivalent` | deep equality | Compares the projections. |
| `settle` | `page.waitForLoadState('load')`, then a microtask flush | Runs before each comparison. |
| `advance` | `page.clock.runFor(ms)` | Handles `advance` commands. May return delivered events. |
| `checkpoint` | screenshot | Writes `<screenshotDir>/<label>.png`, or `checkpoint-<n>.png` without a label. |
| `screenshotDir` | `'property-screenshots'` | Directory for checkpoint screenshots. |
| `reset` | none | Runs when a run's session is created. |
| `stop` | none | Handles `stop` commands. |
| `dispose` | none | Runs when a run's session is disposed. |
| `mocks` | none | `(page) => void` per case key, run before the event action. |
| `caseOf` | `event.case ?? event.type` | Mock key for events without a generated case: prefix, clock, and replayed events. |
| `oracles` | `'defaults'` | Page oracles checked after every stable step. `'defaults'` is `{ pageError: true, console: 'error', http: 400, unhandledRejection: true }`. `false`, or an object in which omitted oracles are off. |
| `testInfo` | none | Playwright's `testInfo`. Failure artifacts are attached to it. Required when `trace` or `screenshots` is on. |
| `trace` | `'retain-on-failure'` with `testInfo`, else `'off'` | Records a trace per run with `page.context().tracing`. `'retain-on-failure'` attaches the failing run's trace; `'on'` also attaches the last run's trace of a passing campaign. Left alone when tracing is already running. |
| `screenshots` | `'on-failure'` with `testInfo`, else `'off'` | `'on-failure'` attaches a screenshot of the page at the end of the failing run; `'every-step'` attaches one per stable step of the failing run. |
| `step` | none | `(name, body) => Promise`, such as `(name, body) => test.step(name, body)`. Wraps each event action. |

A failing campaign with `testInfo` also attaches `fixture.json`, the failure's
`TestFixture`.

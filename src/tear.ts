/**
 * `@statelyai/test/tear` — use a model with tear
 * (https://github.com/anomalyco/tear), a deterministic simulation runtime.
 *
 * - `withTearSut()`: `propertyTest()` and `testPaths()` choose the events, and
 *   tear's virtual clock and seeded randomness run the app.
 * - `machineTest()`: `tear test` chooses the events, and a machine says which
 *   states the app may be in.
 * - `checkLog()`: a tear test of any shape, such as several processes on a
 *   simulated network, checks what an app logged against a machine.
 */
import {
  assert,
  choice,
  env,
  test,
  type ActionOf,
  type Choice,
  type LocalHost,
  type SnapshotsOf,
  type Test,
  type TestAction
} from '@anomaly/tear/mbt';
import {
  getMicrosteps,
  initialTransition,
  isUnhandled,
  transition,
  type AnyMachineSnapshot,
  type AnyStateMachine,
  type EventFromLogic,
  type EventObject,
  type InputFrom,
  type LogicalTimer,
  type Snapshot,
  type SnapshotFrom
} from 'xstate';
import {
  defaultEquivalent,
  defaultFormatSnapshot,
  formatEventForTrace,
  snapshotKey,
  type TestSut,
  type TestSutSession
} from './engine/propertyTest.ts';
import type { TestPathsOptions } from './engine/testPaths.ts';

/** Timers one clock move may fire before the model counts as stuck in a loop. */
const MAX_TIMERS_PER_MOVE = 10_000;

// ------------------------------------------------- Stately Test runs the test

// Typed as records, so that a new member can't be left out.
const sutMembers: Record<keyof TestSut<any, any>, true> = {
  accepted: true,
  agreement: true,
  complete: true,
  create: true,
  equivalent: true,
  projectModel: true,
  projectSut: true
};
const sessionMembers: Record<keyof TestSutSession<any, any>, true> = {
  advance: true,
  check: true,
  checkpoint: true,
  dispose: true,
  read: true,
  receive: true,
  send: true,
  settle: true,
  states: true,
  stop: true
};

/** Copies the members of an object or class instance, with bound methods. */
function bound<T extends object>(target: T, members: Record<keyof T, true>): T {
  const copy: Partial<T> = {};
  for (const key of Object.keys(members) as (keyof T)[]) {
    const value = target[key];
    if (value === undefined) continue;
    copy[key] = typeof value === 'function' ? value.bind(target) : value;
  }
  return copy as T;
}

/**
 * Runs a system under test on tear's virtual clock and seeded randomness.
 *
 * Every run starts on a fresh clock with no timers, seeded with the run's
 * seed. Executed-mode time moves the clock, and each comparison waits until
 * the app's work that is already due has finished. The test must run under
 * tear's Bun, Vitest or Jest runner.
 *
 * @experimental
 */
export function withTearSut<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
>(sut: TestSut<TSnapshot, TEvent>): TestSut<TSnapshot, TEvent> {
  return {
    ...bound(sut, sutMembers),
    create: async (context) => {
      // Loaded here so that `tear test` files, which bring their own runtime,
      // never load this one.
      const { currentDstController, dst } = await import('@anomaly/tear/dst');
      if (!currentDstController()) {
        throw new Error(
          'withTearSut() needs a test running under tear. With Bun, preload "@anomaly/tear/bun/preload" and name the file *.dst.test.ts. With Vitest, add tearVitestPlugin() from "@anomaly/tear/vitest".'
        );
      }
      const reset = () => dst.configure({ seed: BigInt(context.seed) });
      // Drops the run's timers, so tear doesn't report them as leaked. It
      // throws an error the app left behind, which must not hide the failure
      // of a run that already failed.
      const cleanUp = (passed: boolean) => {
        try {
          reset();
        } catch (error) {
          if (passed) throw error;
        }
      };
      reset();
      let session: TestSutSession<TSnapshot, TEvent>;
      try {
        session = await sut.create(context);
      } catch (error) {
        cleanUp(false);
        throw error;
      }
      return {
        ...bound(session, sessionMembers),
        settle: async () => {
          await dst.advanceMs(0);
          await session.settle?.();
        },
        advance: async (milliseconds) => {
          await dst.advanceMs(milliseconds);
          return (await session.advance?.(milliseconds)) ?? [];
        },
        dispose: async (result) => {
          let disposed = false;
          try {
            await session.dispose?.(result);
            disposed = true;
          } finally {
            cleanUp(result.passed && disposed);
          }
        }
      };
    }
  };
}

// ------------------------------------------------------- The model, with time

/** A model state: a snapshot, the time, and when each pending timer started. */
interface ModelState {
  readonly snapshot: AnyMachineSnapshot;
  readonly now: number;
  readonly started: ReadonlyMap<LogicalTimer, number>;
  /** Units of `now` and `started` in a millisecond. */
  readonly perMs: number;
}

function toState(
  snapshot: AnyMachineSnapshot,
  now: number,
  perMs: number,
  previous?: ModelState
): ModelState {
  return {
    snapshot,
    now,
    perMs,
    // A timer keeps its identity for as long as it is pending.
    started: new Map(
      snapshot.timers.map((timer) => [
        timer,
        previous?.started.get(timer) ?? now
      ])
    )
  };
}

function getInitialState(
  machine: AnyStateMachine,
  input: unknown,
  now: number,
  perMs = 1
): ModelState {
  const [snapshot] = (initialTransition as any)(machine, input) as [
    AnyMachineSnapshot
  ];
  return toState(snapshot, now, perMs);
}

/** Applies an event; `handled` is whether the machine had a transition for it. */
function send(
  machine: AnyStateMachine,
  state: ModelState,
  event: EventObject
): { readonly state: ModelState; readonly handled: boolean } {
  const result = transition(machine, state.snapshot, event);
  return isUnhandled(state.snapshot, result)
    ? { state, handled: false }
    : {
        state: toState(
          result[0] as AnyMachineSnapshot,
          state.now,
          state.perMs,
          state
        ),
        handled: true
      };
}

function getTimerEvent(timer: LogicalTimer): EventObject {
  const key =
    timer.id !== undefined
      ? { id: timer.id }
      : timer.seq !== undefined
        ? { seq: timer.seq }
        : { event: timer.event };
  return {
    type: 'xstate.timer',
    ...key,
    occurrence: timer.occurrence
  } as unknown as EventObject;
}

const fire = (
  machine: AnyStateMachine,
  state: ModelState,
  timer: LogicalTimer
): ModelState => send(machine, state, getTimerEvent(timer)).state;

/** Whether the machine takes a transition when the timer fires. */
const takesTransition = (
  machine: AnyStateMachine,
  state: ModelState,
  timer: LogicalTimer
) =>
  getMicrosteps(machine, state.snapshot, getTimerEvent(timer)).some(
    ([, , transitions]) => transitions.length > 0
  );

const dueAt = (state: ModelState, timer: LogicalTimer) =>
  state.started.get(timer)! + timer.delay * state.perMs;

/** The pending timer due first; the one scheduled first on a tie. */
function getNextTimer(state: ModelState): LogicalTimer | undefined {
  let next: LogicalTimer | undefined;
  for (const timer of state.snapshot.timers) {
    if (!next || dueAt(state, timer) < dueAt(state, next)) next = timer;
  }
  return next;
}

/** Moves the model's clock to `time`, firing every timer due on the way. */
function advanceTo(
  machine: AnyStateMachine,
  state: ModelState,
  time: number
): ModelState {
  for (let fired = 0; ; fired++) {
    const timer = getNextTimer(state);
    if (!timer || dueAt(state, timer) > time) {
      return { ...state, now: Math.max(state.now, time) };
    }
    if (fired === MAX_TIMERS_PER_MOVE) {
      throw new Error(
        `The machine "${machine.id}" fired ${MAX_TIMERS_PER_MOVE} timers in one clock move. Check for a delayed transition that keeps re-entering its state.`
      );
    }
    state = fire(
      machine,
      { ...state, now: Math.max(state.now, dueAt(state, timer)) },
      timer
    );
  }
}

/** Everything a later step can depend on. */
const stateKey = (state: ModelState) => [
  snapshotKey(state.snapshot),
  state.snapshot.timers.map((timer) => [
    timer.id,
    timer.type,
    timer.event,
    dueAt(state, timer)
  ])
];

function addDistinct(states: ModelState[], state: ModelState) {
  const key = stateKey(state);
  if (!states.some((other) => defaultEquivalent(stateKey(other), key))) {
    states.push(state);
  }
}

/** Every state the model can be in after `events`, in any order. */
function sendInAnyOrder(
  machine: AnyStateMachine,
  state: ModelState,
  events: readonly EventObject[]
): ModelState[] {
  // `reached[set]` holds the states after exactly the events in the bit set.
  const reached: ModelState[][] = [[state]];
  const all = (1 << events.length) - 1;
  for (let set = 0; set < all; set++) {
    for (const from of reached[set]) {
      events.forEach((event, index) => {
        if (set & (1 << index)) return;
        addDistinct(
          (reached[set | (1 << index)] ??= []),
          send(machine, from, event).state
        );
      });
    }
  }
  return reached[all];
}

const toJSON = (value: unknown): unknown =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value));

const format = (value: unknown) => JSON.stringify(value);

const formatState = (state: ModelState) =>
  format(defaultFormatSnapshot(state.snapshot));

// ----------------------------------------------------------- tear runs the test

type TearEvent<TMachine extends AnyStateMachine> = EventFromLogic<TMachine> &
  EventObject;

/** One trial's model. */
interface Trial {
  /** tear's clock when the trial started. */
  readonly epochNs: bigint;
  /** Every state the machine can be in, given what the app has shown. */
  states: readonly ModelState[];
  /** The step being run: what was sent, and when, in ns since the start. */
  sent?: { readonly at: number; readonly events: EventObject[] };
}

/** @experimental */
export interface MachineTestOptions<
  TMachine extends AnyStateMachine,
  TObservation
> {
  /** The test's id: what `--test` selects and failures print. */
  readonly id: string;
  /**
   * The app, as a local tear host. Its `act` receives the machine's events,
   * and its `observe` returns what `projectModel` returns for the model.
   */
  readonly host: LocalHost<any, TearEvent<TMachine>, any, TObservation>;
  /**
   * The payloads tear may send, by event type. Events the machine has no
   * transition for are sent too, less often, and must leave the app as it is.
   * Use a function of the model's snapshot to leave some out.
   */
  readonly cases: NonNullable<
    TestPathsOptions<
      SnapshotFrom<TMachine>,
      TearEvent<TMachine>,
      InputFrom<TMachine>
    >['cases']
  >;
  /** Projects the model's snapshot onto what the host's `observe` returns. */
  readonly projectModel: (snapshot: SnapshotFrom<TMachine>) => TObservation;
  /**
   * Clock moves tear may make, in milliseconds. The machine's delayed
   * transitions run on the same clock. Needs a host with `clock: 'virtual'`.
   */
  readonly advance?: readonly number[];
  /** The machine's input. */
  readonly input?: InputFrom<TMachine>;
  /** Steps per run. */
  readonly maxSteps?: number;
  /**
   * Events sent in the same tick, at least 2. The app may handle them in any
   * order; the test fails when no order explains what it shows.
   */
  readonly concurrency?: number;
  /** The planted bug's name (`--plant-bug`). */
  readonly bug?: string;
  /**
   * The least share of passing runs, in percent, that must reach a state, by
   * state value (nested values as JSON).
   */
  readonly cover?: Readonly<Record<string, number>>;
}

type AppHosts<TMachine extends AnyStateMachine, TObservation> = {
  readonly app: LocalHost<any, TearEvent<TMachine>, any, TObservation>;
};

/**
 * Declares a tear test that a machine drives and judges. Export it as the
 * default export of a `*.tear.ts` file and run it with `tear test`.
 *
 * After every step, the app's observation must match a state the machine can
 * be in. The host is named `app`.
 *
 * @experimental
 */
export function machineTest<
  TMachine extends AnyStateMachine,
  TObservation = unknown
>(
  machine: TMachine,
  options: MachineTestOptions<TMachine, TObservation>
): Test<TestAction, undefined, AppHosts<TMachine, TObservation>> {
  type TEvent = TearEvent<TMachine>;
  const { advance = [], projectModel } = options;
  if (advance.length && options.host.clock !== 'virtual') {
    throw new Error(
      `machineTest "${options.id}": \`advance\` needs a host with \`clock: 'virtual'\`.`
    );
  }
  const project = (state: ModelState) =>
    toJSON(projectModel(state.snapshot as SnapshotFrom<TMachine>));

  // tear gives every trial its own world. The model is kept beside it instead
  // of in its `state`, which failures print at every step.
  const trials = new WeakMap<object, Trial>();

  /** Moves a trial's model through the step just run, up to `now`. */
  const step = (trial: Trial, now: number): ModelState[] => {
    const { at, events } = trial.sent ?? { at: now, events: [] };
    const states: ModelState[] = [];
    for (const before of trial.states) {
      const sentFrom = advanceTo(machine, before, at);
      for (const after of sendInAnyOrder(machine, sentFrom, events)) {
        addDistinct(states, advanceTo(machine, after, now));
      }
    }
    return states;
  };

  const getEvents = (state: ModelState): TEvent[] =>
    Object.entries(options.cases).flatMap(([type, configured]) => {
      const payloads = (
        typeof configured === 'function'
          ? configured(state.snapshot as SnapshotFrom<TMachine>)
          : configured
      ) as readonly object[];
      return payloads.map((payload) => ({ ...payload, type }) as TEvent);
    });

  /** Every event the cases offer in some state the app may be in, once. */
  const getPossibleEvents = (states: readonly ModelState[]): TEvent[] => {
    const events: TEvent[] = [];
    for (const state of states) {
      if (state.snapshot.status !== 'active') continue;
      const known = [...events];
      for (const event of getEvents(state)) {
        if (!known.some((other) => defaultEquivalent(other, event))) {
          events.push(event);
        }
      }
    }
    return events;
  };

  const getLabel = ({ snapshot: { value } }: ModelState) =>
    typeof value === 'string' ? value : format(value);
  type Hosts = AppHosts<TMachine, TObservation>;
  const observe = (snapshots: SnapshotsOf<Hosts>) =>
    (snapshots as { readonly app: TObservation }).app;

  return test<TestAction, undefined, Hosts>({
    id: options.id,
    maxSteps: options.maxSteps,
    concurrency: options.concurrency,
    bug: options.bug,
    cover: options.cover,
    hosts: { app: options.host },
    choices(w): Choice<TestAction>[] {
      const { states } = trials.get(w)!;
      // The model is done, so the run is.
      if (states.every(({ snapshot }) => snapshot.status !== 'active')) {
        return [];
      }
      return [
        ...getPossibleEvents(states).map((event) =>
          choice<TestAction>(
            { app: event },
            states.some((state) => send(machine, state, event).handled) ? 8 : 1
          )
        ),
        ...advance.map((ms) => choice(env.advance(ms), 4))
      ];
    },
    act(w, action) {
      if (!('app' in action)) {
        w.env.advance((action.env as { by: { ms: number } }).by.ms);
        return;
      }
      const event = action.app as TEvent;
      const trial = trials.get(w)!;
      // A round's events are all sent before the clock moves.
      trial.sent ??= { at: Number(w.nowNs - trial.epochNs), events: [] };
      trial.sent.events.push(event);
      w.hosts.app.send(event as ActionOf<Hosts['app']>);
    },
    check(w) {
      let trial = trials.get(w);
      if (!trial) {
        trial = {
          epochNs: w.nowNs,
          states: [getInitialState(machine, options.input, 0, 1_000_000)]
        };
        trials.set(w, trial);
      }
      const states = step(trial, Number(w.nowNs - trial.epochNs));
      const observed = observe(w.snapshots);
      // Only a state that shows what the app shows can be the real one.
      trial.states = states.filter((state) =>
        defaultEquivalent(project(state), observed)
      );
      trial.sent = undefined;
      assert(
        trial.states.length > 0,
        'follows-machine',
        `the app shows ${format(observed)}, the machine allows ${states
          .map((state) => format(project(state)))
          .join(' or ')}`
      );
      const [label, ...others] = new Set(trial.states.map(getLabel));
      if (!others.length) w.collect(label);
    }
  });
}

/**
 * What one log entry means to the machine: an event it received, a delayed
 * transition that fired (`{ after }`, with the delay as the machine writes it),
 * or nothing (`undefined`).
 *
 * @experimental
 */
export type LogStep<TEvent extends EventObject> =
  TEvent | { readonly after: number | string } | undefined;

/** @experimental */
export interface CheckLogOptions<
  TMachine extends AnyStateMachine,
  TEntry,
  TObservation
> {
  /**
   * Turns a log entry into the machine's step. Not needed when the entries
   * are the machine's events.
   */
  readonly toStep?: (
    entry: TEntry,
    index: number
  ) => LogStep<TearEvent<TMachine>>;
  /**
   * When the entry was logged, in milliseconds. With it, each delayed
   * transition must be logged exactly when the machine says it is due.
   */
  readonly time?: (entry: TEntry) => number;
  /**
   * The time now. With `time`, a delayed transition that is already overdue
   * and was never logged fails the check.
   */
  readonly now?: number;
  /**
   * When the app started, in milliseconds. Defaults to the first entry's time,
   * or to `now` when the log is empty. Pass it to check delays of the initial
   * state.
   */
  readonly startedAt?: number;
  /** What the app shows now. Compared with `projectModel` after the last entry. */
  readonly observed?: TObservation;
  /** Projects the model's snapshot onto `observed`. */
  readonly projectModel?: (snapshot: SnapshotFrom<TMachine>) => TObservation;
  /** The machine's input. */
  readonly input?: InputFrom<TMachine>;
  /** Names the failure, so that tear tells two apps apart. Defaults to the machine's id. */
  readonly name?: string;
}

/**
 * Checks what an app logged against a machine. Call it from `check` in a tear
 * test. It fails when the machine doesn't allow an entry in the state the
 * entries before it lead to, or when `observed` differs from the model's last
 * state.
 *
 * Log what the app did, in order: a request it ignored is not an entry.
 *
 * @experimental
 */
export function checkLog<
  TMachine extends AnyStateMachine,
  TEntry = TearEvent<TMachine>,
  TObservation = unknown
>(
  machine: TMachine,
  log: readonly TEntry[],
  options: CheckLogOptions<TMachine, TEntry, TObservation> = {}
): void {
  const { time, now, projectModel } = options;
  const name = options.name ?? machine.id;
  if ('observed' in options !== !!projectModel) {
    throw new Error('checkLog(): pass `observed` and `projectModel` together.');
  }
  if (now !== undefined && !time) {
    throw new Error('checkLog(): `now` needs `time`.');
  }
  const fail = (index: number, problem: string): never => {
    const lines = log
      .slice(0, index + 1)
      .map((entry, at) => `  ${at + 1}. ${format(entry)}`);
    assert(
      false,
      `follows-machine:${name}`,
      `${name}: ${problem}${lines.length ? `\n${lines.join('\n')}` : ''}`
    );
    throw new Error('unreachable');
  };
  /** Moves to `at`. Only a timer that changes nothing may be missing. */
  const moveTo = (from: ModelState, at: number, index: number): ModelState => {
    let state = from;
    let timer = getNextTimer(state);
    while (timer && dueAt(state, timer) < at) {
      if (takesTransition(machine, state, timer)) {
        fail(
          index,
          `"${formatEventForTrace(timer.event)}" was due at ${dueAt(state, timer)} and is not in the log by ${at}, in ${formatState(state)}`
        );
      }
      state = fire(machine, state, timer);
      timer = getNextTimer(state);
    }
    return { ...state, now: at };
  };

  const start =
    options.startedAt ?? (time && log.length ? time(log[0]) : (now ?? 0));
  let state = getInitialState(machine, options.input, start);
  log.forEach((entry, index) => {
    if (time) state = moveTo(state, time(entry), index);
    const step = options.toStep
      ? options.toStep(entry, index)
      : (entry as unknown as TearEvent<TMachine>);
    if (!step) return;
    if ('after' in step && !('type' in step)) {
      const pending = state.snapshot.timers.filter(
        ({ event }) =>
          event.type === 'xstate.after' &&
          (event as unknown as { delay: unknown }).delay === step.after
      );
      if (!pending.length) {
        fail(
          index,
          `entry ${index + 1}: no transition after ${step.after} is pending in ${formatState(state)}`
        );
      }
      if (time && !pending.some((timer) => dueAt(state, timer) === state.now)) {
        fail(
          index,
          `entry ${index + 1}: the transition after ${step.after} fired at ${state.now}, and is due at ${dueAt(state, pending[0])}`
        );
      }
      // With times, every timer due now fires, in the order they were
      // scheduled, until the machine takes a transition for one of them.
      const candidates = time
        ? state.snapshot.timers.filter(
            (timer) => dueAt(state, timer) === state.now
          )
        : pending;
      const fired = candidates.find((timer) =>
        takesTransition(machine, state, timer)
      );
      if (!fired) {
        return fail(
          index,
          `entry ${index + 1}: the machine takes no transition after ${step.after} in ${formatState(state)}`
        );
      }
      if (!pending.includes(fired)) {
        fail(
          index,
          `entry ${index + 1}: the transition after ${step.after} fired at ${state.now}, but "${formatEventForTrace(fired.event)}" is due first in ${formatState(state)}`
        );
      }
      // The ones declined before it have fired too.
      for (const timer of time
        ? candidates.slice(0, candidates.indexOf(fired) + 1)
        : [fired]) {
        state = fire(machine, state, timer);
      }
      return;
    }
    const result = send(machine, state, step as EventObject);
    if (!result.handled) {
      fail(
        index,
        `entry ${index + 1}: ${formatEventForTrace(step as EventObject)} is not allowed in ${formatState(state)}`
      );
    }
    state = result.state;
  });
  if (now !== undefined) state = moveTo(state, now, log.length - 1);
  if (projectModel) {
    const expected = toJSON(
      projectModel(state.snapshot as SnapshotFrom<TMachine>)
    );
    const observed = toJSON(options.observed);
    if (!defaultEquivalent(expected, observed)) {
      fail(
        log.length - 1,
        `the app shows ${format(observed)}, the machine expects ${format(expected)} after this log`
      );
    }
  }
}

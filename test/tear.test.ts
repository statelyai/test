/**
 * The parts of `@statelyai/test/tear` that don't need tear's runtime.
 * `examples/tear` runs all of it on the real one.
 */
import { host } from '@anomaly/tear/mbt';
import { describe, expect, it } from 'vitest';
import { createMachine, types } from 'xstate';
import { checkLog, machineTest, withTearSut } from '../src/tear.ts';

const saver = createMachine({
  id: 'saver',
  schemas: {
    context: types<{ edits: number }>(),
    events: { EDIT: types<{}>(), DONE: types<{}>() }
  },
  context: { edits: 0 },
  initial: 'clean',
  states: {
    clean: {
      on: {
        EDIT: ({ context }) => ({
          target: 'dirty',
          context: { edits: context.edits + 1 }
        })
      }
    },
    dirty: {
      on: {
        EDIT: ({ context }) => ({
          target: 'dirty',
          reenter: true,
          context: { edits: context.edits + 1 }
        })
      },
      after: { 300: { target: 'saving' } }
    },
    saving: { on: { DONE: { target: 'clean' } } }
  }
});

type Entry = { at: number; type: 'EDIT' | 'DONE' | 'SAVE' };
const toStep = (entry: Entry) =>
  entry.type === 'SAVE' ? { after: 300 } : { type: entry.type };
const time = (entry: Entry) => entry.at;

describe('checkLog()', () => {
  const log: Entry[] = [
    { at: 0, type: 'EDIT' },
    { at: 200, type: 'EDIT' },
    { at: 500, type: 'SAVE' },
    { at: 510, type: 'DONE' }
  ];

  it('accepts a log the machine allows', () => {
    checkLog(saver, log, {
      toStep,
      time,
      now: 5000,
      observed: 'clean',
      projectModel: (snapshot) => snapshot.value
    });
    checkLog(saver, []);
    checkLog(saver, [{ type: 'EDIT' }]);
  });

  it('rejects an event with no transition, naming the entry and the state', () => {
    expect(() =>
      checkLog(saver, [log[0], log[3]], { toStep, name: 'tabA' })
    ).toThrow(/tabA: entry 2: DONE is not allowed in .*"dirty"/);
  });

  it('rejects a delayed transition that is not pending', () => {
    expect(() => checkLog(saver, [log[2]], { toStep })).toThrow(
      /entry 1: no transition after 300 is pending in .*"clean"/
    );
  });

  it('rejects a delayed transition that fires early', () => {
    // 300 ms after the first edit, not the last one.
    const early: Entry[] = [log[0], log[1], { at: 300, type: 'SAVE' }];
    checkLog(saver, early, { toStep });
    expect(() => checkLog(saver, early, { toStep, time })).toThrow(
      /fired at 300, and is due at 500/
    );
  });

  it('rejects a delayed transition that never fires', () => {
    const stuck = log.slice(0, 2);
    checkLog(saver, stuck, { toStep, time, now: 500 });
    expect(() => checkLog(saver, stuck, { toStep, time, now: 501 })).toThrow(
      /was due at 500 and is not in the log by 501/
    );
    expect(() =>
      checkLog(saver, [...stuck, { at: 600, type: 'EDIT' }], { toStep, time })
    ).toThrow(/was due at 500/);
  });

  it('compares what the app shows with the last state', () => {
    expect(() =>
      checkLog(saver, log.slice(0, 1), {
        toStep,
        observed: 'clean',
        projectModel: (snapshot) => snapshot.value
      })
    ).toThrow(/the app shows "clean", the machine expects "dirty"/);
  });

  it('starts delays of the initial state at `startedAt`', () => {
    const timeout = createMachine({
      id: 'timeout',
      initial: 'waiting',
      states: { waiting: { after: { 100: { target: 'late' } } }, late: {} }
    });
    const options = {
      toStep: () => ({ after: 100 }),
      time: (entry: { at: number }) => entry.at,
      startedAt: 1000
    };
    checkLog(timeout, [{ at: 1100 }], options);
    expect(() => checkLog(timeout, [{ at: 1000 }], options)).toThrow(
      /is due at 1100/
    );
  });

  describe('with a delayed transition the machine can decline', () => {
    const conditional = createMachine({
      id: 'conditional',
      schemas: {
        context: types<{ ready: boolean }>(),
        input: types<{ ready: boolean }>(),
        events: { NOTE: types<{}>() }
      },
      context: ({ input }) => input,
      initial: 'waiting',
      states: {
        waiting: {
          on: { NOTE: {} },
          after: {
            300: ({ context }) =>
              context.ready ? { target: 'done' } : undefined
          }
        },
        done: {}
      }
    });
    const options = (ready: boolean) => ({
      input: { ready },
      toStep: (entry: { at: number; note?: true }) =>
        entry.note ? { type: 'NOTE' as const } : { after: 300 },
      time: (entry: { at: number }) => entry.at,
      startedAt: 0
    });

    it('rejects a log that says it happened', () => {
      checkLog(conditional, [{ at: 300 }], options(true));
      expect(() =>
        checkLog(conditional, [{ at: 300 }], options(false))
      ).toThrow(/entry 1: the machine takes no transition after 300 in/);
    });

    it('does not call it overdue when it is not in the log', () => {
      const log = [{ at: 400, note: true as const }];
      checkLog(conditional, log, { ...options(false), now: 500 });
      expect(() => checkLog(conditional, log, options(true))).toThrow(
        /was due at 300/
      );
    });
  });

  it('finds the timer that fired among several due at once', () => {
    const wait = (ready: boolean) => ({
      initial: 'waiting',
      states: {
        waiting: {
          after: { 300: () => (ready ? { target: 'done' } : undefined) }
        },
        done: {}
      }
    });
    const parallel = createMachine({
      id: 'parallel',
      type: 'parallel',
      states: { a: wait(false), b: wait(true), c: wait(true) }
    });
    const options = {
      toStep: () => ({ after: 300 }),
      time: (entry: { at: number }) => entry.at,
      startedAt: 0
    };
    const fired = { at: 300 };
    checkLog(parallel, [fired, fired], { ...options, now: 400 });
    expect(() => checkLog(parallel, [fired, fired, fired], options)).toThrow(
      /entry 3/
    );
    expect(() => checkLog(parallel, [fired], { ...options, now: 400 })).toThrow(
      /was due at 300/
    );
  });

  describe('with timers of different delays due at once', () => {
    // `first` and `second` are both due at 300, and were scheduled in that order.
    const race = createMachine({
      id: 'race',
      schemas: {
        context: types<{ ready: boolean }>(),
        input: types<{ ready: boolean }>()
      },
      context: ({ input }) => input,
      initial: 'waiting',
      states: {
        waiting: {
          type: 'parallel',
          states: {
            a: {
              after: {
                first: ({ context }) =>
                  context.ready ? { target: '#race.aWon' } : undefined
              }
            },
            b: { after: { second: { target: '#race.bWon' } } }
          }
        },
        aWon: {},
        bWon: {}
      },
      delays: { first: 300, second: 300 }
    });
    const options = (ready: boolean) => ({
      input: { ready },
      toStep: (entry: { at: number; after: string }) => ({
        after: entry.after
      }),
      time: (entry: { at: number }) => entry.at,
      startedAt: 0,
      now: 400,
      projectModel: (snapshot: { value: unknown }) => snapshot.value
    });
    const first = { at: 300, after: 'first' };
    const second = { at: 300, after: 'second' };

    it('rejects one that an earlier-scheduled one would have cancelled', () => {
      checkLog(race, [first], { ...options(true), observed: 'aWon' });
      expect(() =>
        checkLog(race, [second], { ...options(true), observed: 'bWon' })
      ).toThrow(/entry 1: .*first.* is due first/);
    });

    it('accepts one when the machine declines the earlier-scheduled one', () => {
      checkLog(race, [second], { ...options(false), observed: 'bWon' });
    });
  });

  it('refuses options that check nothing on their own', () => {
    expect(() => checkLog(saver, log, { toStep, observed: 'clean' })).toThrow(
      /pass `observed` and `projectModel` together/
    );
    expect(() => checkLog(saver, log, { toStep, now: 1 })).toThrow(
      /`now` needs `time`/
    );
  });
});

describe('machineTest()', () => {
  const app = host<object, any, any, any>({
    clock: 'virtual',
    open: () => ({}),
    act: () => null
  });

  /** Steps a tear test by hand: `run(actions, ms, shows)` is one step. */
  function drive(tearTest: any, shows: unknown) {
    let now = 0;
    const sent: unknown[] = [];
    const labels: string[] = [];
    const world = {
      snapshots: { app: shows },
      get nowNs() {
        return BigInt(Math.round(now * 1_000_000));
      },
      hosts: { app: { send: (event: unknown) => sent.push(event) } },
      env: { advance: (ms: number) => (now += ms) },
      collect: (label: string) => labels.push(label)
    };
    tearTest.check(world);
    return {
      sent,
      labels,
      choices: () =>
        tearTest
          .choices(world)
          .map((option: any) => [
            option.action ?? option.value ?? option,
            option.weight
          ]),
      run(actions: any[], next: unknown) {
        // tear records a round's commands and moves the clock after its sends.
        for (const action of actions) tearTest.act(world, action);
        world.snapshots = { app: next };
        tearTest.check(world);
      }
    };
  }

  const advance = (ms: number) => ({ env: { kind: 'advance', by: { ms } } });

  it('runs delayed transitions on the app’s clock', () => {
    const trial = drive(
      machineTest(saver, {
        id: 'saver',
        host: app,
        cases: { EDIT: [{}] },
        advance: [100],
        projectModel: (snapshot) => snapshot.value
      }),
      'clean'
    );
    trial.run([{ app: { type: 'EDIT' } }], 'dirty');
    trial.run([advance(299)], 'dirty');
    expect(() => trial.run([advance(1)], 'dirty')).toThrow(
      /the app shows "dirty", the machine allows "saving"/
    );
    expect(trial.sent).toEqual([{ type: 'EDIT' }]);
    expect(trial.labels).toEqual(['clean', 'dirty', 'dirty']);
  });

  it('expects the app to ignore an event with no transition', () => {
    const trial = drive(
      machineTest(saver, {
        id: 'saver',
        host: app,
        cases: { DONE: [{}] },
        projectModel: (snapshot) => snapshot.value
      }),
      'clean'
    );
    trial.run([{ app: { type: 'DONE' } }], 'clean');
    expect(() => trial.run([{ app: { type: 'DONE' } }], 'saving')).toThrow(
      /the machine allows "clean"/
    );
  });

  it('accepts any order of a round, and holds the app to the order it showed', () => {
    const register = createMachine({
      id: 'register',
      schemas: {
        context: types<{ value: string }>(),
        events: { SET: types<{ to: string }>(), ADD: types<{}>() }
      },
      context: { value: '' },
      on: {
        SET: ({ event }) => ({ context: { value: event.to } }),
        ADD: ({ context }) => ({ context: { value: `${context.value}+` } })
      }
    });
    const start = () =>
      drive(
        machineTest(register, {
          id: 'register',
          host: app,
          cases: { SET: [{ to: 'a' }, { to: 'b' }], ADD: [{}] },
          concurrency: 2,
          projectModel: (snapshot) => snapshot.context.value
        }),
        ''
      );
    const round = [
      { app: { type: 'SET', to: 'a' } },
      { app: { type: 'SET', to: 'b' } }
    ];
    const first = start();
    first.run(round, 'a');
    first.run([{ app: { type: 'ADD' } }], 'a+');
    const second = start();
    second.run(round, 'b');
    expect(() => second.run([{ app: { type: 'ADD' } }], 'a+')).toThrow(
      /the machine allows "b\+"/
    );
    expect(() => start().run(round, 'ab')).toThrow(/"a" or "b"|"b" or "a"/);
  });

  describe('after a round that leaves several possible states', () => {
    // Both orders show `ready`; `last` stays hidden.
    const hidden = createMachine({
      id: 'hidden',
      schemas: {
        context: types<{ last: string }>(),
        events: { A: types<{}>(), B: types<{}>(), USE: types<{ of: string }>() }
      },
      context: { last: '' },
      initial: 'idle',
      states: {
        idle: {
          on: {
            A: { target: 'ready', context: { last: 'A' } },
            B: { target: 'ready', context: { last: 'B' } }
          }
        },
        ready: {
          on: {
            A: { context: { last: 'A' } },
            B: { context: { last: 'B' } },
            USE: {}
          }
        }
      }
    });
    const afterRound = () => {
      const trial = drive(
        machineTest(hidden, {
          id: 'hidden',
          host: app,
          cases: {
            A: [{}],
            USE: ({ context }) => (context.last ? [{ of: context.last }] : [])
          },
          concurrency: 2,
          projectModel: (snapshot) => snapshot.value
        }),
        'idle'
      );
      trial.run([{ app: { type: 'A' } }, { app: { type: 'B' } }], 'ready');
      return trial;
    };

    it('offers the events of each of them, once', () => {
      const events = afterRound()
        .choices()
        .map(([action]: any) => action.app);
      expect(events).toHaveLength(3);
      expect(events).toEqual(
        expect.arrayContaining([
          { type: 'A' },
          { type: 'USE', of: 'A' },
          { type: 'USE', of: 'B' }
        ])
      );
    });

    it('counts the state value they share as covered', () => {
      expect(afterRound().labels).toEqual(['idle', 'ready']);
    });
  });

  it('keeps timers with different ids apart after a round', () => {
    const timers = createMachine({
      id: 'timers',
      schemas: {
        context: types<{ ticks: number }>(),
        events: {
          A: types<{}>(),
          B: types<{}>(),
          CANCEL_A: types<{}>(),
          TICK: types<{}>()
        }
      },
      context: { ticks: 0 },
      on: {
        A: (_, enq) => {
          enq.cancel('b');
          enq.raise({ type: 'TICK' }, { id: 'a', delay: 100 });
        },
        B: (_, enq) => {
          enq.cancel('a');
          enq.raise({ type: 'TICK' }, { id: 'b', delay: 100 });
        },
        CANCEL_A: (_, enq) => {
          enq.cancel('a');
        },
        TICK: ({ context }) => ({ context: { ticks: context.ticks + 1 } })
      }
    });
    // The app may have handled the round in either order.
    for (const ticks of [0, 1]) {
      const trial = drive(
        machineTest(timers, {
          id: 'timers',
          host: app,
          cases: {},
          advance: [100],
          concurrency: 2,
          projectModel: (snapshot) => snapshot.context.ticks
        }),
        0
      );
      trial.run([{ app: { type: 'A' } }, { app: { type: 'B' } }], 0);
      trial.run([{ app: { type: 'CANCEL_A' } }], 0);
      trial.run([advance(100)], ticks);
    }
  });

  it('keeps fractions of a millisecond', () => {
    const trial = drive(
      machineTest(saver, {
        id: 'saver',
        host: app,
        cases: { EDIT: [{}] },
        advance: [0.75],
        projectModel: (snapshot) => snapshot.value
      }),
      'clean'
    );
    trial.run([advance(0.75)], 'clean');
    trial.run([{ app: { type: 'EDIT' } }], 'dirty');
    trial.run([advance(299.5)], 'dirty');
    trial.run([advance(0.5)], 'saving');
  });

  it('offers nothing once the machine is done', () => {
    const once = createMachine({
      id: 'once',
      schemas: { events: { GO: types<{}>() } },
      initial: 'on',
      states: { on: { on: { GO: { target: 'off' } } }, off: { type: 'final' } }
    });
    const trial = drive(
      machineTest(once, {
        id: 'once',
        host: app,
        cases: { GO: [{}] },
        projectModel: (snapshot) => snapshot.value
      }),
      'on'
    );
    expect(trial.choices()).toHaveLength(1);
    trial.run([{ app: { type: 'GO' } }], 'off');
    expect(trial.choices()).toEqual([]);
  });

  it('refuses clock moves without a virtual clock', () => {
    expect(() =>
      machineTest(saver, {
        id: 'saver',
        host: host<object, any, any, any>({
          open: () => ({}),
          act: () => null
        }),
        cases: {},
        advance: [1],
        projectModel: (snapshot) => snapshot.value
      })
    ).toThrow(/clock: 'virtual'/);
  });
});

describe('withTearSut()', () => {
  it('says how to run the test under tear', async () => {
    const sut = withTearSut({ create: () => ({ send: () => {} }) });
    await expect(sut.create({ seed: 1 } as any)).rejects.toThrow(
      /needs a test running under tear/
    );
  });
});

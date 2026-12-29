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
        return BigInt(now) * 1_000_000n;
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

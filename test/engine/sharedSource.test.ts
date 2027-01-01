import { createAsyncLogic, createMachine, types } from 'xstate';
import type { EventFromLogic, SnapshotFrom } from 'xstate';
import { getPathsFromEvents } from 'xstate/graph';
import type { StatePath, TraversalEvent } from 'xstate/graph';
import {
  ModelTestFailureError,
  propertyTest,
  replayTest
} from '../../src/engine/propertyTest.ts';
import type { TestFixture } from '../../src/engine/propertyTest.ts';
import { testPaths } from '../../src/engine/index.ts';
import { constant, randomAdapter } from './propertyTestAdapter.ts';

/** Two running actors share `load`; their results are kept apart by id. */
const parallel = createMachine({
  schemas: { events: { GO: types<{}>() } },
  actors: {
    load: createAsyncLogic({
      run: async (): Promise<string> => {
        throw new Error('the real service ran');
      }
    })
  },
  initial: 'idle',
  states: {
    idle: { on: { GO: { target: 'busy' } } },
    busy: {
      type: 'parallel',
      states: {
        a: {
          initial: 'on',
          states: {
            on: {
              invoke: {
                id: 'a',
                src: 'load',
                onDone: { target: 'ok' },
                onError: { target: 'bad' }
              }
            },
            ok: {},
            bad: {}
          }
        },
        b: {
          initial: 'on',
          states: {
            on: {
              invoke: {
                id: 'b',
                src: 'load',
                onDone: { target: 'ok' },
                onError: { target: 'bad' }
              }
            },
            ok: {},
            bad: {}
          }
        }
      }
    }
  }
});

const go = { type: 'GO' } as const;
const doneB = { type: 'xstate.done.actor', actorId: 'b', output: 'B' } as const;
const errorA = {
  type: 'xstate.error.actor',
  actorId: 'a',
  error: 'no'
} as const;

describe('actors that share an invoke source', () => {
  it('resolves the named actor on generated paths', async () => {
    const { results } = await testPaths(parallel, { mode: 'executed' });
    expect(results.map(({ path }) => path.state.value)).toContainEqual({
      busy: { a: 'bad', b: 'ok' }
    });
  });

  it('resolves the named actor on supplied paths', async () => {
    const { results } = await testPaths(parallel, {
      mode: 'executed',
      fromEvents: [go, doneB, errorA]
    });
    expect(results[0].path.state.value).toEqual({
      busy: { a: 'bad', b: 'ok' }
    });
  });

  it('resolves the live actor after an earlier one was stopped', async () => {
    const retry = createMachine({
      schemas: { events: { GO: types<{}>(), CANCEL: types<{}>() } },
      actors: {
        load: createAsyncLogic({ run: async (): Promise<string> => 'real' })
      },
      initial: 'idle',
      states: {
        idle: { on: { GO: { target: 'busy' } } },
        busy: {
          on: { CANCEL: { target: 'idle' } },
          invoke: { id: 'load', src: 'load', onDone: { target: 'done' } }
        },
        done: {}
      }
    });
    const { results } = await testPaths(retry, {
      mode: 'executed',
      fromEvents: [
        go,
        { type: 'CANCEL' },
        go,
        { type: 'xstate.done.actor', actorId: 'load' }
      ]
    });
    expect(results[0].path.state.value).toBe('done');
  });

  it('replays the recorded result of each actor', async () => {
    const invariant = ({ snapshot }: { snapshot: { value: unknown } }) => {
      if (JSON.stringify(snapshot.value).includes('"a":"bad","b":"ok"')) {
        throw new Error('split result');
      }
    };
    const failure = (await testPaths(parallel, {
      mode: 'executed',
      fromEvents: [go, doneB, errorA],
      invariant
    }).catch((error) => error)) as ModelTestFailureError;
    expect(failure).toBeInstanceOf(ModelTestFailureError);
    const fixture = JSON.parse(JSON.stringify(failure.fixture)) as TestFixture;
    expect(
      fixture.outcomes?.map(({ actorId, occurrence }) => [actorId, occurrence])
    ).toEqual([
      ['b', 0],
      ['a', 1]
    ]);

    await expect(
      replayTest(parallel, fixture, { invariant })
    ).resolves.toMatchObject({
      message: expect.stringContaining('split result')
    });

    // Without `outcome` commands, as when real actors ran, the recorded
    // outcomes are seeded instead.
    const seeded: TestFixture = {
      ...fixture,
      failedAt: undefined,
      timeline: fixture.timeline.filter(({ kind }) => kind === 'event')
    };
    await expect(replayTest(parallel, seeded, { invariant })).rejects.toThrow(
      'split result'
    );

    // Fixtures saved by earlier versions name only the source.
    const old: TestFixture = {
      ...seeded,
      outcomes: seeded.outcomes!.map(({ actorId: _, ...record }) => record)
    };
    const trace = await replayTest(parallel, old, { expect: 'pass' });
    expect((trace.finalSnapshot as { value: unknown }).value).toEqual({
      busy: { a: 'ok', b: 'bad' }
    });
  });
});

describe('frontiers with invoke results and delays', () => {
  const order = createMachine({
    id: 'order',
    schemas: {
      context: types<{ receipt: unknown }>(),
      events: { PAY: types<{}>(), PING: types<{}>() }
    },
    context: { receipt: null },
    actors: {
      pay: createAsyncLogic({ run: async (): Promise<string> => 'real' })
    },
    initial: 'cart',
    states: {
      cart: { on: { PAY: { target: 'paying' } } },
      paying: {
        invoke: {
          id: 'payment',
          src: 'pay',
          onDone: ({ event }) => ({
            target: 'paid',
            context: { receipt: event.output }
          }),
          onError: { target: 'failed' }
        }
      },
      paid: { after: { 1000: { target: 'archived' } } },
      failed: {},
      archived: {}
    }
  });
  const pay = { type: 'PAY' } as const;
  const done = {
    type: 'xstate.done.actor',
    actorId: 'payment',
    output: 'r1'
  } as const;
  const failed = {
    type: 'xstate.error.actor',
    actorId: 'payment',
    error: 'declined'
  } as const;
  const after = {
    type: 'xstate.after',
    delay: 1000,
    stateId: 'order.paid'
  } as const;
  type Snapshot = SnapshotFrom<typeof order>;
  type Event = TraversalEvent<Snapshot, EventFromLogic<typeof order>>;
  const pathsFrom = (events: readonly Event[]): StatePath<Snapshot, Event>[] =>
    getPathsFromEvents(order, events as never);
  const outcomes = { pay: constant({ ok: true as const, output: 'other' }) };
  const events = { PING: constant({}) };

  it.each(['pure', 'executed'] as const)(
    'starts from them in %s mode',
    async (mode) => {
      const paths = [
        [pay, done],
        [pay, failed],
        [pay, done, after]
      ].flatMap((sequence) => pathsFrom(sequence));
      expect(paths.map(({ state }) => state.value)).toEqual([
        'paid',
        'failed',
        'archived'
      ]);
      const seen: unknown[] = [];
      await propertyTest(order, {
        adapter: randomAdapter({ seed: 1, numRuns: 1, maxCommands: 1 }),
        mode,
        events,
        ...(mode === 'executed' ? { outcomes } : {}),
        frontiers: paths,
        collect: (trace) => {
          const { value, context } = trace.finalSnapshot as {
            value: unknown;
            context: { receipt: unknown };
          };
          seen.push([value, context.receipt]);
        }
      });
      expect(seen).toEqual([
        ['paid', 'r1'],
        ['failed', null],
        ['archived', 'r1']
      ]);
    }
  );

  it('counts each listed step in both modes', async () => {
    for (const mode of ['pure', 'executed'] as const) {
      const { coverage } = await propertyTest(order, {
        adapter: randomAdapter({ seed: 1, numRuns: 1, maxCommands: 1 }),
        mode,
        events,
        ...(mode === 'executed' ? { outcomes } : {}),
        frontiers: pathsFrom([pay, done, after])
      });
      expect(coverage.prefixSteps).toBe(3);
    }
  });

  it('replays a failure found after such a frontier', async () => {
    const invariant = ({ snapshot }: { snapshot: { value: unknown } }) => {
      if (snapshot.value === 'archived') throw new Error('archived');
    };
    const failure = (await propertyTest(order, {
      adapter: randomAdapter({ seed: 1, numRuns: 1, maxCommands: 1 }),
      mode: 'executed',
      events,
      outcomes,
      invariant,
      frontiers: pathsFrom([pay, done, after])
    }).catch((error) => error)) as ModelTestFailureError;
    await expect(
      replayTest(order, failure.fixture as TestFixture, { invariant })
    ).resolves.toMatchObject({
      message: expect.stringContaining('archived')
    });
  });

  it('fails when the real actor leads away from the frontier', async () => {
    const run = (event: typeof done | typeof failed) =>
      propertyTest(order, {
        adapter: randomAdapter({ seed: 1, numRuns: 1, maxCommands: 1 }),
        mode: 'executed',
        events,
        frontiers: pathsFrom([pay, event])
      });
    await run(done);
    await expect(run(failed)).rejects.toThrow(
      'Frontier not reached: expected "failed", got "paid"'
    );
  });

  const campaign = {
    adapter: randomAdapter({ seed: 1, numRuns: 1, maxCommands: 1 }),
    mode: 'executed' as const
  };
  const load = createAsyncLogic({ run: async (): Promise<string> => 'real' });
  const ok = { load: constant({ ok: true as const, output: 'x' }) };

  it('rejects delays listed in an order the clock cannot follow', async () => {
    const region = (delay: number) => ({
      initial: 'wait',
      states: { wait: { after: { [delay]: { target: 'done' } } }, done: {} }
    });
    const timers = createMachine({
      id: 'timers',
      type: 'parallel',
      states: { a: region(100), b: region(200) }
    } as never);
    const a = { type: 'xstate.after', delay: 100, stateId: 'timers.a.wait' };
    const b = { type: 'xstate.after', delay: 200, stateId: 'timers.b.wait' };
    const run = (events: object[]) =>
      propertyTest(timers, {
        ...campaign,
        events: {},
        commands: { checkpoint: constant({}) },
        frontiers: getPathsFromEvents(timers, events as never)
      } as never);
    await run([a, b]);
    await expect(run([b, a])).rejects.toThrow(
      'the 100 delay of timers.a.wait is due earlier'
    );
  });

  it('passes an earlier delay that takes no transition', async () => {
    const wait = createMachine({
      id: 'wait',
      initial: 'on',
      states: {
        on: { after: { 100: () => undefined, 200: { target: 'done' } } },
        other: {},
        done: {}
      }
    } as never);
    await propertyTest(wait, {
      ...campaign,
      events: {},
      commands: { checkpoint: constant({}) },
      // The frontier's delay is one step, however many timers fire during it.
      temporal: [
        {
          type: 'respond',
          id: 'done',
          trigger: ({ snapshot }: any) => snapshot.value === 'on',
          response: ({ snapshot }: any) => snapshot.value === 'done',
          within: 1
        }
      ],
      frontiers: getPathsFromEvents(wait, [
        { type: 'xstate.after', delay: 200, stateId: 'wait.on' }
      ] as never)
    } as never);
  });

  it('delivers a result when a nested actor has the same id', async () => {
    const nested = createMachine({
      actors: { monitor: load },
      invoke: { id: 'worker', src: 'monitor' }
    } as never);
    const parent = createMachine({
      schemas: { events: { PING: types<{}>() } },
      actors: { load, nested },
      initial: 'busy',
      states: {
        busy: {
          invoke: [
            { id: 'worker', src: 'load', onDone: { target: 'done' } },
            { id: 'child', src: 'nested' }
          ]
        },
        done: {}
      }
    } as never);
    await propertyTest(parent, {
      ...campaign,
      events,
      outcomes: ok,
      frontiers: getPathsFromEvents(parent, [
        { type: 'xstate.done.actor', actorId: 'worker' }
      ] as never)
    } as never);
  });

  it('ignores a result from an earlier session', async () => {
    const loader = createMachine({
      schemas: { events: { PING: types<{}>() } },
      actors: { load },
      initial: 'loading',
      states: {
        loading: {
          invoke: { id: 'r', src: 'load', onDone: { target: 'done' } }
        },
        done: {}
      }
    });
    const stale = { type: 'xstate.done.actor', actorId: 'r', sessionId: 'old' };
    const current = { type: 'xstate.done.actor', actorId: 'r' };
    await propertyTest(loader, {
      ...campaign,
      events,
      outcomes: ok,
      frontiers: [[stale], [stale, current]].flatMap((sequence) =>
        getPathsFromEvents(loader, sequence as never)
      )
    });
  });
});

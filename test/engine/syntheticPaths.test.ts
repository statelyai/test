import { createAsyncLogic, createMachine, types } from 'xstate';
import type { EventFromLogic, SnapshotFrom } from 'xstate';
import { getPathsFromEvents, getShortestPaths } from 'xstate/graph';
import type { StatePath, TraversalEvent } from 'xstate/graph';
import { testPaths as publicTestPaths } from '@statelyai/test/paths';
import { testPaths } from '../../src/engine/index.ts';

const machine = createMachine({
  id: 'order',
  schemas: {
    context: types<{ receipt: unknown }>(),
    events: { CHECKOUT: types<{ total: number }>() }
  },
  actors: {
    pay: createAsyncLogic({
      run: async (): Promise<string> => {
        throw new Error('the real `pay` actor ran');
      }
    })
  },
  context: { receipt: null },
  initial: 'shopping',
  states: {
    shopping: { on: { CHECKOUT: { target: 'paying' } } },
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

type Snapshot = SnapshotFrom<typeof machine>;
type Event = TraversalEvent<Snapshot, EventFromLogic<typeof machine>>;

const events: Event[] = [
  { type: 'CHECKOUT', total: 1 },
  { type: 'xstate.done.actor', actorId: 'payment', output: 'r1' },
  { type: 'xstate.error.actor', actorId: 'payment', error: 'declined' },
  { type: 'xstate.after', delay: 1000, stateId: 'order.paid' }
];
const paths: StatePath<Snapshot, Event>[] = getShortestPaths(machine, {
  events
});

void async function publicTypes() {
  const { results } = await publicTestPaths(machine, { paths });
  for (const { event } of results[0].path.steps) {
    if (event.type === 'xstate.done.actor') {
      event.actorId satisfies string;
    }
    // @ts-expect-error The event can be an invoke result or a delay.
    void event.total;
  }
  void publicTestPaths(machine, {
    fromEvents: events,
    strictReplay: {
      allowUnhandled: ({ event }) => event.type === 'xstate.done.actor'
    }
  });
  void publicTestPaths(machine, {
    // @ts-expect-error An unknown event is still rejected.
    fromEvents: [{ type: 'UNKNOWN' }]
  });
}

describe('paths that contain synthetic events', () => {
  it.each(['pure', 'executed'] as const)('runs them in %s mode', async (mode) => {
    expect(paths.map((path) => path.state.value)).toEqual([
      'shopping',
      'paying',
      'paid',
      'failed',
      'archived'
    ]);
    const { results } = await testPaths(machine, { mode, paths });
    expect(results.map(({ passed }) => passed)).toEqual(paths.map(() => true));
    expect(results[2].path.state.context.receipt).toBe('r1');
  });
  it.each(['pure', 'executed'] as const)('accepts them in `fromEvents` in %s mode', async (mode) => {
    const { results } = await testPaths(machine, {
      mode,
      fromEvents: [events[0], events[1], events[3]]
    });
    expect(results[0].path.state.value).toBe('archived');
  });

  it('stubs the right source when paths share an event object', async () => {
    const fail = createAsyncLogic({
      run: async (): Promise<string> => {
        throw new Error('the real service ran');
      }
    });
    const wallets = createMachine({
      schemas: { events: { CARD: types<{}>(), WALLET: types<{}>() } },
      actors: { chargeCard: fail, chargeWallet: fail },
      initial: 'idle',
      states: {
        idle: {
          on: { CARD: { target: 'card' }, WALLET: { target: 'wallet' } }
        },
        card: {
          invoke: {
            id: 'payment',
            src: 'chargeCard',
            onDone: { target: 'cardPaid' }
          }
        },
        wallet: {
          invoke: {
            id: 'payment',
            src: 'chargeWallet',
            onDone: { target: 'walletPaid' }
          }
        },
        cardPaid: {},
        walletPaid: {}
      }
    });
    const done = {
      type: 'xstate.done.actor',
      actorId: 'payment',
      output: 'ok'
    } as const;
    const { results } = await testPaths(wallets, {
      mode: 'executed',
      paths: getShortestPaths(wallets, {
        events: [{ type: 'CARD' }, { type: 'WALLET' }, done]
      })
    });
    expect(results.map(({ path }) => path.state.value)).toEqual([
      'idle',
      'card',
      'wallet',
      'cardPaid',
      'walletPaid'
    ]);
  });

  it.each(['pure', 'executed'] as const)(
    'ignores a late result in %s mode',
    async (mode) => {
      const retry = createMachine({
        schemas: { events: { GO: types<{}>() } },
        actors: {
          load: createAsyncLogic({ run: async (): Promise<string> => 'real' })
        },
        initial: 'idle',
        states: {
          idle: { on: { GO: { target: 'loading' } } },
          loading: {
            invoke: { id: 'r', src: 'load', onDone: { target: 'idle' } }
          }
        }
      });
      const done = { type: 'xstate.done.actor', actorId: 'r' } as const;
      const { results } = await testPaths(retry, {
        mode,
        fromEvents: [{ type: 'GO' }, done, done, { type: 'GO' }]
      });
      expect(results[0].path.state.value).toBe('loading');
    }
  );

  const loader = createMachine({
    actors: {
      load: createAsyncLogic({ run: async (): Promise<string> => 'real' })
    },
    initial: 'loading',
    states: {
      loading: { invoke: { id: 'r', src: 'load', onDone: { target: 'done' } } },
      done: {}
    }
  });

  it('ignores a result from an earlier session of the actor', async () => {
    const run = (mode: 'pure' | 'executed') =>
      testPaths(loader, {
        mode,
        fromEvents: [
          { type: 'xstate.done.actor', actorId: 'r', sessionId: 'old' },
          { type: 'xstate.done.actor', actorId: 'r' }
        ]
      });
    expect((await run('pure')).results[0].path.state.value).toBe('done');
    expect((await run('executed')).results[0].path.state.value).toBe('done');

    // The real `load` would leave `loading`, so it must stay stubbed.
    const { results } = await testPaths(loader, {
      mode: 'executed',
      fromEvents: [
        { type: 'xstate.done.actor', actorId: 'r', sessionId: 'old' }
      ]
    });
    expect(results[0].path.state.value).toBe('loading');
  });

  it('fails when a real actor moved the model before an ignored result', async () => {
    await expect(
      testPaths(loader, {
        mode: 'executed',
        fromEvents: [{ type: 'xstate.done.actor', actorId: 'other' }]
      })
    ).rejects.toThrow('path diverged at step 1');
  });

  it('stubs an actor whose result arrives after it was stopped', async () => {
    let calls = 0;
    const cancel = createMachine({
      schemas: { events: { GO: types<{}>(), RESET: types<{}>() } },
      actors: {
        load: createAsyncLogic({
          run: async (): Promise<string> => {
            calls++;
            return 'real';
          }
        })
      },
      initial: 'idle',
      states: {
        idle: { on: { GO: { target: 'loading' } } },
        loading: {
          on: { RESET: { target: 'idle' } },
          invoke: { id: 'r', src: 'load', onDone: { target: 'done' } }
        },
        done: {}
      }
    });
    const { results } = await testPaths(cancel, {
      mode: 'executed',
      fromEvents: [
        { type: 'GO' },
        { type: 'RESET' },
        { type: 'xstate.done.actor', actorId: 'r' }
      ]
    });
    expect(results[0].path.state.value).toBe('idle');
    expect(calls).toBe(0);
  });

  it.each([
    ['accepted', [{ type: 'GO' }]],
    ['late', [{ type: 'GO' }, { type: 'RESET' }]]
  ] as const)(
    'rejects an %s result for an actor that is not registered by name',
    async (_name, before) => {
      let calls = 0;
      const inline = createMachine({
        schemas: { events: { GO: types<{}>(), RESET: types<{}>() } },
        initial: 'idle',
        states: {
          idle: { on: { GO: { target: 'loading' } } },
          loading: {
            on: { RESET: { target: 'idle' } },
            invoke: {
              id: 'r',
              src: createAsyncLogic({
                run: async (): Promise<number> => ++calls
              }),
              onDone: { target: 'done' }
            }
          },
          done: {}
        }
      });
      const fromEvents = [
        ...before,
        { type: 'xstate.done.actor', actorId: 'r', output: 1 } as const
      ];
      await expect(
        testPaths(inline, { mode: 'executed', fromEvents })
      ).rejects.toThrow('Cannot stub actor "r"');
      // `replay: 'only'` runs no planned path, so it still loads the failures.
      const load = vi.fn(() => []);
      await testPaths(inline, {
        mode: 'executed',
        fromEvents,
        failures: { key: 'k', replay: 'only', load, onFailure: vi.fn() }
      });
      expect(load).toHaveBeenCalledWith('k');
      expect(calls).toBe(0);
      // Pure mode runs no services, so it needs no name.
      await testPaths(inline, { mode: 'pure', fromEvents });
    }
  );

  it('stubs the source of the session that a late result names', async () => {
    let calls = 0;
    const stay = createAsyncLogic({ run: async (): Promise<string> => 'real' });
    const switching = createMachine({
      schemas: { events: { SWITCH: types<{}>() } },
      actors: {
        first: createAsyncLogic({
          run: async (): Promise<number> => ++calls
        }),
        second: stay
      },
      initial: 'a',
      states: {
        a: {
          on: { SWITCH: { target: 'b' } },
          invoke: { id: 'r', src: 'first' }
        },
        b: { invoke: { id: 'r', src: 'second' } }
      }
    });
    const [path] = getPathsFromEvents(switching, [{ type: 'SWITCH' }]);
    const last = path.steps.at(-1)!;
    const { sessionId } = path.steps[0].state.children.r!;
    await testPaths(switching, {
      mode: 'executed',
      paths: [
        {
          ...path,
          steps: [
            ...path.steps,
            {
              state: last.state,
              event: { type: 'xstate.done.actor', actorId: 'r', sessionId }
            }
          ]
        }
      ]
    });
    expect(calls).toBe(0);
  });

  it('stubs an actor whose result type has declared payloads', async () => {
    let calls = 0;
    const undeclared = createMachine({
      actors: {
        load: createAsyncLogic({ run: async (): Promise<number> => ++calls })
      },
      initial: 'loading',
      states: {
        loading: {
          invoke: { id: 'r', src: 'load', onDone: { target: 'done' } }
        },
        done: {}
      }
    });
    const { results } = await testPaths(undeclared, {
      mode: 'executed',
      events: { 'xstate.done.actor': () => ({ actorId: 'r', output: 1 }) },
      fromEvents: [{ type: 'xstate.done.actor', actorId: 'r', output: 1 }]
    });
    expect(results[0].path.state.value).toBe('done');
    expect(calls).toBe(0);
  });

  it('sends a declared result to the SUT when no invoke has its id', async () => {
    const idle = createMachine({ initial: 'idle', states: { idle: {} } });
    const event = {
      type: 'xstate.done.actor',
      actorId: 'unknown',
      output: 1
    } as const;
    const send = vi.fn();
    await testPaths(idle, {
      mode: 'executed',
      events: { 'xstate.done.actor': () => ({ actorId: 'unknown', output: 1 }) },
      fromEvents: [event],
      sut: { create: () => ({ send }) }
    });
    expect(send).toHaveBeenCalledWith(event, expect.anything());
  });
});

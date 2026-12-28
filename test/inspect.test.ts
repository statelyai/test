import * as fc from 'fast-check';
import {
  createAsyncLogic,
  createMachine,
  types,
  type InspectionEvent
} from 'xstate';
import {
  ModelTestFailureError,
  createSut,
  propertyTest,
  replayTest,
  testPaths
} from '../src/index.ts';

const machine = createMachine({
  id: 'checkout',
  schemas: {
    events: { NEXT: types<{}>(), PAY: types<{}>() }
  },
  initial: 'cart',
  states: {
    cart: { on: { NEXT: { target: 'payment' } } },
    payment: { on: { PAY: { target: 'done' } } },
    done: { type: 'final' }
  }
});

function record() {
  const events: InspectionEvent[] = [];
  const steps = () =>
    events.flatMap((event) =>
      event.type === '@xstate.transition'
        ? [
            `${event.event.type} -> ${(event.snapshot as { value?: string }).value} (${event.snapshot.status})`
          ]
        : []
    );
  return {
    events,
    steps,
    inspect: (e: InspectionEvent) => void events.push(e)
  };
}

const path = [{ type: 'NEXT' }, { type: 'PAY' }] as const;

describe('inspect', () => {
  it('shows every step as one actor that restarts for each path', async () => {
    const { events, steps, inspect } = record();
    await testPaths(machine, {
      pathGenerator: 'edges',
      events: { NEXT: fc.constant({}), PAY: fc.constant({}) },
      inspect
    });
    expect(events.filter((e) => e.type === '@xstate.actor')).toHaveLength(1);
    expect(new Set(events.map((e) => e.actorRef)).size).toBe(1);
    expect(events[0]).toMatchObject({ type: '@xstate.actor', id: 'checkout' });
    expect(steps().filter((s) => s.startsWith('xstate.init')).length).toBe(
      steps().filter((s) => s === 'xstate.init -> cart (active)').length
    );
    expect(steps().slice(-3)).toEqual([
      'xstate.init -> cart (active)',
      'NEXT -> payment (active)',
      'PAY -> done (active)'
    ]);
  });

  it('shows a step before the system under test gets its event', async () => {
    const order: string[] = [];
    await testPaths(machine, {
      fromEvents: [...path],
      inspect: (e) => {
        if (e.type === '@xstate.transition') order.push(`model ${e.eventType}`);
      },
      sut: createSut(machine, {
        create: () => ({
          events: {
            NEXT: () => void order.push('sut NEXT'),
            PAY: () => void order.push('sut PAY')
          }
        })
      })
    });
    expect(order).toEqual([
      'model xstate.init',
      'model NEXT',
      'sut NEXT',
      'model PAY',
      'sut PAY'
    ]);
  });

  it('waits stepDelay after the initial state and each step', async () => {
    const at: number[] = [];
    await testPaths(machine, {
      fromEvents: [...path],
      inspect: {
        inspector: () => void at.push(performance.now()),
        stepDelay: 40
      }
    });
    // actor, init, NEXT, PAY
    expect(at).toHaveLength(4);
    expect(at[2] - at[1]).toBeGreaterThanOrEqual(35);
    expect(at[3] - at[2]).toBeGreaterThanOrEqual(35);
  });

  it('ends a failing run with test.failed and hides shrinking', async () => {
    const { steps, inspect } = record();
    const options = {
      invariant: ({ snapshot }: { snapshot: { value: unknown } }) => {
        if (snapshot.value === 'payment') throw new Error('no payment');
      }
    };
    const failure = await propertyTest(machine, {
      seed: 1,
      numRuns: 20,
      events: { NEXT: fc.constant({}), PAY: fc.constant({}) },
      ...options,
      inspect
    }).then(
      () => undefined,
      (error: unknown) => error as ModelTestFailureError
    );
    expect(failure).toBeInstanceOf(ModelTestFailureError);
    expect(steps().at(-1)).toBe('test.failed -> payment (error)');
    expect(steps().filter((s) => s.startsWith('test.failed'))).toHaveLength(1);

    const replay = record();
    await expect(
      replayTest(machine, failure!.fixture!, {
        ...options,
        inspect: replay.inspect
      })
    ).rejects.toBeInstanceOf(ModelTestFailureError);
    expect(replay.steps()).toEqual([
      'xstate.init -> cart (active)',
      'NEXT -> payment (active)',
      'test.failed -> payment (error)'
    ]);
  });

  it('shows delayed transitions of an executed model', async () => {
    const { steps, inspect } = record();
    const light = createMachine({
      id: 'light',
      initial: 'green',
      states: { green: { after: { 100: { target: 'red' } } }, red: {} }
    });
    await testPaths(light, { mode: 'executed', inspect });
    expect(steps()).toContain('xstate.init -> green (active)');
    expect(steps().at(-1)).toBe('xstate.timer -> red (active)');
  });

  it('shows what an executed model does on its own, a step at a time', async () => {
    const times: number[] = [];
    const { steps, inspect } = record();
    const loader = createMachine({
      id: 'loader',
      initial: 'loading',
      states: {
        loading: { after: { 0: { target: 'waiting' } } },
        waiting: { after: { 100: { target: 'slow' } } },
        slow: { after: { 100: { target: 'ready' } } },
        ready: {}
      }
    });
    await propertyTest(loader, {
      mode: 'executed',
      seed: 1,
      numRuns: 1,
      minCommands: 1,
      maxCommands: 1,
      commands: { advance: fc.constant(300) },
      inspect: {
        inspector: (event: InspectionEvent) => {
          if (event.type === '@xstate.transition') {
            times.push(performance.now());
          }
          inspect(event);
        },
        stepDelay: 30
      }
    } as never);
    const values = steps().map((step) => step.split(' ')[2]);
    expect(values).toEqual(['loading', 'waiting', 'slow', 'ready']);
    for (let index = 1; index < times.length; index++) {
      expect(times[index] - times[index - 1]).toBeGreaterThanOrEqual(25);
    }
  });

  it('shows transitions an executed model takes while starting', async () => {
    const { steps, inspect } = record();
    const loader = createMachine({
      id: 'loader',
      initial: 'loading',
      states: {
        loading: {
          invoke: {
            src: createAsyncLogic({ run: async () => 1 }),
            onDone: { target: 'ready' }
          }
        },
        ready: {}
      }
    });
    await testPaths(loader, { mode: 'executed', fromEvents: [], inspect });
    expect(steps()[0]).toBe('xstate.init -> loading (active)');
    expect(steps().at(-1)).toMatch(/^xstate\.done.* -> ready \(active\)$/);
  });

  it('fails in the settled state when the system under test throws', async () => {
    const { steps, inspect } = record();
    const fetcher = createMachine({
      id: 'fetcher',
      schemas: { events: { FETCH: types<{}>() } },
      initial: 'idle',
      states: {
        idle: { on: { FETCH: { target: 'loading' } } },
        loading: {
          invoke: {
            src: createAsyncLogic({ run: async () => 1 }),
            onDone: { target: 'success' }
          }
        },
        success: {}
      }
    });
    await expect(
      propertyTest(fetcher, {
        mode: 'executed',
        seed: 1,
        numRuns: 5,
        events: { FETCH: fc.constant({}) },
        sut: {
          create: () => ({
            send: () => {
              throw new Error('offline');
            }
          })
        },
        inspect
      })
    ).rejects.toBeInstanceOf(ModelTestFailureError);
    expect(steps()).toContain('FETCH -> loading (active)');
    expect(steps().at(-1)).toBe('test.failed -> success (error)');
  });

  it('marks a run whose system under test cannot start as failed', async () => {
    const { steps, inspect } = record();
    await expect(
      testPaths(machine, {
        fromEvents: [...path],
        sut: {
          create: () => {
            throw new Error('no server');
          }
        },
        inspect
      })
    ).rejects.toThrow();
    expect(steps()).toEqual([
      'xstate.init -> cart (active)',
      'test.failed -> cart (error)'
    ]);
  });

  it('does not let a throwing inspector change the result', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    await testPaths(machine, {
      fromEvents: [...path],
      inspect: () => {
        calls++;
        throw new Error('viewer gone');
      }
    });
    expect(calls).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('keeps one actor across calls, and one each for overlapping calls', async () => {
    const actors = ({ events }: ReturnType<typeof record>) =>
      new Set(events.map((e) => e.actorRef)).size;
    const run = (inspect: (e: InspectionEvent) => void) =>
      testPaths(machine, {
        fromEvents: [...path],
        inspect: { inspector: inspect, stepDelay: 5 }
      });
    const sequential = record();
    await run(sequential.inspect);
    await run(sequential.inspect);
    expect(actors(sequential)).toBe(1);

    const overlapping = record();
    await Promise.all([run(overlapping.inspect), run(overlapping.inspect)]);
    expect(actors(overlapping)).toBe(2);
  });

  it('rejects an invalid stepDelay', async () => {
    await expect(
      testPaths(machine, { inspect: { inspector: () => {}, stepDelay: -1 } })
    ).rejects.toThrow('inspect.stepDelay must be a non-negative number');
  });
});

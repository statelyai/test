import * as fc from 'fast-check';
import {
  createAsyncLogic,
  createMachine,
  types,
  type InspectionEvent
} from 'xstate';
import {
  ModelTestFailureError,
  ReplayNotReproducedError,
  createSut,
  propertyTest,
  replayTest,
  testPaths,
  type TestAdapter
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
    expect(steps().slice(-4)).toEqual([
      'xstate.init -> cart (active)',
      'NEXT -> payment (active)',
      'PAY -> done (active)',
      'test.passed -> done (active)'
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
      'sut PAY',
      'model test.passed'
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
    // actor, init, NEXT, PAY, test.passed
    expect(at).toHaveLength(5);
    expect(at[4] - at[3]).toBeGreaterThanOrEqual(35);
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
    ).resolves.toBeInstanceOf(ModelTestFailureError);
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
    expect(steps().at(-2)).toBe('xstate.timer -> red (active)');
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
    expect(values).toEqual([
      'loading',
      'waiting',
      'slow',
      'ready',
      'ready'
    ]);
    expect(steps().at(-1)).toBe('test.passed -> ready (active)');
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
    expect(steps().at(-2)).toMatch(/^xstate\.done.* -> ready \(active\)$/);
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

  it('keeps a model that starts in a final state active', async () => {
    const { events, inspect } = record();
    const finished = createMachine({
      id: 'finished',
      initial: 'done',
      states: { done: { type: 'final' } }
    });
    await testPaths(finished, { fromEvents: [], inspect });
    expect(
      events.map((event) => [
        event.type,
        (event as { snapshot: { status: string } }).snapshot.status
      ])
    ).toEqual([
      ['@xstate.actor', 'active'],
      ['@xstate.transition', 'active'],
      ['@xstate.transition', 'active']
    ]);
  });

  it('shows the steps left without a delay when a run fails', async () => {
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
    const startedAt = performance.now();
    await expect(
      testPaths(loader, {
        mode: 'executed',
        fromEvents: [],
        sut: {
          create: () => {
            throw new Error('no server');
          }
        },
        inspect: {
          inspector: inspect,
          stepDelay: 1_000
        }
      })
    ).rejects.toThrow('no server');
    expect(performance.now() - startedAt).toBeLessThan(1_000);
    expect(steps().map((step) => step.split(' ')[2])).toEqual([
      'loading',
      'ready',
      'ready'
    ]);
    expect(steps().at(-1)).toBe('test.failed -> ready (error)');
  });

  it('reports a failure found before the timeout, not the timeout', async () => {
    const { steps, inspect } = record();
    const failure = await propertyTest(machine, {
      seed: 1,
      numRuns: 5,
      endOnFailure: true,
      timeout: 500,
      events: { NEXT: fc.constant({}), PAY: fc.constant({}) },
      invariant: () => {
        throw new Error('broken');
      },
      inspect: { inspector: inspect, stepDelay: 1_000 }
    }).catch((error: unknown) => error as ModelTestFailureError);
    expect(failure).toBeInstanceOf(ModelTestFailureError);
    expect((failure as ModelTestFailureError).fixture).toBeDefined();
    expect(steps()).toEqual([
      'xstate.init -> cart (active)',
      'test.failed -> cart (error)'
    ]);
  });

  it('stops waiting once a throwing inspector is turned off', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    const startedAt = performance.now();
    await propertyTest(machine, {
      seed: 1,
      numRuns: 3,
      events: { NEXT: fc.constant({}), PAY: fc.constant({}) },
      inspect: {
        inspector: () => {
          calls++;
          throw new Error('viewer gone');
        },
        stepDelay: 1_000
      }
    });
    expect(performance.now() - startedAt).toBeLessThan(1_000);
    expect(calls).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('marks a run whose cleanup fails as failed and hides shrinking', async () => {
    const { events, steps, inspect } = record();
    await expect(
      propertyTest(machine, {
        seed: 1,
        numRuns: 5,
        events: { NEXT: fc.constant({}), PAY: fc.constant({}) },
        sut: {
          create: () => ({
            send: () => {},
            dispose: () => {
              throw new Error('still open');
            }
          })
        },
        inspect
      })
    ).rejects.toThrow('Property scenario disposal failed');
    expect(steps().at(-1)).toMatch(/^test\.failed -> .* \(error\)$/);
    expect(events.at(-1)).toMatchObject({
      event: { message: 'Property scenario disposal failed' }
    });
    expect(steps().filter((s) => s.startsWith('xstate.init'))).toHaveLength(1);
  });

  it('gives runs that overlap in one campaign an actor each', async () => {
    const { events, inspect } = record();
    await propertyTest(machine, {
      events: { NEXT: {}, PAY: {} },
      inspect: { inspector: inspect, stepDelay: 5 },
      adapter: {
        async run(request: Parameters<TestAdapter['run']>[0]) {
          const run = async () => {
            const runner = request.createRunner();
            try {
              await runner.start();
              for (const { type, caseId } of request.events) {
                await runner.run(request.createEvent(type, {}), caseId);
              }
              await runner.finish();
            } finally {
              await runner.dispose();
            }
          };
          await Promise.all([run(), run()]);
          return {
            runs: 2,
            exploration: {
              configuredRuns: 2,
              maximumSequenceLength: 2,
              engine: 'overlapping',
              truncated: false
            }
          };
        }
      }
    } as never);
    const byActor = new Map<unknown, string[]>();
    for (const event of events) {
      if (event.type !== '@xstate.transition') continue;
      const types = byActor.get(event.actorRef) ?? [];
      types.push(event.event.type);
      byActor.set(event.actorRef, types);
    }
    expect([...byActor.values()]).toEqual([
      ['xstate.init', 'NEXT', 'PAY', 'test.passed'],
      ['xstate.init', 'NEXT', 'PAY', 'test.passed']
    ]);
  });

  it.each([false, true])(
    'ends a run that times out as failed and hides shrinking (endOnFailure: %s)',
    async (endOnFailure) => {
      const { events, steps, inspect } = record();
      const disposals: Promise<boolean>[] = [];
      await expect(
        propertyTest(machine, {
          seed: 1,
          numRuns: 5,
          endOnFailure,
          timeout: 60,
          events: { NEXT: fc.constant({}), PAY: fc.constant({}) },
          sut: {
            create: () => {
              let disposed!: (passed: boolean) => void;
              disposals.push(new Promise((resolve) => (disposed = resolve)));
              return {
                send: () => {},
                dispose: ({ passed }) => disposed(passed)
              };
            }
          },
          inspect: { inspector: inspect, stepDelay: 50 }
        })
      ).rejects.toThrow(/timeout/i);
      if (endOnFailure) expect(disposals).toHaveLength(1);
      else expect(disposals.length).toBeGreaterThan(1);
      const reported = steps();
      expect(reported.at(-1)).toMatch(/^test\.failed -> .* \(error\)$/);
      expect(events.at(-1)).toMatchObject({
        event: { message: 'The run exceeded its time limit' }
      });
      expect(
        reported.filter((s) => s.startsWith('xstate.init'))
      ).toHaveLength(1);

      // The attempt goes on until its next command, which must not be shown.
      expect(await disposals[0]).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(steps()).toEqual(reported);
    }
  );

  it('ends a run cut off by interruptAfterTimeLimit when the call passes', async () => {
    const { events, steps, inspect } = record();
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let disposed!: () => void;
    const disposal = new Promise<void>((resolve) => (disposed = resolve));
    let runs = 0;
    await propertyTest(machine, {
      seed: 1,
      numRuns: 5,
      interruptAfterTimeLimit: 1000,
      events: { NEXT: fc.constant({}), PAY: fc.constant({}) },
      sut: {
        create: async () => {
          // The first run passes, so the interruption does not fail the call.
          const blocked = ++runs === 2;
          if (blocked) await released;
          return {
            send: () => {},
            dispose: () => {
              if (blocked) disposed();
            }
          };
        }
      },
      inspect
    });
    expect(runs).toBe(2);
    const reported = steps();
    expect(reported.at(-1)).toBe('test.failed -> cart (error)');
    expect(events.at(-1)).toMatchObject({
      event: { message: 'The run was interrupted by the time limit' }
    });

    // The attempt goes on, which must not be shown.
    release();
    await disposal;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(steps()).toEqual(reported);
  });

  it('announces the model again after the inspector threw on it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { events, inspect } = record();
    let calls = 0;
    const flaky = (event: InspectionEvent) => {
      if (++calls === 1) throw new Error('viewer not ready');
      inspect(event);
    };
    const run = () =>
      testPaths(machine, {
        pathGenerator: 'edges',
        events: { NEXT: fc.constant({}), PAY: fc.constant({}) },
        inspect: flaky
      });
    await run();
    // Off for the rest of the call that it threw in.
    expect(calls).toBe(1);
    await run();
    await run();
    warn.mockRestore();
    expect(events[0].type).toBe('@xstate.actor');
    expect(events.filter((e) => e.type === '@xstate.actor')).toHaveLength(1);
    expect(new Set(events.map((e) => e.actorRef)).size).toBe(1);
  });

  it('ends a replay that does not reproduce its failure as failed', async () => {
    const options = {
      seed: 1,
      numRuns: 20,
      events: { NEXT: fc.constant({}), PAY: fc.constant({}) }
    };
    const { fixture } = await propertyTest(machine, {
      ...options,
      invariant: ({ snapshot }) => {
        if (snapshot.value === 'payment') throw new Error('no payment');
      }
    }).then(
      () => expect.unreachable(),
      (error: unknown) => error as ModelTestFailureError
    );

    const replay = record();
    await expect(
      replayTest(machine, fixture!, { inspect: replay.inspect })
    ).rejects.toBeInstanceOf(ReplayNotReproducedError);
    expect(replay.steps()).toEqual([
      'xstate.init -> cart (active)',
      'NEXT -> payment (active)',
      'test.failed -> payment (error)'
    ]);
    expect(replay.events.at(-1)).toMatchObject({
      event: {
        message: expect.stringContaining(
          'did not reproduce the recorded failure'
        )
      }
    });

    // `propertyTest()` passes when a stored failure no longer happens.
    const stored = record();
    const remove = vi.fn();
    await propertyTest(machine, {
      ...options,
      failures: {
        replay: 'only',
        load: () => [{ fixture: fixture! }],
        onFailure: () => {},
        remove
      },
      inspect: stored.inspect
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(stored.steps()).toEqual([
      'xstate.init -> cart (active)',
      'NEXT -> payment (active)',
      'test.passed -> payment (active)'
    ]);
  });

  it('rejects an invalid stepDelay', async () => {
    await expect(
      testPaths(machine, { inspect: { inspector: () => {}, stepDelay: -1 } })
    ).rejects.toThrow('inspect.stepDelay must be a non-negative number');
  });
});

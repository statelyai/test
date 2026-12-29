import * as fc from 'fast-check';
import { createMachine, types } from 'xstate';
import {
  ModelTestFailureError,
  propertyTest,
  replayTest,
  withTiming,
  type TestTiming
} from '../src/index.ts';
import type { TestFixture } from '../src/index.ts';

const caught = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error as ModelTestFailureError
  );

/** Saves from one or more tabs: the last edit made should win. */
const notesMachine = createMachine({
  schemas: {
    context: types<{ latest: number; inFlight: number }>(),
    events: { SAVE: types<{}>(), RESPONSE: types<{}>(), LOST: types<{}>() }
  },
  context: { latest: 0, inFlight: 0 },
  on: {
    SAVE: ({ context }) => ({
      context: { latest: context.latest + 1, inFlight: context.inFlight + 1 }
    }),
    RESPONSE: ({ context }) => ({
      context: { ...context, inFlight: context.inFlight - 1 }
    }),
    // The sender saves again, so the newest edit still gets there.
    LOST: ({ context }) => ({ context })
  }
});

/** `guarded` keeps the newest edit; without it, the last request to run wins. */
function notesSut(guarded: boolean) {
  return withTiming<any, any>({
    create: ({ timing }) => {
      let stored = 0;
      let edits = 0;
      const put = (edit: number) => {
        if (!guarded || edit > stored) stored = edit;
      };
      const start = (edit: number) => ({
        edit,
        call: timing.call(async () => put(edit), 'PUT')
      });
      const requests: ReturnType<typeof start>[] = [];
      return {
        send: async (event: { type: string }) => {
          if (event.type === 'SAVE') {
            requests.push(start(++edits));
          } else if (event.type === 'RESPONSE') {
            await requests.shift()!.call.finish();
          } else {
            const { edit, call } = requests.shift()!;
            call.lose();
            requests.push(start(edit));
          }
        },
        read: () => (requests.length ? 'saving' : stored)
      };
    },
    projectModel: (snapshot: any) =>
      snapshot.context.inFlight ? 'saving' : snapshot.context.latest
  });
}

const inFlight = ({ snapshot }: any) => snapshot.context.inFlight > 0;
const saveCampaign = (guarded: boolean) =>
  propertyTest(notesMachine, {
    seed: 1,
    numRuns: 300,
    maxCommands: 12,
    events: {
      SAVE: fc.constant({}),
      RESPONSE: { generate: fc.constant({}), when: inFlight },
      LOST: { generate: fc.constant({}), when: inFlight }
    },
    sut: notesSut(guarded)
  });

describe('withTiming()', () => {
  it('finds a request that overtakes another, and replays it from the fixture', async () => {
    const failure = await caught(saveCampaign(false));
    expect(failure).toBeInstanceOf(ModelTestFailureError);
    expect(failure!.message).toMatch(
      /Timing of held calls:\n {2}SAVE: PUT#1 waiting/
    );

    const fixture = JSON.parse(JSON.stringify(failure!.fixture)) as TestFixture;
    for (let attempt = 0; attempt < 5; attempt++) {
      const replayed = await caught(
        replayTest(notesMachine, fixture, { sut: notesSut(false) })
      );
      expect(replayed).toBeInstanceOf(ModelTestFailureError);
      expect(replayed!.summary).toBe(failure!.summary);
    }
  });

  it('passes when late and lost requests are handled', async () => {
    await saveCampaign(true);
  });

  it('delays results from wrapped functions, so a stale one can arrive last', async () => {
    const searchMachine = createMachine({
      schemas: {
        context: types<{ query: string }>(),
        events: { SEARCH: types<{ query: string }>(), WAIT: types<{}>() }
      },
      context: { query: '' },
      on: {
        SEARCH: ({ event }) => ({ context: { query: event.query } }),
        WAIT: ({ context }) => ({ context })
      }
    });
    const searchCampaign = (ignoreStale: boolean) =>
      propertyTest(searchMachine, {
        seed: 1,
        numRuns: 200,
        maxCommands: 12,
        events: {
          SEARCH: fc.record({ query: fc.constantFrom('a', 'b', 'c') }),
          WAIT: fc.constant({})
        },
        sut: withTiming({
          create: ({ timing }) => {
            const search = timing.wrap(async (query: string) => query, 'search');
            let latest = 0;
            let loading = false;
            let results = '';
            return {
              send: (event: any) => {
                if (event.type !== 'SEARCH') return;
                const request = ++latest;
                loading = true;
                void search(event.query).then((found) => {
                  if (ignoreStale && request !== latest) return;
                  results = found;
                  if (request === latest) loading = false;
                });
              },
              read: () => ({ loading, results })
            };
          },
          projectModel: (snapshot: any) => snapshot.context.query,
          equivalent: (query, app: any) => app.loading || app.results === query
        })
      });

    expect(await caught(searchCampaign(false))).toBeInstanceOf(
      ModelTestFailureError
    );
    await searchCampaign(true);
  });

  /** Creates a session just to get at its `timing`. */
  const timingFor = async (seed: number, tick?: () => unknown) => {
    let timing!: TestTiming;
    await withTiming<any, any>(
      {
        create: (context) => {
          timing = context.timing;
          return { send: () => {} };
        }
      },
      tick ? { tick } : {}
    ).create({ seed } as any);
    return timing;
  };

  it('draws the same order for a seed, and different orders across seeds', async () => {
    const orderFor = async (seed: number) => {
      const timing = await timingFor(seed);
      const order: string[] = [];
      const calls = ['a', 'b', 'c'].map((name) =>
        timing.call(() => order.push(name), name)
      );
      await Promise.all(calls.map((call) => call.finish()));
      return order.join('');
    };
    const orders = new Set<string>();
    for (let seed = 0; seed < 40; seed++) {
      const order = await orderFor(seed);
      expect(await orderFor(seed)).toBe(order);
      orders.add(order);
    }
    expect(orders.size).toBe(6);
  });

  it('finishes calls that depend on other held calls', async () => {
    const timing = await timingFor(3);
    const get = timing.wrap(async (id: number) => id * 2, 'get');
    const outer = timing.call(async () => (await get(1)) + (await get(2)), 'sum');
    expect(await outer.finish()).toBe(6);
  });

  it('passes errors on to the caller', async () => {
    const timing = await timingFor(3);
    const fail = async () => {
      throw new Error('503');
    };
    await expect(timing.call(fail, 'a').finish()).rejects.toThrow('503');
    await expect(timing.until(timing.wrap(fail, 'b')())).rejects.toThrow('503');
  });

  it('waits for started work that needs real time', async () => {
    const timing = await timingFor(3);
    const slow = () =>
      new Promise((resolve) => setTimeout(() => resolve('ok'), 100));
    expect(await timing.call(slow, 'slow').finish()).toBe('ok');
  });

  it('keeps the hooks of a class session, and binds them to it', async () => {
    class BrokenCounter {
      #count = 0;
      send() {}
      read() {
        return this.#count;
      }
    }
    const failure = await caught(
      propertyTest(notesMachine, {
        seed: 1,
        numRuns: 20,
        events: { SAVE: fc.constant({}) },
        sut: withTiming<any, any>({
          create: () => new BrokenCounter(),
          projectModel: (snapshot: any) => snapshot.context.latest
        })
      })
    );
    expect(failure).toBeInstanceOf(ModelTestFailureError);
  });

  it('releases wrapped calls that create() and send() await, and others on request', async () => {
    const session = await withTiming<any, any>({
      create: async ({ timing }) => {
        const load = timing.wrap(async (value: string) => value, 'load');
        const settings = await load('settings');
        return {
          send: () => load('sent'),
          read: () => timing.until(load(settings)),
          advance: async () => {
            await timing.until(load('advance'));
            return [];
          },
          settle: async () => void (await timing.until(load('settle')))
        };
      }
    }).create({ seed: 5 } as any);
    expect(await session.send({ type: 'X' }, {} as any)).toBe('sent');
    expect(await session.advance!(10)).toEqual([]);
    await session.settle!();
    expect(await session.read!()).toBe('settings');
  });

  it('keeps counting down held calls when send() rejects', async () => {
    for (let seed = 0; seed < 10; seed++) {
      let ran = false;
      const session = await withTiming<any, any>(
        {
          create: ({ timing }) => ({
            send: (event: { type: string }) => {
              if (event.type === 'REFUSED') throw new Error('refused');
              timing.call(() => (ran = true), 'PUT');
            }
          })
        },
        { maxHold: 1 }
      ).create({ seed } as any);
      await session.send({ type: 'SAVE' }, {} as any);
      await expect(
        session.send({ type: 'REFUSED' }, {} as any)
      ).rejects.toThrow('refused');
      expect(ran).toBe(true);
    }
  });

  it('does not release held calls for work that needs none', async () => {
    for (let seed = 0; seed < 20; seed++) {
      const timing = await timingFor(seed);
      let ran = false;
      timing.call(() => (ran = true), 'PUT');
      for (let index = 0; index < 10; index++) {
        await timing.until(Promise.resolve());
      }
      expect(ran).toBe(false);
    }
  });

  it('keeps calls held while a hook other than send() takes a while', async () => {
    for (let seed = 0; seed < 20; seed++) {
      let ran = false;
      const pause = () => new Promise<void>((done) => setTimeout(done, 2));
      const session = await withTiming<any, any>(
        {
          create: ({ timing }) => {
            timing.call(() => (ran = true), 'PUT');
            return { send: () => {}, read: pause, settle: pause };
          }
        }
      ).create({ seed } as any);
      await session.settle!();
      await session.read!();
      expect(ran).toBe(false);
    }
  });

  it('waits as long as started work takes, without polling', async () => {
    const timing = await timingFor(3);
    const slow = () =>
      new Promise((resolve) => setTimeout(() => resolve('ok'), 600));
    const before = process.cpuUsage();
    // Back to back, these take longer than either does alone.
    expect(await timing.until(slow())).toBe('ok');
    expect(await timing.until(slow())).toBe('ok');
    const { user, system } = process.cpuUsage(before);
    expect((user + system) / 1000).toBeLessThan(600);
  });

  it('picks the same order however long real work takes first', async () => {
    const orderAfter = async (seed: number, ms: number) => {
      const timing = await timingFor(seed, () => {});
      const order: string[] = [];
      const start = (name: string) =>
        timing.wrap(async () => void order.push(name), name)();
      await timing.until(
        new Promise((resolve) => setTimeout(resolve, ms)).then(() =>
          Promise.all(['a', 'b', 'c'].map(start))
        )
      );
      return order.join('');
    };
    for (let seed = 0; seed < 10; seed++) {
      expect(await orderAfter(seed, 9)).toBe(await orderAfter(seed, 2));
    }
  });

  it('keeps moving the clock for a long fake timer', async () => {
    let now = 0;
    let finish = () => {};
    const timing = await timingFor(3, () => {
      if (++now === 2_500) finish();
    });
    const call = timing.call(
      () => new Promise<void>((resolve) => (finish = resolve)),
      'slow'
    );
    await call.finish();
    expect(now).toBeGreaterThanOrEqual(2_500);
  });

  it('lists the held calls when create() fails', async () => {
    const failure = await caught(
      propertyTest(notesMachine, {
        seed: 1,
        numRuns: 1,
        events: { SAVE: fc.constant({}) },
        sut: withTiming<any, any>({
          create: async ({ timing }) => {
            await timing.wrap(async () => {
              throw new Error('init failed');
            }, 'load')();
            return { send: () => {} };
          }
        })
      })
    );
    expect(failure!.message).toContain('init failed');
    expect(failure!.message).toContain('start: load#1 released');
  });

  it('stops moving the clock for work that never finishes, and says so', async () => {
    let ticks = 0;
    let timing!: TestTiming;
    await withTiming<any, any>(
      {
        create: (context) => {
          timing = context.timing;
          return { send: () => {} };
        }
      },
      { tick: () => ticks++, maxTicks: 50 }
    ).create({ seed: 3 } as any);
    void timing.call(() => new Promise(() => {}), 'stuck').finish();
    await vi.waitFor(() =>
      expect(timing.log.at(-1)).toContain('still waiting after 50 ticks')
    );
    const before = ticks;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ticks).toBe(before);
  });

  it.each(['create', 'send', 'dispose'])(
    'reports that the clock stopped when %s() times out',
    async (hook) => {
      const stuck = (timing: TestTiming) =>
        timing.call(() => new Promise<void>(() => {}), 'stuck').finish();
      const failure = await caught(
        propertyTest(notesMachine, {
          seed: 1,
          numRuns: 1,
          timeout: 200,
          endOnFailure: true,
          events: { SAVE: fc.constant({}) },
          sut: withTiming<any, any>(
            {
              create: async ({ timing }) => {
                if (hook === 'create') await stuck(timing);
                return {
                  send: () => (hook === 'send' ? stuck(timing) : undefined),
                  dispose: () =>
                    hook === 'dispose' ? stuck(timing) : undefined
                };
              }
            },
            { tick: () => {}, maxTicks: 20 }
          )
        } as any)
      );
      expect(failure!.message).toContain('stuck#1 released');
      expect(failure!.message).toContain('still waiting after 20 ticks');
    }
  );

  it('lists the held calls when dispose() fails after a passing run', async () => {
    const sut = withTiming<any, any>({
      create: ({ timing }) => ({
        send: () => {},
        dispose: async () => {
          await timing.call(() => {}, 'flush').finish();
          throw new Error('dispose failed');
        }
      })
    });
    const session = await sut.create({ seed: 1 } as any);
    await expect(
      session.dispose!({ passed: true } as any)
    ).rejects.toThrow('dispose failed');
    const failure = new Error('dispose failed');
    await sut.complete!({ passed: false, failure } as any);
    expect(failure.message).toContain('flush#1 released');
  });

  it('lists calls made while a failed run is disposed', async () => {
    const sut = withTiming<any, any>({
      create: ({ timing }) => ({
        send: () => {},
        dispose: () => timing.call(() => {}, 'flush').finish()
      })
    });
    const session = await sut.create({ seed: 1 } as any);
    await session.dispose!({ passed: false } as any);
    const failure = new Error('failed');
    await sut.complete!({ passed: false, failure } as any);
    expect(failure.message).toContain('flush#1 released');
  });

  it('keeps the log of the latest run when setup of an earlier one fails late', async () => {
    let failSetup!: (error: Error) => void;
    const setups = [
      () => new Promise<never>((_, reject) => (failSetup = reject)),
      () => ({ send: () => {} })
    ];
    const sut = withTiming<any, any>({
      create: ({ timing, seed }) => {
        timing.call(() => {}, `run ${seed}`);
        return setups[seed]!();
      }
    });
    const first = caught(Promise.resolve(sut.create({ seed: 0 } as any)));
    const second = await sut.create({ seed: 1 } as any);
    await second.dispose!({ passed: false } as any);
    failSetup(new Error('too late'));
    expect((await first)!.message).toBe('too late');

    const failure = new Error('failed');
    await sut.complete!({ passed: false, failure } as any);
    expect(failure.message).toContain('run 1#1 waiting');
    expect(failure.message).not.toContain('run 0#1');
  });

  it.each([0, -1, 1.5, NaN, Infinity])('rejects maxTicks: %s', (maxTicks) => {
    expect(() =>
      withTiming<any, any>({ create: () => ({ send: () => {} }) }, { maxTicks })
    ).toThrow('maxTicks must be a positive integer');
  });
});

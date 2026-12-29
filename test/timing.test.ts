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

  it('explains a call that never finishes', async () => {
    let ticks = 0;
    const timing = await timingFor(3, () => ticks++);
    const stuck = timing.call(() => new Promise(() => {}), 'stuck');
    await expect(stuck.finish()).rejects.toThrow('nothing left to release');
    expect(ticks).toBeGreaterThan(0);
  });
});

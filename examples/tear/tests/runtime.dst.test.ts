/** What `withTearSut()` does for each run: the seed, the clock, and errors. */
import { dst } from '@anomaly/tear/dst';
import { expect, test } from 'bun:test';
import * as fc from 'fast-check';
import {
  createSut,
  ModelTestFailureError,
  propertyTest,
  replayTest
} from '@statelyai/test';
import { withTearSut } from '@statelyai/test/tear';
import { createMachine, types } from 'xstate';

const counter = createMachine({
  id: 'counter',
  schemas: {
    context: types<{ count: number }>(),
    events: { INC: types<{}>() }
  },
  context: { count: 0 },
  on: { INC: ({ context }) => ({ context: { count: context.count + 1 } }) }
});

const options = {
  mode: 'executed' as const,
  seed: 1,
  numRuns: 50,
  events: { INC: fc.constant({}) }
};

const failureOf = (run: Promise<unknown>) =>
  run.then(
    () => undefined,
    (error) => error
  );

test('starts every run at the same time, with no timers from the last one', async () => {
  const starts = new Set<number>();
  let late = 0;
  await propertyTest(counter, {
    ...options,
    commands: { advance: fc.constant(100) },
    sut: withTearSut({
      create: () => {
        let open = true;
        let count = 0;
        starts.add(Date.now());
        return {
          send: () => {
            count++;
            setTimeout(() => {
              if (!open) late++;
            }, 150);
          },
          read: () => count,
          dispose: () => {
            open = false;
          }
        };
      },
      projectModel: (snapshot) => snapshot.context.count
    })
  });
  expect(starts.size).toBe(1);
  expect(late).toBe(0);
});

test('waits for async work before comparing', async () => {
  await propertyTest(counter, {
    ...options,
    sut: withTearSut({
      create: () => {
        let count = 0;
        return {
          send: () => {
            void (async () => {
              await new Promise((resolve) => setTimeout(resolve, 0));
              await crypto.subtle.digest('SHA-256', new Uint8Array(1));
              count++;
            })();
          },
          read: () => count
        };
      },
      projectModel: (snapshot) => snapshot.context.count
    })
  });
});

test('keeps the methods of a class session', async () => {
  class Session {
    #count = 0;
    get connection() {
      throw new Error('never read');
    }
    send() {
      setTimeout(() => this.#count++, 0);
    }
    read() {
      return this.#count;
    }
  }
  await propertyTest(counter, {
    ...options,
    sut: withTearSut({
      create: () => new Session(),
      projectModel: (snapshot) => snapshot.context.count
    })
  });
});

test('replays a failure that depends on Math.random()', async () => {
  const sut = withTearSut(
    createSut(counter, {
      create: () => {
        let count = 0;
        return {
          events: {
            INC: () => {
              if (Math.random() > 0.05) count++;
            }
          },
          read: () => count
        };
      },
      projectModel: (snapshot) => snapshot.context.count
    })
  );
  const failure = await failureOf(propertyTest(counter, { ...options, sut }));
  expect(failure).toBeInstanceOf(ModelTestFailureError);
  for (let attempt = 0; attempt < 3; attempt++) {
    expect(
      await failureOf(replayTest(counter, failure.fixture, { sut }))
    ).toBeInstanceOf(ModelTestFailureError);
  }
});

test('reports an error thrown in a timer as a failure that replays', async () => {
  const sut = withTearSut(
    createSut(counter, {
      create: () => {
        let count = 0;
        return {
          events: {
            INC: () => {
              count++;
              setTimeout(() => {
                if (count === 3) throw new Error('lost write');
              }, 50);
            }
          },
          read: () => count
        };
      },
      projectModel: (snapshot) => snapshot.context.count
    })
  );
  const failure = await failureOf(
    propertyTest(counter, {
      ...options,
      commands: { advance: fc.constant(100) },
      sut
    })
  );
  expect(failure).toBeInstanceOf(ModelTestFailureError);
  expect(failure.message).toContain('lost write');
  expect(
    await failureOf(replayTest(counter, failure.fixture, { sut }))
  ).toBeInstanceOf(ModelTestFailureError);
});

test('drops the timers of a run whose create() fails', async () => {
  const sut = withTearSut({
    create: async () => {
      setTimeout(() => {}, 1000);
      throw new Error('no connection');
    }
  });
  const error = await failureOf(
    Promise.resolve(sut.create({ seed: 1 } as any))
  );
  expect(error.message).toBe('no connection');
  expect(dst.pendingTimerCount()).toBe(0);
});

test('drops the timers of a run whose dispose() fails', async () => {
  const sut = withTearSut({
    create: () => ({
      send: () => {
        setTimeout(() => {}, 1000);
      },
      dispose: async () => {
        throw new Error('still open');
      }
    })
  });
  const session = await sut.create({ seed: 1 } as any);
  await session.send!({ type: 'INC' }, undefined as any);
  const error = await failureOf(
    Promise.resolve(session.dispose!({ passed: true } as any))
  );
  expect(error.message).toBe('still open');
  expect(dst.pendingTimerCount()).toBe(0);
});

test('keeps the error of a hook when the app left another behind', async () => {
  const fail = async (): Promise<never> => {
    setImmediate(() => {
      throw new Error('left behind');
    });
    await new Promise((resolve) => setImmediate(resolve));
    throw new Error('from the hook');
  };
  const context = { seed: 1 } as any;
  const created = await failureOf(
    Promise.resolve(withTearSut({ create: fail }).create(context))
  );
  expect(created.message).toBe('from the hook');
  const session = await withTearSut({
    create: () => ({ send: () => {}, dispose: fail })
  }).create(context);
  const disposed = await failureOf(
    Promise.resolve(session.dispose!({ passed: true } as any))
  );
  expect(disposed.message).toBe('from the hook');
});

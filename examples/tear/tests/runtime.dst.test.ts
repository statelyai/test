/** What `withTearSut()` does for each run: the seed, the clock, and errors. */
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

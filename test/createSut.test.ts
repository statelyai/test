import { createMachine, types } from 'xstate';
import { expectTypeOf } from 'vitest';
import * as fc from 'fast-check';
import { createSut, ModelTestFailureError, propertyTest } from '../src/index.ts';
import { testPaths } from '../src/paths.ts';

const counter = createMachine({
  schemas: {
    context: types<{ count: number }>(),
    events: {
      ADD: types<{ amount: number }>(),
      RESET: types<{}>()
    }
  },
  context: { count: 0 },
  on: {
    ADD: ({ context, event }) => ({
      context: { count: context.count + event.amount }
    }),
    RESET: { context: { count: 0 } }
  }
});

it('drives a fresh session per path and forwards the step context', async () => {
  const cleanups = vi.fn();
  const snapshots: number[] = [];
  const sut = createSut(counter, {
    create: async () => {
      let count = 0;
      let pendingAmount = 0;
      return {
        events: {
          ADD: ({ amount }, { snapshot }) => {
            expectTypeOf(amount).toEqualTypeOf<number>();
            snapshots.push(snapshot.context.count);
            pendingAmount = amount;
          },
          RESET(_event, context) {
            this.ADD({ type: 'ADD', amount: -count }, context);
          }
        },
        settle: () => {
          count += pendingAmount;
          pendingAmount = 0;
        },
        read: () => count,
        dispose: cleanups
      };
    },
    projectModel: (snapshot) => snapshot.context.count
  });

  for (const amount of [2, 4]) {
    const { coverage } = await testPaths(counter, {
      fromEvents: [{ type: 'ADD', amount }, { type: 'RESET' }],
      sut
    });
    expect(coverage.sutComparisons).toBe(3);
  }
  expect(snapshots).toEqual([2, 0, 4, 0]);
  expect(cleanups).toHaveBeenCalledTimes(2);
});

it.each(['UNHANDLED', 'toString'])(
  'reports a missing own handler for %s',
  async (type) => {
    const machine = createMachine({});
    const sut = createSut(machine, { create: () => ({ events: {} }) });

    await expect(
      testPaths(machine, { fromEvents: [{ type }], sut })
    ).rejects.toMatchObject({
      cause: expect.objectContaining({
        message: `No SUT handler configured for event "${type}"`
      })
    });
  }
);

describe('a missing handler is not a refusal', () => {
  const machine = createMachine({
    schemas: { events: { GO: types<{}>() } }
  });
  const missing = {
    cause: expect.objectContaining({
      message: 'No SUT handler configured for event "GO"'
    })
  };
  const sut = (accepted?: () => boolean) =>
    createSut(machine, {
      accepted,
      // @ts-expect-error GO has no handler
      create: () => ({ events: {} })
    });

  it('with `accepted`', async () => {
    await expect(
      testPaths(machine, { fromEvents: [{ type: 'GO' }], sut: sut(() => true) })
    ).rejects.toMatchObject(missing);
  });

  it.each([undefined, 2])(
    "with `offModel: 'rejected'` and concurrency %s",
    async (concurrency) => {
      await expect(
        propertyTest(machine, {
          seed: 1,
          events: { GO: { generate: fc.constant({}), offModel: 'rejected' } },
          concurrency,
          sut: sut()
        })
      ).rejects.toMatchObject(missing);
    }
  );

  it('marks the whole round as failed sends in the trace', async () => {
    const failure = (await propertyTest(machine, {
      seed: 1,
      numRuns: 1,
      maxCommands: 2,
      endOnFailure: true,
      events: { GO: { generate: fc.constant({}), offModel: 'rejected' } },
      concurrency: 2,
      sut: sut()
    }).catch((error) => error)) as ModelTestFailureError;

    expect(failure).toBeInstanceOf(ModelTestFailureError);
    const { steps } = failure.trace;
    expect(steps).toHaveLength(2);
    for (const step of steps) {
      expect(step).toMatchObject({
        command: { event: { type: 'GO' }, round: 0 },
        sutSendFailed: true
      });
      expect(step).not.toHaveProperty('sutRejected');
    }
    expect(failure.message).toContain('(SUT send failed)');
    expect(failure.message).not.toContain('SUT rejected');
  });
});

it('requires a handler for each declared event', () => {
  if (false) {
    createSut(counter, {
      // @ts-expect-error RESET needs a handler too.
      create: () => ({ events: { ADD: () => {} } })
    });
  }
});

it('compares observations from class adapters with their original receivers', async () => {
  class CounterSession {
    #count = 0;
    readonly events = {
      ADD: () => {},
      RESET: () => {}
    };

    read() {
      return this.#count;
    }
  }

  class CounterConfig {
    #offset = 0;

    create() {
      return new CounterSession();
    }

    projectModel(snapshot: { context: { count: number } }) {
      return snapshot.context.count + this.#offset;
    }
  }

  const sut = createSut(counter, new CounterConfig());
  await expect(
    testPaths(counter, { fromEvents: [{ type: 'ADD', amount: 1 }], sut })
  ).rejects.toMatchObject({
    cause: expect.objectContaining({
      sut: { model: 1, observed: 0 }
    })
  });
});

it('passes a handler’s result to `accepted`', async () => {
  const accepted = vi.fn((result: unknown) => result === 'ok');
  const sutReplying = (reply: string) =>
    createSut(counter, {
      create: () => ({
        events: { ADD: () => reply, RESET: async () => reply }
      }),
      accepted
    });
  const fromEvents = [{ type: 'ADD', amount: 1 }, { type: 'RESET' }] as const;

  await testPaths(counter, { fromEvents, sut: sutReplying('ok') });
  expect(accepted.mock.calls).toEqual([
    ['ok', { type: 'ADD', amount: 1 }],
    ['ok', { type: 'RESET' }]
  ]);
  await expect(
    testPaths(counter, { fromEvents, sut: sutReplying('refused') })
  ).rejects.toThrow(/ADD/);
});

it('lets the SUT lag as `agreement` allows', async () => {
  const sutWith = (agreement: 'every-step' | { within: number }) =>
    createSut(counter, {
      create: () => {
        let count = 0;
        let shown = 0;
        return {
          events: {
            ADD: ({ amount }) => {
              shown = count;
              count += amount;
            },
            RESET: () => {
              count = 0;
              shown = 0;
            }
          },
          read: () => shown
        };
      },
      projectModel: (snapshot) => snapshot.context.count,
      agreement
    });
  const fromEvents = [{ type: 'ADD', amount: 1 }, { type: 'RESET' }] as const;

  await testPaths(counter, { fromEvents, sut: sutWith({ within: 1 }) });
  await expect(
    testPaths(counter, { fromEvents, sut: sutWith('every-step') })
  ).rejects.toThrow(/diverged/);
});

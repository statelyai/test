import * as fc from 'fast-check';
import { createAsyncLogic, createMachine, setup, types } from 'xstate';
import {
  ModelTestFailureError,
  formatTestCoverage,
  propertyTest,
  replayTest
} from '../src/index.ts';

/** A cart that pays through an invoked `pay` actor. */
const payingCart = setup({
  schemas: {
    context: types<{ items: number; lastError: string | null }>(),
    events: { ADD: types<{}>(), CHECKOUT: types<{}>() }
  },
  actors: { pay: createAsyncLogic({ run: async () => ({}) }) }
}).createMachine({
  id: 'cart',
  context: { items: 0, lastError: null },
  initial: 'shopping',
  states: {
    shopping: {
      on: {
        ADD: ({ context }) => ({
          context: { ...context, items: context.items + 1 }
        }),
        CHECKOUT: ({ context }) =>
          context.items ? { target: 'paying' } : undefined
      }
    },
    paying: {
      invoke: {
        src: 'pay',
        onDone: { target: 'done' },
        onError: ({ context, event }) => ({
          target: 'shopping',
          context: { ...context, lastError: String(event.error) }
        })
      }
    },
    done: { type: 'final' }
  }
});

const whileShopping = ({
  snapshot
}: {
  snapshot: { matches: (value: 'shopping') => boolean };
}) => snapshot.matches('shopping');

const cartOptions = {
  seed: 1,
  numRuns: 50,
  events: {
    ADD: { generate: fc.constant({}), when: whileShopping },
    CHECKOUT: { generate: fc.constant({}), when: whileShopping }
  },
  mode: 'executed' as const,
  outcomes: {
    pay: fc.oneof(
      fc.constant({ ok: true as const, output: {} }),
      fc.constant({ ok: false as const, error: 'declined' })
    )
  }
};

const paymentSettles = {
  type: 'respond' as const,
  id: 'payment-settles',
  trigger: ({
    snapshot
  }: {
    snapshot: { matches: (v: 'paying') => boolean };
  }) => snapshot.matches('paying'),
  response: ({
    snapshot
  }: {
    snapshot: { matches: (v: 'paying') => boolean };
  }) => !snapshot.matches('paying')
};

async function catchFailure(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    return error as ModelTestFailureError;
  }
  throw new Error('Expected the campaign to fail');
}

describe('drain', () => {
  it('delivers a pending outcome before deciding an unbounded respond', async () => {
    const { coverage } = await propertyTest(payingCart, {
      ...cartOptions,
      temporal: [paymentSettles]
    });
    expect(coverage.temporal.counts['payment-settles']).toMatchObject({
      satisfied: 50,
      failed: 0,
      inconclusive: 0
    });
    expect(coverage.exploration.drainSteps).toBeGreaterThan(0);
    expect(formatTestCoverage(coverage)).toMatch(
      /drain: \d+ step\(s\) added after generated input/
    );
  });

  it('leaves the run inconclusive when draining is off', async () => {
    const { coverage } = await propertyTest(payingCart, {
      ...cartOptions,
      drain: false,
      temporal: [paymentSettles]
    });
    expect(coverage.temporal.counts['payment-settles'].failed).toBe(0);
    expect(
      coverage.temporal.counts['payment-settles'].inconclusive
    ).toBeGreaterThan(0);
    expect(coverage.exploration.drainSteps).toBe(0);
  });

  it('fails as stuck, with a hint, when only new input could satisfy eventually', async () => {
    const failure = await catchFailure(() =>
      propertyTest(payingCart, {
        ...cartOptions,
        temporal: [
          {
            type: 'eventually',
            id: 'checks-out',
            predicate: ({ snapshot }) => snapshot.matches('done')
          }
        ]
      })
    );
    expect(failure.summary).toBe(
      'Temporal property "checks-out" failed: stuck, the run went quiet while waiting for the predicate to hold. If only new input can make it hold, use `sometimes` or `reachable`'
    );
    expect(failure.fixture?.temporalFailure?.verdict).toBe('stuck');
  });

  it('advances the simulated clock to a due delay', async () => {
    const retrying = createMachine({
      id: 'retry',
      schemas: { events: { FAIL: types<{}>() } },
      initial: 'idle',
      states: {
        idle: { on: { FAIL: { target: 'waiting' } } },
        waiting: { after: { 3000: { target: 'idle' } } }
      }
    });
    const { coverage } = await propertyTest(retrying, {
      seed: 1,
      numRuns: 20,
      mode: 'executed',
      events: {
        FAIL: {
          generate: fc.constant({}),
          when: ({ snapshot }) => snapshot.matches('idle')
        }
      },
      temporal: [
        {
          type: 'respond',
          id: 'retries',
          trigger: ({ snapshot }) => snapshot.matches('waiting'),
          response: ({ snapshot }) => snapshot.matches('idle')
        }
      ]
    });
    expect(coverage.temporal.counts.retries.failed).toBe(0);
    expect(coverage.temporal.counts.retries.inconclusive).toBe(0);
  });

  it('records drain steps in the trace and fixture, and replays them', async () => {
    // Declining payments never reach `done`, and the drain shows it.
    const failure = await catchFailure(() =>
      propertyTest(payingCart, {
        ...cartOptions,
        // Two commands leave no room for a generated outcome after checkout.
        maxCommands: 2,
        outcomes: {
          pay: fc.constant({ ok: false as const, error: 'declined' })
        },
        temporal: [
          {
            type: 'respond',
            id: 'checkout-completes',
            trigger: ({ snapshot }) => snapshot.matches('paying'),
            response: ({ snapshot }) => snapshot.matches('done')
          }
        ]
      })
    );
    expect(failure.message).toContain('drain outcome pay');
    expect(failure.fixture?.timeline.at(-1)?.command).toMatchObject({
      type: 'outcome',
      drain: true
    });
    const replayed = await catchFailure(() =>
      replayTest(payingCart, failure.fixture!, {
        temporal: [
          {
            type: 'respond',
            id: 'checkout-completes',
            trigger: ({ snapshot }) => snapshot.matches('paying'),
            response: ({ snapshot }) => snapshot.matches('done')
          }
        ]
      })
    );
    expect(replayed.summary).toBe(failure.summary);
  });
});

describe('drain with pending work', () => {
  it('fires a due timeout while a real actor is still pending', async () => {
    const request = setup({
      schemas: { events: { START: types<{}>() } },
      actors: {
        hang: createAsyncLogic({ run: () => new Promise<never>(() => {}) })
      }
    }).createMachine({
      id: 'request',
      initial: 'idle',
      states: {
        idle: { on: { START: { target: 'loading' } } },
        loading: {
          invoke: { src: 'hang' },
          after: { 1000: { target: 'timedOut' } }
        },
        timedOut: {}
      }
    });
    const { coverage } = await propertyTest(request, {
      seed: 1,
      numRuns: 10,
      mode: 'executed',
      events: {
        START: {
          generate: fc.constant({}),
          when: ({ snapshot }) => snapshot.matches('idle')
        }
      },
      temporal: [
        {
          type: 'respond',
          id: 'times-out',
          trigger: ({ snapshot }) => snapshot.matches('loading'),
          response: ({ snapshot }) => snapshot.matches('timedOut')
        }
      ]
    });
    expect(coverage.temporal.counts['times-out']).toMatchObject({
      failed: 0,
      inconclusive: 0
    });
  });
});

describe('time bounds', () => {
  const slow = createMachine({
    id: 'toast',
    schemas: { events: { SAVE: types<{}>() } },
    initial: 'idle',
    states: {
      idle: { on: { SAVE: { target: 'toast' } } },
      toast: { after: { 3000: { target: 'idle' } } }
    }
  });
  const clears = (ms: number) => ({
    type: 'respond' as const,
    id: 'toast-clears',
    within: { ms },
    trigger: ({
      snapshot
    }: {
      snapshot: { matches: (v: 'toast') => boolean };
    }) => snapshot.matches('toast'),
    response: ({
      snapshot
    }: {
      snapshot: { matches: (v: 'toast') => boolean };
    }) => !snapshot.matches('toast')
  });

  it('passes when the response lands inside the bound', async () => {
    const { coverage } = await propertyTest(slow, {
      seed: 1,
      numRuns: 20,
      mode: 'executed',
      events: {
        SAVE: {
          generate: fc.constant({}),
          when: ({ snapshot }) => snapshot.matches('idle')
        }
      },
      temporal: [clears(5000)]
    });
    expect(coverage.temporal.counts['toast-clears'].failed).toBe(0);
  });

  it('fails a response that arrives after the bound', async () => {
    const failure = await catchFailure(() =>
      propertyTest(slow, {
        seed: 1,
        numRuns: 20,
        mode: 'executed',
        events: {
          SAVE: {
            generate: fc.constant({}),
            when: ({ snapshot }) => snapshot.matches('idle')
          }
        },
        temporal: [clears(1000)]
      })
    );
    expect(failure.summary).toBe('Temporal property "toast-clears" failed');
    expect(failure.fixture?.temporalFailure).toMatchObject({
      within: { ms: 1000 },
      verdict: 'violated'
    });
  });

  it('judges a response by when its timer fired, not by the end of a long advance', async () => {
    const { coverage } = await propertyTest(slow, {
      seed: 1,
      numRuns: 20,
      mode: 'executed',
      drain: false,
      events: {
        SAVE: {
          generate: fc.constant({}),
          when: ({ snapshot }) => snapshot.matches('idle')
        }
      },
      commands: { advance: fc.constant(6000) },
      temporal: [clears(5000)]
    });
    expect(coverage.temporal.counts['toast-clears'].failed).toBe(0);
    expect(coverage.temporal.counts['toast-clears'].satisfied).toBeGreaterThan(
      0
    );
  });

  it('counts pure-mode advance commands as elapsed time', async () => {
    const seen: number[] = [];
    await propertyTest(slow, {
      seed: 1,
      numRuns: 5,
      maxCommands: 3,
      events: {
        SAVE: {
          generate: fc.constant({}),
          when: ({ snapshot }) => snapshot.matches('idle')
        }
      },
      commands: { advance: fc.constant(250) },
      invariant: ({ elapsed }) => {
        seen.push(elapsed);
      }
    });
    expect(seen.every((ms) => ms % 250 === 0)).toBe(true);
    expect(Math.max(...seen)).toBeGreaterThan(0);
  });

  it('does not warn about vacuous time bounds', async () => {
    const { coverage } = await propertyTest(slow, {
      seed: 1,
      numRuns: 5,
      maxCommands: 2,
      mode: 'executed',
      events: {
        SAVE: {
          generate: fc.constant({}),
          when: ({ snapshot }) => snapshot.matches('idle')
        }
      },
      temporal: [clears(60_000)]
    });
    expect(coverage.temporal.warnings).toEqual([]);
  });
});

/** A counter whose SUT applies increments one step late. */
const counter = createMachine({
  id: 'counter',
  schemas: {
    context: types<{ count: number }>(),
    events: { INC: types<{}>(), NOOP: types<{}>() }
  },
  context: { count: 0 },
  on: {
    INC: ({ context }) => ({ context: { count: context.count + 1 } }),
    NOOP: {}
  }
});

/**
 * A counter SUT whose reads show the count as of the previous read: always
 * one step behind. `'forever'` never shows increments at all.
 */
function laggingSut(lag: 'one-read' | 'forever') {
  return {
    create: () => {
      let count = 0;
      let shown = 0;
      return {
        send: (event: { type: string }) => {
          if (event.type === 'INC' && lag === 'one-read') count++;
        },
        read: () => {
          const stale = shown;
          shown = count;
          return stale;
        }
      };
    },
    projectModel: (snapshot: { context: { count: number } }) =>
      snapshot.context.count
  };
}

describe('SUT observation', () => {
  it('passes the observation to temporal predicates', async () => {
    const observed: unknown[] = [];
    await propertyTest(counter, {
      seed: 1,
      numRuns: 3,
      maxCommands: 3,
      events: { INC: fc.constant({}) },
      sut: {
        create: () => {
          let count = 0;
          return {
            send: () => {
              count++;
            },
            read: () => ({ count })
          };
        }
      },
      temporal: [
        {
          type: 'always',
          id: 'reads',
          predicate: ({ observation }) => {
            observed.push(observation);
            return true;
          }
        }
      ]
    });
    expect(observed).toContainEqual({ count: 0 });
    expect(observed).toContainEqual({ count: 1 });
  });

  it('fails on the first lagging step by default', async () => {
    const failure = await catchFailure(() =>
      propertyTest(counter, {
        seed: 1,
        events: { INC: fc.constant({}), NOOP: fc.constant({}) },
        sut: laggingSut('one-read')
      })
    );
    expect(failure.summary).toBe('Property observation diverged');
  });

  it('lets the SUT lag within the agreement bound', async () => {
    const { coverage } = await propertyTest(counter, {
      seed: 1,
      events: { INC: fc.constant({}), NOOP: fc.constant({}) },
      sut: { ...laggingSut('one-read'), agreement: { within: 2 } }
    });
    // A run that ends on INC re-reads the SUT while draining.
    expect(coverage.exploration.drainSteps).toBeGreaterThan(0);
  });

  it('shows the drain re-read to temporal properties', async () => {
    const { coverage } = await propertyTest(counter, {
      seed: 1,
      events: { INC: fc.constant({}), NOOP: fc.constant({}) },
      sut: { ...laggingSut('one-read'), agreement: { within: 2 } },
      temporal: [
        {
          type: 'respond',
          id: 'catches-up',
          trigger: ({ snapshot, observation }) =>
            observation !== snapshot.context.count,
          response: ({ snapshot, observation }) =>
            observation === snapshot.context.count
        }
      ]
    });
    expect(coverage.temporal.counts['catches-up'].failed).toBe(0);
    expect(coverage.temporal.counts['catches-up'].inconclusive).toBe(0);
  });

  it('fails a SUT that never converges', async () => {
    const failure = await catchFailure(() =>
      propertyTest(counter, {
        seed: 1,
        events: { INC: fc.constant({}), NOOP: fc.constant({}) },
        sut: { ...laggingSut('forever'), agreement: { within: 2 } }
      })
    );
    expect(failure.summary).toMatch(
      /^Property observation diverged: the SUT (matched none of the model's states from the last 2 steps|still differed)/
    );
  });
});

describe('monitor machines', () => {
  const shop = createMachine({
    id: 'shop',
    schemas: {
      events: { PAY: types<{}>(), SHIP: types<{}>(), RESET: types<{}>() }
    },
    initial: 'cart',
    states: {
      cart: { on: { PAY: { target: 'paid' }, SHIP: { target: 'shipped' } } },
      paid: { on: { SHIP: { target: 'shipped' } } },
      shipped: { on: { RESET: { target: 'cart' } } }
    }
  });

  // "Shipped never happens before paid" (Dwyer's precedence pattern).
  const paidBeforeShipped = createMachine({
    id: 'paidBeforeShipped',
    schemas: { events: { 'test.step': types<{ snapshot: any }>() } },
    initial: 'unpaid',
    states: {
      unpaid: {
        on: {
          'test.step': ({ event }) =>
            event.snapshot.matches('shipped')
              ? { target: 'bad' }
              : event.snapshot.matches('paid')
                ? { target: 'paid' }
                : undefined
        }
      },
      paid: {},
      bad: { tags: ['violation'] }
    }
  });

  it('fails when the monitor enters a violation state', async () => {
    const failure = await catchFailure(() =>
      propertyTest(shop, {
        seed: 1,
        events: { PAY: fc.constant({}), SHIP: fc.constant({}) },
        temporal: [
          {
            type: 'monitor',
            id: 'paid-before-shipped',
            machine: paidBeforeShipped
          }
        ]
      })
    );
    expect(failure.summary).toBe(
      'Temporal property "paid-before-shipped" failed'
    );
    expect(failure.trace.steps.map((step) => step.event.type)).toEqual([
      'SHIP'
    ]);
  });

  it('fails as stuck when a run ends in a hot state', async () => {
    // After PAY, shipping is owed.
    const shipsAfterPay = createMachine({
      id: 'shipsAfterPay',
      schemas: { events: { 'test.step': types<{ snapshot: any }>() } },
      initial: 'idle',
      states: {
        idle: {
          on: {
            'test.step': ({ event }) =>
              event.snapshot.matches('paid') ? { target: 'owed' } : undefined
          }
        },
        owed: {
          tags: ['hot'],
          on: {
            'test.step': ({ event }) =>
              event.snapshot.matches('shipped') ? { target: 'idle' } : undefined
          }
        }
      }
    });
    const failure = await catchFailure(() =>
      propertyTest(shop, {
        seed: 1,
        events: { PAY: fc.constant({}) },
        temporal: [
          { type: 'monitor', id: 'ships-after-pay', machine: shipsAfterPay }
        ]
      })
    );
    expect(failure.summary).toBe(
      'Temporal property "ships-after-pay" failed: stuck, the run went quiet while waiting for the monitor to leave its hot state'
    );

    const { coverage } = await propertyTest(shop, {
      seed: 1,
      numRuns: 20,
      events: { PAY: fc.constant({}), SHIP: fc.constant({}) },
      temporal: [
        { type: 'monitor', id: 'ships-after-pay', machine: shipsAfterPay }
      ]
    }).catch((error: ModelTestFailureError) => ({
      coverage: error.coverage!
    }));
    expect(
      coverage.temporal.counts['ships-after-pay'].satisfied
    ).toBeGreaterThan(0);
  });
});

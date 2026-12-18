import { createAsyncLogic, createMachine, setup, types } from 'xstate';
import { checkModel } from '../src/index.ts';
import { checkModel as checkModelFromPaths } from '../src/paths.ts';

const cart = setup({
  schemas: {
    context: types<{ items: number }>(),
    events: { ADD: types<{}>(), CHECKOUT: types<{}>() }
  },
  actors: { pay: createAsyncLogic({ run: async () => ({}) }) }
}).createMachine({
  id: 'cart',
  context: { items: 0 },
  initial: 'shopping',
  states: {
    shopping: {
      on: {
        ADD: ({ context }) =>
          context.items < 2
            ? { context: { items: context.items + 1 } }
            : undefined,
        CHECKOUT: ({ context }) =>
          context.items ? { target: 'paying' } : undefined
      }
    },
    paying: {
      invoke: {
        src: 'pay',
        onDone: { target: 'done' },
        onError: { target: 'shopping' }
      }
    },
    done: { type: 'final' }
  }
});

describe('checkModel()', () => {
  it('is exported from both entry points', () => {
    expect(checkModelFromPaths).toBe(checkModel);
  });

  it('proves that payment always settles, under environment fairness', async () => {
    const result = await checkModel(cart, {
      temporal: [
        {
          type: 'respond',
          id: 'payment-settles',
          trigger: ({ snapshot }) => snapshot.matches('paying'),
          response: ({ snapshot }) => !snapshot.matches('paying')
        }
      ]
    });
    expect(result.violations).toEqual([]);
    expect(result.holds).toEqual(['payment-settles']);
    expect(result.truncated).toBe(false);
    expect(result.states).toBe(7);
  });

  it('reports an idle counterexample when only input could satisfy eventually', async () => {
    const result = await checkModel(cart, {
      temporal: [
        {
          type: 'eventually',
          id: 'checks-out',
          predicate: ({ snapshot }) => snapshot.matches('done')
        }
      ]
    });
    expect(result.violations).toEqual([
      {
        id: 'checks-out',
        type: 'eventually',
        message:
          'eventually "checks-out" can wait forever: from the initial state, nothing but new input could satisfy it',
        counterexample: { prefix: [], idle: true }
      }
    ]);
  });

  it('finds a fair cycle', async () => {
    // A retry loop that the environment can repeat forever.
    const retrying = createMachine({
      id: 'retry',
      schemas: { events: { GO: types<{}>() } },
      initial: 'idle',
      states: {
        idle: { on: { GO: { target: 'trying' } } },
        trying: { after: { 100: { target: 'backoff' } } },
        backoff: { after: { 1000: { target: 'trying' } } }
      }
    });
    const result = await checkModel(retrying, {
      temporal: [
        {
          type: 'respond',
          id: 'gives-up',
          trigger: ({ snapshot }) => snapshot.matches('trying'),
          response: ({ snapshot }) => snapshot.matches('idle')
        }
      ]
    });
    expect(result.violations[0].counterexample).toEqual({
      prefix: [{ type: 'GO' }],
      cycle: [
        expect.objectContaining({ type: 'xstate.after', delay: 100 }),
        expect.objectContaining({ type: 'xstate.after', delay: 1000 })
      ]
    });
    expect(result.violations[0].message).toBe(
      'respond "gives-up" can wait forever: after GO, the run can repeat xstate.after, xstate.after without satisfying it'
    );
  });

  it('treats a pending result as able to stall without fairness', async () => {
    const result = await checkModel(cart, {
      fairness: 'none',
      temporal: [
        {
          type: 'respond',
          id: 'payment-settles',
          trigger: ({ snapshot }) => snapshot.matches('paying'),
          response: ({ snapshot }) => !snapshot.matches('paying')
        }
      ]
    });
    expect(result.violations[0].counterexample).toMatchObject({
      prefix: [{ type: 'ADD' }, { type: 'CHECKOUT' }],
      idle: true
    });
  });

  it('gives the shortest path to an always violation', async () => {
    const result = await checkModel(cart, {
      temporal: [
        {
          type: 'always',
          id: 'at-most-one',
          predicate: ({ snapshot }) => snapshot.context.items <= 1
        },
        {
          type: 'never',
          id: 'never-done',
          predicate: ({ snapshot }) => snapshot.matches('done')
        },
        {
          type: 'sometimes',
          id: 'can-finish',
          predicate: ({ snapshot }) => snapshot.matches('done')
        }
      ]
    });
    expect(result.holds).toEqual(['can-finish']);
    expect(
      result.violations.map(({ id, counterexample }) => [
        id,
        counterexample.prefix.map((event) => event.type)
      ])
    ).toEqual([
      ['at-most-one', ['ADD', 'ADD']],
      ['never-done', ['ADD', 'CHECKOUT', 'xstate.done.actor']]
    ]);
  });

  it('reports a broken `hold` in until as a safety violation', async () => {
    const result = await checkModel(cart, {
      temporal: [
        {
          type: 'until',
          id: 'empty-until-paying',
          hold: ({ snapshot }) => snapshot.context.items === 0,
          until: ({ snapshot }) => snapshot.matches('paying')
        }
      ]
    });
    expect(result.violations[0]).toMatchObject({
      message: 'until "empty-until-paying" stops holding before `until` holds',
      counterexample: { prefix: [{ type: 'ADD' }] }
    });
  });

  it('cuts an infinite graph off at maxStates without false idle claims', async () => {
    const counter = createMachine({
      id: 'counter',
      schemas: {
        context: types<{ count: number }>(),
        events: { INC: types<{}>() }
      },
      context: { count: 0 },
      on: { INC: ({ context }) => ({ context: { count: context.count + 1 } }) }
    });
    const result = await checkModel(counter, {
      maxStates: 20,
      temporal: [
        {
          type: 'always',
          id: 'non-negative',
          predicate: ({ snapshot }) => snapshot.context.count >= 0
        },
        {
          type: 'eventually',
          id: 'reaches-five',
          predicate: ({ snapshot }) => snapshot.context.count === 5
        }
      ]
    });
    expect(result.truncated).toBe(true);
    expect(result.states).toBe(20);
    expect(result.holds).toEqual(['non-negative']);
    // The user may stop incrementing: idle at the start.
    expect(result.violations[0].counterexample).toEqual({
      prefix: [],
      idle: true
    });
  });

  it('sends case events that only a wildcard handler accepts', async () => {
    const payments = createMachine({
      id: 'payments',
      schemas: { events: { 'payment.*': types<{ failed?: boolean }>() } },
      initial: 'idle',
      states: {
        idle: {
          on: {
            'payment.*': ({ event }) =>
              event.failed ? { target: 'invalid' } : { target: 'paid' }
          }
        },
        paid: {},
        invalid: {}
      }
    });
    const result = await checkModel(payments, {
      cases: { 'payment.declined': [{ failed: true }] } as never,
      temporal: [
        {
          type: 'never',
          id: 'never-invalid',
          predicate: ({ snapshot }) => snapshot.matches('invalid')
        }
      ]
    });
    expect(result.violations[0]?.counterexample.prefix).toEqual([
      { type: 'payment.declined', failed: true }
    ]);
  });

  it('offers only the timer due first', async () => {
    const waiting = createMachine({
      id: 'waiting',
      initial: 'waiting',
      states: {
        waiting: {
          after: { 100: { target: 'ready' }, 200: { target: 'failed' } }
        },
        ready: {},
        failed: {}
      }
    });
    const result = await checkModel(waiting, {
      temporal: [
        {
          type: 'never',
          id: 'never-failed',
          predicate: ({ snapshot }) => snapshot.matches('failed')
        }
      ]
    });
    expect(result.holds).toEqual(['never-failed']);
  });

  it('does not count different timers as one fairness obligation', async () => {
    // TOGGLE leaves each state before its timer fires, so neither timer
    // stays enabled: toggling forever is a fair run that never finishes.
    const toggling = createMachine({
      id: 'toggling',
      schemas: { events: { TOGGLE: types<{}>() } },
      initial: 'a',
      states: {
        a: {
          on: { TOGGLE: { target: 'b' } },
          after: { 100: { target: 'done' } }
        },
        b: {
          on: { TOGGLE: { target: 'a' } },
          after: { 100: { target: 'done' } }
        },
        done: {}
      }
    });
    const result = await checkModel(toggling, {
      temporal: [
        {
          type: 'eventually',
          id: 'finishes',
          predicate: ({ snapshot }) => snapshot.matches('done')
        }
      ]
    });
    expect(result.violations[0]?.counterexample).toMatchObject({
      prefix: [],
      cycle: [{ type: 'TOGGLE' }, { type: 'TOGGLE' }]
    });
  });

  it('skips bounded and monitor properties', async () => {
    const result = await checkModel(cart, {
      temporal: [
        {
          type: 'eventually',
          id: 'bounded',
          within: 3,
          predicate: () => true
        },
        {
          type: 'monitor',
          id: 'watcher',
          machine: createMachine({})
        }
      ]
    });
    expect(result.skipped).toEqual([
      { id: 'bounded', reason: 'bounded properties are checked by runs' },
      { id: 'watcher', reason: 'monitor properties are checked by runs' }
    ]);
  });
});

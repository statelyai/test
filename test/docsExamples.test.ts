/**
 * Runs the code examples in `README.md` and `docs/`. Each `it` is named after
 * the section its snippet comes from, so a failure here points at the section
 * that went stale.
 */
import * as Schema from 'effect/Schema';
import * as fc from 'fast-check';
import {
  createAsyncLogic,
  createMachine,
  initialTransition,
  setup,
  transition,
  types,
  type SnapshotFrom
} from 'xstate';
import {
  describeTestSuite as describeTestSuiteFromGraph,
  parseTestSuite as parseTestSuiteFromGraph
} from '../src/engine/index.ts';
import * as z from 'zod';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it as vitestIt } from 'vitest';
import {
  ModelTestFailureError,
  ReplayNotReproducedError,
  TestCampaignError,
  assertTestCoverage,
  checkLinearizable,
  checkModel,
  createSut,
  eventsFromSchemas,
  formatTestCoverage,
  formatTestCoverageHTML,
  formatTestCoverageJUnit,
  generateTestSuite,
  getCurrentScheduler,
  mergeEventGenerators,
  pick,
  propertyTest,
  replayTest,
  runParallelPropertyCommands,
  testSuiteToJSON,
  testCoverageToJSON,
  testPaths,
  withScheduledSut,
  withTiming,
  type TestFixture,
  type TestTimedCall
} from '../src/index.ts';
import { getShortestPaths } from 'xstate/graph';
import { fromEffectSchemas } from '../src/effect-schema.ts';
import { createPlaywrightSut } from '../src/playwright.ts';
import { it as modelIt, withModelTests } from '../src/vitest.ts';
import { testPaths as testPathsWithoutFastCheck } from '../src/paths.ts';
import { FakePage, FakeTestInfo } from './fakePage.ts';

// ---------------------------------------------------------------- Quick start

const cartMachine = createMachine({
  id: 'cart',
  schemas: {
    context: types<{ items: Record<string, number> }>(),
    events: {
      ADD: types<{ sku: string }>(),
      REMOVE: types<{ sku: string }>(),
      CHECKOUT: types<{}>()
    }
  },
  context: { items: {} },
  initial: 'shopping',
  states: {
    shopping: {
      on: {
        ADD: ({ context, event }) => ({
          context: {
            items: {
              ...context.items,
              [event.sku]: (context.items[event.sku] ?? 0) + 1
            }
          }
        }),
        REMOVE: ({ context, event }) => {
          const { [event.sku]: _removed, ...items } = context.items;
          return { context: { items } };
        },
        CHECKOUT: ({ context }) =>
          Object.keys(context.items).length
            ? { target: 'checkedOut' }
            : undefined
      }
    },
    checkedOut: { type: 'final' }
  }
});

function createCart({ buggy = false } = {}) {
  const items: Record<string, number> = {};
  return {
    add: (sku: string) => {
      items[sku] = (items[sku] ?? 0) + 1;
    },
    remove: (sku: string) => {
      if (buggy && sku in items) {
        items[sku] = 0;
        return;
      }
      delete items[sku];
    },
    items: () => ({ ...items })
  };
}

const sku = fc.constantFrom('apple', 'pear');
const events = {
  ADD: fc.record({ sku }),
  REMOVE: fc.record({ sku }),
  CHECKOUT: fc.constant({})
};

function createCartSut({ buggy = false } = {}) {
  return createSut(cartMachine, {
    create: () => {
      const cart = createCart({ buggy });
      return {
        events: {
          ADD: ({ sku }) => cart.add(sku),
          REMOVE: ({ sku }) => cart.remove(sku),
          CHECKOUT: () => {} // Checkout leaves the cart's items unchanged.
        },
        read: () => cart.items()
      };
    },
    projectModel: (snapshot) => snapshot.context.items
  });
}

const cartSut = createCartSut();

/** The dimension lines of a formatted report, as pasted in the docs. */
function dimensionLines(report: string): string[] {
  return report.split('\n').filter((line) => / covered \(/.test(line));
}

describe('README: Example', () => {
  class Cart {
    items: Record<string, number> = {};
    add(sku: string) {
      this.items[sku] = (this.items[sku] ?? 0) + 1;
    }
    remove(sku: string) {
      if (this.items[sku]) this.items[sku]--;
    }
  }
  const readmeMachine = createMachine({
    schemas: {
      context: types<{ items: Record<string, number> }>(),
      events: {
        ADD: types<{ sku: string }>(),
        REMOVE: types<{ sku: string }>()
      }
    },
    context: { items: {} },
    on: {
      ADD: ({ context, event }) => {
        const quantity = (context.items[event.sku] ?? 0) + 1;
        return {
          context: { items: { ...context.items, [event.sku]: quantity } }
        };
      },
      REMOVE: ({ context, event }) => {
        const { [event.sku]: quantity = 0, ...items } = context.items;
        if (quantity > 1) items[event.sku] = quantity - 1;
        return { context: { items } };
      }
    }
  });
  const sku = fc.constantFrom('apple', 'pear');

  const run = (createCart: () => Cart) =>
    propertyTest(readmeMachine, {
      seed: 1,
      events: { ADD: fc.record({ sku }), REMOVE: fc.record({ sku }) },
      sut: {
        create: () => {
          const cart = createCart();
          return {
            send: (event) =>
              event.type === 'ADD' ? cart.add(event.sku) : cart.remove(event.sku),
            read: () => ({ ...cart.items })
          };
        },
        projectModel: (snapshot) => snapshot.context.items
      }
    });

  it('shrinks the zero-quantity bug to ADD, REMOVE', async () => {
    const failure = await run(() => new Cart()).catch(
      (error: unknown) => error
    );

    expect(failure).toBeInstanceOf(ModelTestFailureError);
    expect((failure as Error).message).toContain(
      `1. generator ADD {"sku":"pear"} -> {"value":{},"context":{"items":{"pear":1}}}
2. generator REMOVE {"sku":"pear"} -> {"value":{},"context":{"items":{}}}
   sut diverged
     model:    {}
     observed: {"pear":0}`
    );
  });

  it('passes once removing the last item deletes it', async () => {
    class FixedCart extends Cart {
      override remove(sku: string) {
        super.remove(sku);
        if (this.items[sku] === 0) delete this.items[sku];
      }
    }

    await run(() => new FixedCart());
  });
});

describe('docs: Quick start', () => {
  it('Generate random sequences with propertyTest()', async () => {
    const { coverage } = await propertyTest(cartMachine, {
      seed: 1,
      numRuns: 100,
      events,
      sut: cartSut
    });
    const report = formatTestCoverage(coverage);

    expect(dimensionLines(report).slice(0, 6)).toEqual([
      'states: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown',
      'stateNodes: 3/3 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown',
      'configurations: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown',
      'statuses: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown',
      'eventTypes: 4/4 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown',
      'transitions: 3/3 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown'
    ]);
    expect(report).toContain(
      '  - ADD / default: 154 generated, 115 applicable, 115 executed, 39 ignored\n' +
        '  - CHECKOUT / default: 170 generated, 126 applicable, 126 executed, 44 ignored\n' +
        '  - REMOVE / default: 147 generated, 112 applicable, 112 executed, 35 ignored'
    );
  });

  it('Walk the state graph with testPaths()', async () => {
    const { coverage, results } = await testPaths(cartMachine, {
      pathGenerator: 'simple',
      events,
      sut: cartSut,
      stopWhen: (snapshot) =>
        Object.values(snapshot.context.items).some((qty) => qty >= 2)
    });

    expect(results).toHaveLength(15);
    expect(dimensionLines(formatTestCoverage(coverage)).slice(0, 6)).toEqual([
      'states: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown',
      'stateNodes: 3/3 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown',
      'configurations: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown',
      'statuses: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown',
      'eventTypes: 4/4 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown',
      'transitions: 3/3 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown'
    ]);

    // The quick start's claim: the default shortest paths never take `REMOVE`.
    const shortest = await testPaths(cartMachine, {
      events,
      sut: cartSut,
      stopWhen: (snapshot) =>
        Object.values(snapshot.context.items).some((qty) => qty >= 2)
    });
    expect(shortest.coverage.eventTypes.uncovered).toEqual(['REMOVE']);
  });

  it('Run tests without fast-check', async () => {
    const { results } = await testPathsWithoutFastCheck(cartMachine, {
      pathGenerator: 'shortest',
      events: { ADD: () => ({ sku: 'apple' }) },
      sut: cartSut,
      stopWhen: (snapshot) =>
        Object.values(snapshot.context.items).some((qty) => qty >= 2)
    });

    expect(results.length).toBeGreaterThan(0);
  });
});

describe('docs: Watch a test run live', () => {
  it('shows the steps of each path to the inspector', async () => {
    let received = 0;
    const { results } = await testPaths(cartMachine, {
      events,
      sut: cartSut,
      stopWhen: (snapshot) =>
        Object.values(snapshot.context.items).some((qty) => qty >= 2),
      inspect: { inspector: () => void received++, stepDelay: 0 }
    });

    expect(results.length).toBeGreaterThan(0);
    expect(received).toBeGreaterThan(results.length);
  });
});

// ------------------------------------------------------------------- Concepts

describe('docs: Concepts', () => {
  it('Events', async () => {
    const seen: string[] = [];
    await propertyTest(cartMachine, {
      seed: 1,
      numRuns: 20,
      events: {
        ADD: [
          { case: 'apple', generate: fc.constant({ sku: 'apple' }) },
          {
            case: 'known-sku',
            generate: fc.constantFrom('apple', 'pear'),
            resolve: ({ generated }) => ({ sku: generated as string }),
            when: ({ snapshot }) =>
              Object.keys(snapshot.context.items).length < 3
          }
        ]
      },
      sut: {
        create: () => ({
          send: (_event, context) => {
            seen.push(`${context.case?.type}.${context.case?.name}`);
          }
        })
      }
    });

    expect(new Set(seen)).toEqual(new Set(['ADD.apple', 'ADD.known-sku']));
  });

  it('Events: testPaths() offers unconfigured event types as bare events', async () => {
    const { coverage } = await testPaths(cartMachine, {
      events: { ADD: fc.record({ sku: fc.constant('apple') }) },
      stopWhen: (snapshot) =>
        Object.values(snapshot.context.items).some((qty) => qty >= 2)
    });
    expect(coverage.eventTypes.covered).toContain('CHECKOUT');
  });

  it('Events: a non-object payload fails the run', async () => {
    await expect(
      propertyTest(cartMachine, {
        seed: 1,
        numRuns: 5,
        events: { ADD: fc.constant('apple') as never }
      })
    ).rejects.toThrow(/ADD/);
  });

  it('The sut option', async () => {
    let created = 0;
    let disposed = 0;
    await propertyTest(cartMachine, {
      seed: 1,
      numRuns: 10,
      events,
      sut: {
        create: () => {
          created++;
          const cart = createCart();
          return {
            send: (event) => {
              if (event.type === 'ADD') {
                cart.add(event.sku);
              }
              if (event.type === 'REMOVE') {
                cart.remove(event.sku);
              }
            },
            read: () => cart.items(),
            dispose: () => {
              disposed++;
            }
          };
        },
        projectModel: (snapshot) => snapshot.context.items
      }
    });

    expect(created).toBe(10);
    expect(disposed).toBe(created);
  });

  it('Oracles: states keys match state values and ids', async () => {
    const hits = new Set<string>();
    await testPaths(cartMachine, {
      // A descriptor rather than a bare arbitrary: `testPaths()` samples bare
      // arbitraries into functions, and a map of functions next to `states`
      // without a `sut` is rejected as a pre-2.0 `TestParam`.
      events: {
        ADD: [{ case: 'apple', generate: fc.constant({ sku: 'apple' }) }]
      },
      stopWhen: (snapshot) =>
        Object.values(snapshot.context.items).some((qty) => qty >= 2),
      states: {
        shopping: () => {
          hits.add('shopping');
        },
        '#cart.checkedOut': () => {
          hits.add('checkedOut');
        }
      }
    });
    expect(hits).toEqual(new Set(['shopping', 'checkedOut']));
  });

  it("Oracles: '*' and meta.test run on a plain machine", async () => {
    const calls: string[] = [];
    const machine = createMachine({
      schemas: {
        meta: types<{
          test: (session: unknown, snapshot: { value: unknown }) => void;
        }>()
      },
      initial: 'idle',
      states: {
        idle: {
          on: { GO: { target: 'done' } },
          meta: {
            test: (session, snapshot) => {
              calls.push(`meta:${String(snapshot.value)}:${typeof session}`);
            }
          }
        },
        done: {}
      }
    });
    await testPaths(machine, {
      states: {
        '*': (snapshot) => {
          calls.push(`*:${String(snapshot.value)}`);
        }
      }
    });
    expect(calls).toContain('meta:idle:undefined');
    expect(calls).toContain('*:done');
  });
});

// -------------------------------------------------------------- How-to guides

const counterMachine = setup({
  schemas: {
    events: {
      INC: z.object({ by: z.number().int().min(1).max(5) }),
      RESET: z.object({})
    }
  }
}).createMachine({
  context: { count: 0 },
  on: {
    INC: ({ context, event }) => ({
      context: { count: context.count + event.by }
    }),
    RESET: () => ({ context: { count: 0 } })
  }
});

const orderMachine = setup({
  schemas: {
    events: { SUBMIT: types<{}>() }
  },
  actors: {
    chargeCard: createAsyncLogic({
      run: async (): Promise<{ id: string }> => {
        throw new Error('the real service must not run in tests');
      }
    })
  }
}).createMachine({
  id: 'order',
  initial: 'idle',
  states: {
    idle: { on: { SUBMIT: { target: 'charging' } } },
    charging: {
      invoke: {
        src: 'chargeCard',
        onDone: { target: 'confirmed' },
        onError: { target: 'declined' }
      },
      after: { 5000: { target: 'timedOut' } }
    },
    confirmed: { type: 'final' },
    declined: { on: { SUBMIT: { target: 'charging' } } },
    timedOut: { on: { SUBMIT: { target: 'charging' } } }
  }
});

describe('docs: How-to guides', () => {
  it('Derive event generators from schemas', async () => {
    const byValues: number[] = [];
    await propertyTest(counterMachine, {
      seed: 1,
      numRuns: 30,
      invariant: ({ snapshot, event }) => {
        expect(snapshot.context.count).toBeGreaterThanOrEqual(0);
        if (event?.type === 'INC') {
          byValues.push(event.by);
        }
      }
    });
    expect(byValues.length).toBeGreaterThan(0);
    expect(
      byValues.every((by) => Number.isInteger(by) && by >= 1 && by <= 5)
    ).toBe(true);

    const merged: number[] = [];
    await propertyTest(counterMachine, {
      seed: 1,
      numRuns: 10,
      deriveEvents: false,
      events: mergeEventGenerators(eventsFromSchemas(counterMachine), {
        INC: fc.record({ by: fc.constant(1) })
      }),
      invariant: ({ event }) => {
        if (event?.type === 'INC') {
          merged.push(event.by);
        }
      }
    });
    expect(new Set(merged)).toEqual(new Set([1]));

    await propertyTest(counterMachine, {
      seed: 1,
      numRuns: 10,
      deriveEvents: false,
      events: fromEffectSchemas({
        INC: Schema.Struct({
          by: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)))
        }),
        RESET: Schema.Struct({})
      }),
      invariant: ({ snapshot }) => {
        expect(snapshot.context.count).toBeGreaterThanOrEqual(0);
      }
    });
  });

  it('Steer invoked services', async () => {
    const fixed = await propertyTest(orderMachine, {
      seed: 1,
      numRuns: 20,
      mode: 'executed',
      actors: {
        chargeCard: createAsyncLogic({ run: async () => ({ id: 'ch_1' }) })
      },
      events: { SUBMIT: fc.constant({}) }
    });
    expect(fixed.coverage.stateNodes.covered).toContain('order.confirmed');

    const generated = await propertyTest(orderMachine, {
      seed: 1,
      numRuns: 50,
      mode: 'executed',
      outcomes: {
        chargeCard: fc.oneof(
          fc.record({
            ok: fc.constant(true as const),
            output: fc.record({ id: fc.string() })
          }),
          fc.record({
            ok: fc.constant(false as const),
            error: fc.constant('declined')
          })
        )
      },
      events: { SUBMIT: fc.constant({}) }
    });
    expect(generated.coverage.stateNodes.covered).toEqual(
      expect.arrayContaining(['order.confirmed', 'order.declined'])
    );

    await expect(
      propertyTest(orderMachine, {
        outcomes: { chargeCard: fc.constant({ ok: true as const, output: 1 }) }
      })
    ).rejects.toThrow("require `mode: 'executed'`");

    const paths = await testPaths(orderMachine, {
      mode: 'executed',
      outcomes: {
        chargeCard: fc.constant({ ok: true as const, output: { id: 'ch_1' } })
      }
    });
    expect(paths.coverage.stateNodes.covered).toEqual(
      expect.arrayContaining([
        'order.confirmed',
        // No `ok: false` outcome is declared, so the error branch is
        // resolved with a synthesized failure.
        'order.declined',
        'order.timedOut'
      ])
    );

    const pure = await testPaths(orderMachine, {
      outcomes: {
        chargeCard: fc.constant({ ok: true as const, output: { id: 'ch_1' } })
      }
    });
    expect(pure.coverage.stateNodes.covered).toEqual(
      expect.arrayContaining(['order.confirmed', 'order.declined'])
    );
  });

  it('Run supplied paths with invoke results', async () => {
    const paths = getShortestPaths(orderMachine, {
      events: [
        { type: 'SUBMIT' },
        {
          type: 'xstate.done.actor',
          actorId: 'order.charging:0',
          output: { id: 'ch_1' }
        }
      ]
    });
    const { coverage } = await testPaths(orderMachine, {
      mode: 'executed',
      paths
    });
    expect(coverage.stateNodes.covered).toContain('order.confirmed');

    const property = await propertyTest(orderMachine, {
      mode: 'executed',
      outcomes: {
        chargeCard: fc.constant({ ok: true as const, output: { id: 'ch_2' } })
      },
      events: { SUBMIT: fc.constant({}) },
      frontiers: paths
    });
    expect(property.coverage.frontiers.uncovered).toEqual([]);
  });

  it('Test delayed transitions', async () => {
    const { coverage } = await propertyTest(orderMachine, {
      seed: 1,
      numRuns: 50,
      mode: 'executed',
      outcomes: {
        chargeCard: fc.constant({ ok: true as const, output: { id: 'ch_1' } })
      },
      events: { SUBMIT: fc.constant({}) },
      commands: { advance: fc.integer({ min: 1_000, max: 10_000 }) }
    });
    expect(coverage.stateNodes.covered).toContain('order.timedOut');

    const paths = await testPaths(orderMachine, { mode: 'executed' });
    expect(paths.coverage.stateNodes.covered).toContain('order.timedOut');
  });

  it('Test a web page with Playwright', async () => {
    const formMachine = createMachine({
      id: 'form',
      schemas: {
        context: types<{ name: string; error: string }>(),
        events: {
          FILL: types<{ value: string }>(),
          NEXT: types<{}>(),
          BACK: types<{}>()
        }
      },
      context: { name: '', error: '' },
      initial: 'name',
      states: {
        name: {
          on: {
            FILL: ({ event }) => ({
              context: { name: event.value, error: '' }
            }),
            NEXT: ({ context }) =>
              context.name
                ? { target: 'review', context: { error: '' } }
                : { context: { error: 'name is required' } }
          }
        },
        review: {
          on: { BACK: () => ({ target: 'name', context: { error: '' } }) }
        }
      }
    });
    const page = new FakeFormPage();

    await propertyTest(formMachine, {
      seed: 1,
      numRuns: 25,
      maxCommands: 8,
      events: {
        FILL: fc.record({
          value: fc.constantFrom('', 'Ada', 'ada@example.com')
        }),
        NEXT: fc.constant({}),
        BACK: fc.constant({})
      },
      sut: createPlaywrightSut(page, {
        reset: async (page) => {
          await page.goto('/');
        },
        events: {
          FILL: (page, event) => page.fill('#field', event.value),
          NEXT: (page) => page.click('#next'),
          BACK: (page) => page.click('#back')
        },
        read: async (page) => ({
          step: await page.locator('#step').textContent(),
          error: await page.locator('#error').textContent()
        }),
        projectModel: (snapshot) => ({
          step: String(snapshot.value),
          error: snapshot.context.error
        })
      })
    });
    expect(page.gotos).toBe(25);
    expect(page.loadStates.every((state) => state === 'load')).toBe(true);
  });

  it('Test a web page with Playwright: mocks per case', async () => {
    const machine = createMachine({
      schemas: { events: { SUBMIT: types<{}>() } },
      on: { SUBMIT: {} }
    });
    const page = new FakeFormPage();
    const read = () => null;
    const projectModel = () => null;

    await propertyTest(machine, {
      seed: 1,
      numRuns: 10,
      events: {
        SUBMIT: [
          { case: 'ok', generate: fc.constant({}) },
          { case: 'error', generate: fc.constant({}) }
        ]
      },
      sut: createPlaywrightSut(page, {
        events: { SUBMIT: (page) => page.click('#submit') },
        mocks: {
          'SUBMIT.ok': (page) =>
            page.route('**/api/submit', (route: FakeRoute) =>
              route.fulfill({ status: 200 })
            ),
          'SUBMIT.error': (page) =>
            page.route('**/api/submit', (route: FakeRoute) =>
              route.fulfill({ status: 500 })
            )
        },
        read,
        projectModel
      })
    });
    expect(page.routes.length).toBeGreaterThan(0);
    // Every route a mock installed was removed again.
    expect(page.installed).toEqual([]);
  });

  it('Gate CI on coverage', async () => {
    const { coverage } = await propertyTest(cartMachine, {
      seed: 1,
      events,
      sut: cartSut
    });
    assertTestCoverage(coverage, { transitions: 1, stateNodes: 1 });

    const until = await propertyTest(cartMachine, {
      seed: 1,
      events,
      sut: cartSut,
      until: { transitions: 1 },
      maxRuns: 500
    });
    expect(until.coverage.exploration.stoppedBecause).toBe('until');

    expect(formatTestCoverage(coverage, { format: 'markdown' })).toContain('|');
    expect(JSON.stringify(testCoverageToJSON(coverage))).toContain(
      '"formatVersion":1'
    );
    expect(formatTestCoverageJUnit(coverage, { suiteName: 'cart' })).toContain(
      '<testcase'
    );
    expect(formatTestCoverageHTML(coverage, { title: 'Cart' })).toContain(
      '<title>Cart</title>'
    );

    const labelled = await propertyTest(cartMachine, {
      seed: 1,
      events,
      invariant: ({ snapshot, classify }) => {
        classify(Object.keys(snapshot.context.items).length >= 2, 'two-skus');
      },
      expectLabels: { 'two-skus': { min: 0.1 } }
    });
    expect(labelled.coverage.labels['two-skus'].share).toBeGreaterThanOrEqual(
      0.1
    );
  });

  it('Replay a failure', async () => {
    let failure!: ModelTestFailureError;
    try {
      await propertyTest(cartMachine, {
        seed: 1,
        events,
        sut: createCartSut({ buggy: true })
      });
    } catch (error) {
      failure = error as ModelTestFailureError;
    }
    expect(failure).toBeInstanceOf(ModelTestFailureError);
    // The failure the docs page pastes: `REMOVE pear` leaves `pear` at zero.
    expect(failure.summary).toBe('Property observation diverged');
    expect(failure.message).toContain(
      [
        '2. generator REMOVE {"sku":"pear"} -> {"value":"shopping","context":{"items":{}}}',
        '   sut diverged',
        '     model:    {}',
        '     observed: {"pear":0}'
      ].join('\n')
    );
    expect(failure.message).toContain(
      'Reproduce: seed 1, path "1:2:1:2:3", replayPath "N:B"'
    );
    // The fixture is JSON-safe: round-trip it the way a committed file would.
    const fixture = JSON.parse(JSON.stringify(failure.fixture)) as TestFixture;

    await expect(
      replayTest(cartMachine, fixture, { sut: createCartSut({ buggy: true }) })
    ).resolves.toBeInstanceOf(ModelTestFailureError);

    // With the bug fixed, the recorded failure no longer reproduces.
    await expect(
      replayTest(cartMachine, fixture, { sut: cartSut })
    ).rejects.toBeInstanceOf(ReplayNotReproducedError);
    await replayTest(cartMachine, fixture, { sut: cartSut, expect: 'pass' });

    await expect(
      propertyTest(cartMachine, {
        events,
        sut: createCartSut({ buggy: true }),
        seed: failure.replay!.seed,
        path: failure.replay!.path,
        replayPath: failure.replay!.replayPath
      })
    ).rejects.toBeInstanceOf(ModelTestFailureError);
  });

  it('Record an offline regression suite', async () => {
    const suite = await generateTestSuite(cartMachine, {
      seed: 1,
      numRuns: 200,
      events,
      sut: cartSut
    });
    const json = testSuiteToJSON(suite);
    const parsed = parseTestSuiteFromGraph(json);

    const registered: string[] = [];
    const bodies: (() => Promise<void> | void)[] = [];
    describeTestSuiteFromGraph(parsed, cartMachine, {
      invariant: () => {},
      sut: cartSut,
      it: (name, fn) => {
        registered.push(name);
        bodies.push(fn);
      },
      describe: (_name, fn) => fn()
    });
    expect(registered).toHaveLength(parsed.fixtures.length);
    for (const body of bodies) {
      await body();
    }
  });

  it('Test concurrency: Delay, reorder and lose calls', async () => {
    const documentMachine = createMachine({
      schemas: {
        context: types<{ latest: number; inFlight: number }>(),
        events: { SAVE: types<{}>(), RESPONSE: types<{}>() }
      },
      context: { latest: 0, inFlight: 0 },
      on: {
        SAVE: ({ context }) => ({
          context: {
            latest: context.latest + 1,
            inFlight: context.inFlight + 1
          }
        }),
        RESPONSE: ({ context }) => ({
          context: { ...context, inFlight: context.inFlight - 1 }
        })
      }
    });
    const run = (seed: number, maxHold?: number) =>
      propertyTest(documentMachine, {
        seed,
        events: {
          SAVE: fc.constant({}),
          RESPONSE: {
            generate: fc.constant({}),
            when: ({ snapshot }) => snapshot.context.inFlight > 0
          }
        },
        sut: withTiming(
          {
            create: ({ timing }) => {
              let stored = 0;
              let edits = 0;
              const requests: TestTimedCall<void>[] = [];
              return {
                send: async (event) => {
                  if (event.type === 'SAVE') {
                    const edit = ++edits;
                    requests.push(
                      timing.call(() => void (stored = edit), 'PUT')
                    );
                  } else {
                    await requests.shift()!.finish();
                  }
                },
                read: () => (requests.length ? 'saving' : stored)
              };
            },
            projectModel: ({ context }) =>
              context.inFlight ? 'saving' : context.latest
          },
          { maxHold }
        )
      });
    for (let seed = 1; seed <= 10; seed++) {
      await expect(run(seed)).rejects.toThrow('Timing of held calls:');
      // Sent straight to the server, requests arrive in order.
      await run(seed, 0);
    }
  });

  it('Test concurrency', async () => {
    // A counter whose writes land out of order under the scheduler.
    await expect(
      propertyTest(counterMachine, {
        seed: 1,
        numRuns: 50,
        scheduler: true,
        deriveEvents: false,
        events: { INC: fc.record({ by: fc.constant(1) }) },
        sut: withScheduledSut({
          create: () => {
            const scheduler = getCurrentScheduler()!;
            let count = 0;
            return {
              send: () => {
                void scheduler
                  .schedule(Promise.resolve(), 'commit')
                  .then(() => {
                    count++;
                  });
              },
              read: () => count
            };
          },
          projectModel: (snapshot) => snapshot.context.count
        })
      })
    ).rejects.toBeInstanceOf(ModelTestFailureError);

    const result = checkLinearizable(
      [
        {
          id: 'a',
          invocation: { type: 'write', value: 1 },
          response: undefined,
          start: 0,
          end: 4
        },
        {
          id: 'b',
          invocation: { type: 'read' },
          response: 1,
          start: 1,
          end: 5
        }
      ],
      {
        initial: 0,
        apply: (state: number, event: { type: string; value?: number }) =>
          event.type === 'write'
            ? { state: event.value!, response: undefined }
            : { state, response: state }
      }
    );
    expect(result.linearizable).toBe(true);
    expect(result.witness?.map((entry) => entry.id)).toEqual(['a', 'b']);

    const parallel = await runParallelPropertyCommands(counterMachine, {
      prefix: [{ type: 'INC', by: 1 }],
      branches: [[{ type: 'INC', by: 1 }], [{ type: 'INC', by: 2 }]],
      sut: {
        create: () => {
          let count = 0;
          return {
            send: async (event) =>
              (count += event.type === 'INC' ? event.by : 0)
          };
        },
        projectModel: (snapshot) => snapshot.context.count
      }
    });
    expect(parallel.linearizable).toBe(true);
  });

  it('Steer exploration', async () => {
    const weighted = await propertyTest(cartMachine, {
      seed: 1,
      numRuns: 20,
      events: {
        ADD: { generate: fc.record({ sku }), weight: 5 },
        REMOVE: fc.record({ sku }),
        CHECKOUT: { generate: fc.constant({}), weight: 0.5 }
      }
    });
    const cases = weighted.coverage.eventCases;
    expect(Object.values(cases).map(({ weight }) => weight)).toEqual(
      expect.arrayContaining([5, 1, 0.5])
    );

    const frontier = await propertyTest(cartMachine, {
      seed: 1,
      events,
      frontiers: {
        paths: getShortestPaths(cartMachine, {
          events: { ADD: [{ sku: 'apple' }], REMOVE: [{ sku: 'apple' }] },
          toState: (snapshot) => Object.keys(snapshot.context.items).length > 0,
          stopWhen: (snapshot) =>
            Object.values(snapshot.context.items).some((qty) => qty >= 2)
        }),
        runsPerFrontier: 50
      }
    });
    expect(frontier.coverage.exploration.frontiers.length).toBeGreaterThan(0);

    const auto = await propertyTest(cartMachine, {
      seed: 1,
      events,
      frontiers: 'auto',
      until: { transitions: 1 },
      maxRuns: 200
    });
    expect(auto.coverage.exploration.stoppedBecause).toBe('until');

    const swarm = await propertyTest(cartMachine, {
      seed: 1,
      numRuns: 20,
      events,
      swarm: true
    });
    expect(swarm.coverage.exploration.swarm?.runs).toBeGreaterThan(0);

    const { coverage } = await propertyTest(cartMachine, {
      seed: 1,
      events,
      target: ({ snapshot }) => snapshot.context.items.apple ?? 0,
      frontiers: { strategy: 'target' },
      until: (coverage) => coverage.exploration.target.best >= 8,
      maxRuns: 400
    });
    expect(coverage.exploration.target.best).toBeGreaterThan(0);
  });

  it('Start from a snapshot or input', async () => {
    const [cartWithApple] = transition(
      cartMachine,
      initialTransition(cartMachine)[0],
      { type: 'ADD', sku: 'apple' }
    );

    const initialItems: unknown[] = [];
    await propertyTest(cartMachine, {
      seed: 1,
      numRuns: 5,
      events,
      start: {
        snapshot: cartWithApple,
        serializeSnapshot: (snapshot) => snapshot.context
      },
      invariant: ({ initialSnapshot }) => {
        initialItems.push(initialSnapshot.context.items);
      }
    });
    expect(initialItems[0]).toEqual({ apple: 1 });
  });
});

// ----------------------------------------------------------------- Migration

describe('docs: Migrating from @statelyai/test 0.x and 1.0 beta', () => {
  const signupMachine = createMachine({
    id: 'signup',
    schemas: { events: { SUBMIT: types<{}>() } },
    initial: 'editing',
    states: {
      editing: { on: { SUBMIT: { target: 'submitted' } } },
      submitted: {}
    }
  });

  it('From 1.0 beta', async () => {
    const clicked: string[] = [];
    const checked: string[] = [];
    const page = {
      click: async (selector: string) => {
        clicked.push(selector);
      }
    };

    for (const path of getShortestPaths(signupMachine)) {
      await testPaths(signupMachine, {
        paths: [path],
        sut: {
          create: () => ({
            send: (event) =>
              event.type === 'SUBMIT' ? page.click('#submit') : undefined,
            states: {
              submitted: () => {
                checked.push('submitted');
              }
            }
          })
        }
      });
    }
    expect(clicked).toEqual(['#submit']);
    expect(checked).toEqual(['submitted']);
  });

  it('From 0.x', async () => {
    const skuMachine = createMachine({
      schemas: {
        context: types<{ skus: string[] }>(),
        events: { ADD: types<{ sku: string }>() }
      },
      context: { skus: [] },
      on: {
        ADD: ({ context, event }) =>
          context.skus.includes(event.sku)
            ? undefined
            : { context: { skus: [...context.skus, event.sku] } }
      }
    });
    const filled: string[] = [];
    const page = {
      fill: async (_selector: string, value: string) => {
        filled.push(value);
      }
    };

    await testPaths(skuMachine, {
      events: {
        ADD: [
          { case: 'apple', generate: fc.constant({ sku: 'apple' }) },
          { case: 'pear', generate: fc.constant({ sku: 'pear' }) }
        ]
      },
      samples: 1,
      sut: { create: () => ({ send: (event) => page.fill('#sku', event.sku) }) }
    });
    expect(new Set(filled)).toEqual(new Set(['apple', 'pear']));
  });
});

// ------------------------------------------- Oracles, failures, and Vitest

/** A cart that pays through an invoked `pay` actor, as in the cart example. */
const payingCartMachine = setup({
  schemas: {
    context: types<{
      items: Record<string, number>;
      lastError: string | null;
    }>(),
    events: {
      ADD: types<{ sku: string }>(),
      CHECKOUT: types<{}>()
    }
  },
  actors: {
    pay: createAsyncLogic({ run: async () => ({}) })
  }
}).createMachine({
  id: 'cart',
  context: { items: {}, lastError: null },
  initial: 'shopping',
  states: {
    shopping: {
      on: {
        ADD: ({ context, event }) => ({
          context: {
            ...context,
            items: {
              ...context.items,
              [event.sku]: (context.items[event.sku] ?? 0) + 1
            }
          }
        }),
        CHECKOUT: ({ context }) =>
          Object.keys(context.items).length ? { target: 'paying' } : undefined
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

const failuresDir = mkdtempSync(join(tmpdir(), 'xstate-test-docs-'));
afterAll(() => {
  rmSync(failuresDir, { recursive: true, force: true });
});

describe('docs: Concepts (pick)', () => {
  it('Events: pick()', async () => {
    const { coverage } = await propertyTest(cartMachine, {
      seed: 1,
      events: {
        ...events,
        REMOVE: pick(
          (snapshot) => Object.keys(snapshot.context.items),
          (sku) => ({ sku })
        )
      },
      sut: cartSut
    });
    const remove = coverage.eventCases['["event-case","REMOVE","default"]'];
    expect(remove.executed).toBeGreaterThan(0);
    // An empty cart has nothing to pick, so the case is inapplicable.
    expect(remove.ignored).toBeGreaterThan(0);
  });
});

describe('docs: Concepts (events)', () => {
  const checkoutCase = '["event-case","CHECKOUT","default"]';

  it('sends events the current state has no transition for', async () => {
    // Only `CHECKOUT` on an empty cart: the machine has no enabled
    // transition, yet every generated event is sent and counted as executed.
    const { coverage } = await propertyTest(cartMachine, {
      seed: 1,
      numRuns: 10,
      events: { CHECKOUT: fc.constant({}) },
      sut: cartSut
    });
    const checkout = coverage.eventCases[checkoutCase];
    expect(checkout.executed).toBeGreaterThan(0);
    expect(checkout.ignored).toBe(0);
  });

  it('skips unhandled events with snapshot.can(event)', async () => {
    const { coverage } = await propertyTest(cartMachine, {
      seed: 1,
      numRuns: 10,
      events: {
        CHECKOUT: {
          generate: fc.constant({}),
          when: ({ snapshot, event }) => snapshot.can(event)
        }
      },
      sut: cartSut
    });
    const checkout = coverage.eventCases[checkoutCase];
    expect(checkout.generated).toBeGreaterThan(0);
    expect(checkout.executed).toBe(0);
    expect(checkout.ignored).toBe(checkout.generated);
  });
});

describe('docs: How-to guides (oracles, failures, and Vitest)', () => {
  it('Test a web page with Playwright: page oracles', async () => {
    const page = new FakePage();
    const sut = createPlaywrightSut(page, {
      events: { INC: (page) => page.click('#inc') },
      read: (page) => page.app.count,
      projectModel: () => 0,
      // Fail on console warnings too, and only on server errors.
      oracles: {
        pageError: true,
        console: 'warn',
        http: 500,
        unhandledRejection: true
      }
    });
    const session = await sut.create({} as never);
    page.emitResponse(404, '/missing');
    page.emitConsole('warning', 'careful');
    await expect(session.check!()).rejects.toMatchObject({
      name: 'PlaywrightOracleError',
      messages: ['console.warning: careful']
    });
    await session.dispose!({ passed: true });
  });

  it('Test a web page with Playwright: failure artifacts', async () => {
    const counterMachine = createMachine({
      schemas: {
        context: types<{ count: number }>(),
        events: { INC: types<{}>() }
      },
      context: { count: 0 },
      on: { INC: ({ context }) => ({ context: { count: context.count + 1 } }) }
    });
    const page = new FakePage({ broken: true });
    const testInfo = new FakeTestInfo();
    const steps: string[] = [];
    const test = {
      step: async (name: string, body: () => Promise<void>) => {
        steps.push(name);
        await body();
      }
    };

    await expect(
      propertyTest(counterMachine, {
        seed: 1,
        events: { INC: fc.constant({}) },
        sut: createPlaywrightSut(page, {
          reset: (page) => page.click('#reset'),
          events: { INC: (page) => page.click('#inc') },
          read: (page) => page.app.count,
          projectModel: (snapshot) => snapshot.context.count,
          testInfo,
          step: (name, body) => test.step(name, body)
        })
      })
    ).rejects.toBeInstanceOf(ModelTestFailureError);
    expect(steps).toContain('INC');
    expect(testInfo.attachments.map(({ name }) => name)).toEqual([
      'fixture.json',
      'trace',
      'failure.png'
    ]);
  });

  describe('Run model tests with Vitest', () => {
    modelIt.model('the cart matches the model', cartMachine, {
      seed: 1,
      events,
      sut: cartSut
    });

    modelIt.paths('every path matches the model', cartMachine, {
      pathGenerator: 'simple',
      events,
      sut: cartSut,
      stopWhen: (snapshot) =>
        Object.values(snapshot.context.items).some((qty) => qty >= 2)
    });

    const buggyOptions = {
      seed: 1,
      events,
      sut: createCartSut({ buggy: true }),
      failures: { dir: join(failuresDir, 'vitest') }
    };
    modelIt.model.fails('finds the remove bug', cartMachine, buggyOptions, {
      message: /Property observation diverged/
    });

    const it = withModelTests(vitestIt);
    it.model('withModelTests wraps Vitest’s own it', cartMachine, {
      seed: 1,
      events,
      sut: cartSut,
      failures: false
    });
  });

  it('Check liveness and reachability', async () => {
    const sku = fc.constantFrom('apple', 'pear');
    const whileShopping = ({
      snapshot
    }: {
      snapshot: SnapshotFrom<typeof payingCartMachine>;
    }) => snapshot.matches('shopping');

    const { coverage } = await propertyTest(payingCartMachine, {
      seed: 1,
      events: {
        ADD: { generate: fc.record({ sku }), when: whileShopping },
        CHECKOUT: { generate: fc.constant({}), when: whileShopping }
      },
      mode: 'executed',
      outcomes: {
        pay: fc.oneof(
          fc.constant({ ok: true as const, output: {} }),
          fc.constant({ ok: false as const, error: 'declined' })
        )
      },
      temporal: [
        {
          type: 'respond',
          id: 'payment-settles',
          within: 1,
          trigger: ({ snapshot }) => snapshot.matches('paying'),
          response: ({ snapshot }) => !snapshot.matches('paying')
        },
        {
          type: 'sometimes',
          id: 'declined',
          predicate: ({ snapshot }) => snapshot.context.lastError !== null
        }
      ],
      reachable: ['#cart.done']
    });
    expect(coverage.temporal.satisfied).toEqual([
      'declined',
      'payment-settles',
      'reachable:#cart.done'
    ]);

    // Payments never fail, and nothing checks out: both assertions fail.
    let error!: TestCampaignError;
    try {
      await propertyTest(payingCartMachine, {
        seed: 1,
        events: { ADD: fc.record({ sku }) },
        mode: 'executed',
        outcomes: { pay: fc.constant({ ok: true as const, output: {} }) },
        temporal: [
          {
            type: 'sometimes',
            id: 'declined',
            predicate: ({ snapshot }) => snapshot.context.lastError !== null
          }
        ],
        reachable: ['#cart.done']
      });
    } catch (caught) {
      error = caught as TestCampaignError;
    }
    expect(error).toBeInstanceOf(TestCampaignError);
    expect(error.message).toBe(
      [
        'Campaign assertions failed:',
        '  - sometimes "declined" did not hold in 100 run(s)',
        '  - reachable "#cart.done" was not entered in 100 run(s)'
      ].join('\n')
    );

    const vacuous = await propertyTest(payingCartMachine, {
      seed: 1,
      maxCommands: 10,
      events: { ADD: fc.record({ sku }) },
      temporal: [
        {
          type: 'eventually',
          id: 'checks-out',
          within: 20,
          predicate: ({ snapshot }) => snapshot.matches('done')
        }
      ]
    });
    expect(formatTestCoverage(vacuous.coverage)).toContain(
      '  warning: eventually "checks-out" has within 20, but the longest sequence is 10 steps, so it can never fail'
    );
  });

  it('Finish a run before deciding', async () => {
    const sku = fc.constantFrom('apple', 'pear');
    const whileShopping = ({
      snapshot
    }: {
      snapshot: SnapshotFrom<typeof payingCartMachine>;
    }) => snapshot.matches('shopping');
    const { coverage } = await propertyTest(payingCartMachine, {
      seed: 1,
      events: {
        ADD: { generate: fc.record({ sku }), when: whileShopping },
        CHECKOUT: { generate: fc.constant({}), when: whileShopping }
      },
      mode: 'executed',
      outcomes: { pay: fc.constant({ ok: true as const, output: {} }) },
      temporal: [
        {
          type: 'respond',
          id: 'payment-settles',
          trigger: ({ snapshot }) => snapshot.matches('paying'),
          response: ({ snapshot }) => !snapshot.matches('paying')
        }
      ]
    });
    expect(coverage.temporal.counts['payment-settles'].failed).toBe(0);
    expect(coverage.exploration.drainSteps).toBeGreaterThan(0);

    let stuck!: ModelTestFailureError;
    try {
      await propertyTest(payingCartMachine, {
        seed: 1,
        events: { ADD: fc.record({ sku }) },
        temporal: [
          {
            type: 'eventually',
            id: 'checks-out',
            predicate: ({ snapshot }) => snapshot.matches('done')
          }
        ]
      });
    } catch (caught) {
      stuck = caught as ModelTestFailureError;
    }
    expect(stuck.summary).toContain('stuck');
    expect(stuck.summary).toContain('`sometimes` or `reachable`');
  });

  it('Bound a property in time', async () => {
    const toastMachine = createMachine({
      id: 'toast',
      schemas: { events: { SAVE: types<{}>() } },
      initial: 'idle',
      states: {
        idle: { on: { SAVE: { target: 'toast' } } },
        toast: { after: { 3000: { target: 'idle' } } }
      }
    });
    const { coverage } = await propertyTest(toastMachine, {
      seed: 1,
      mode: 'executed',
      events: { SAVE: fc.constant({}) },
      temporal: [
        {
          type: 'respond',
          id: 'toast-clears',
          within: { ms: 5000 },
          trigger: ({ snapshot }) => snapshot.matches('toast'),
          response: ({ snapshot }) => !snapshot.matches('toast')
        }
      ]
    });
    expect(coverage.temporal.counts['toast-clears'].failed).toBe(0);
  });

  it('Write a property as a monitor machine', async () => {
    const orderMachine = createMachine({
      id: 'order',
      schemas: { events: { PAY: types<{}>(), SHIP: types<{}>() } },
      initial: 'new',
      states: {
        new: { on: { PAY: { target: 'paid' } } },
        paid: { on: { SHIP: { target: 'shipped' } } },
        shipped: {}
      }
    });
    const paidBeforeShipped = createMachine({
      id: 'paidBeforeShipped',
      schemas: {
        events: {
          'test.step': types<{
            snapshot: SnapshotFrom<typeof orderMachine>;
          }>()
        }
      },
      initial: 'unpaid',
      states: {
        unpaid: {
          on: {
            'test.step': ({ event }) =>
              event.snapshot.matches('shipped')
                ? { target: 'violated' }
                : event.snapshot.matches('paid')
                  ? { target: 'paid' }
                  : undefined
          }
        },
        paid: {},
        violated: { tags: ['violation'] }
      }
    });
    const { coverage } = await propertyTest(orderMachine, {
      seed: 1,
      events: { PAY: fc.constant({}), SHIP: fc.constant({}) },
      temporal: [
        {
          type: 'monitor',
          id: 'paid-before-shipped',
          machine: paidBeforeShipped
        }
      ]
    });
    expect(coverage.temporal.counts['paid-before-shipped'].failed).toBe(0);
  });

  it('Prove properties on the model', async () => {
    const result = await checkModel(payingCartMachine, {
      cases: { ADD: [{ sku: 'apple' }] },
      maxStates: 50,
      temporal: [
        {
          type: 'respond',
          id: 'payment-settles',
          trigger: ({ snapshot }) => snapshot.matches('paying'),
          response: ({ snapshot }) => !snapshot.matches('paying')
        },
        {
          type: 'eventually',
          id: 'checks-out',
          predicate: ({ snapshot }) => snapshot.matches('done')
        }
      ]
    });
    expect(result.holds).toEqual(['payment-settles']);
    expect(result.violations[0].message).toBe(
      'eventually "checks-out" can wait forever: from the initial state, nothing but new input could satisfy it'
    );
  });

  it('Inspect the distribution of generated data', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await propertyTest(cartMachine, {
        seed: 1,
        events,
        statistics: true,
        invariant: ({ snapshot, classify }) => {
          classify(Object.keys(snapshot.context.items).length >= 2, 'two-skus');
        }
      });
      expect(log.mock.calls[0][0]).toBe(STATISTICS_OUTPUT);
    } finally {
      log.mockRestore();
    }
  });

  it('Save failures and replay them first', async () => {
    const dir = join(failuresDir, '.xstate-test');
    const options = {
      seed: 1,
      events,
      failures: { dir, key: 'cart-store' }
    };
    let failure!: ModelTestFailureError;
    try {
      await propertyTest(cartMachine, {
        ...options,
        sut: createCartSut({ buggy: true })
      });
    } catch (error) {
      failure = error as ModelTestFailureError;
    }
    expect(failure.message).toMatch(
      new RegExp(`\nSaved: ${dir}/cart-store/[0-9a-f]{12}\\.json\n`)
    );
    const [saved] = readdirSync(join(dir, 'cart-store'));

    await expect(
      propertyTest(cartMachine, {
        ...options,
        sut: createCartSut({ buggy: true })
      })
    ).rejects.toThrow(
      `Property observation diverged (replayed from ${join(dir, 'cart-store', saved)})`
    );

    // Fixed: the saved failure no longer reproduces, so it is deleted.
    await propertyTest(cartMachine, { ...options, sut: cartSut });
    expect(readdirSync(join(dir, 'cart-store'))).toEqual([]);
  });
});

/** The output pasted under "Inspect the distribution of generated data". */
const STATISTICS_OUTPUT = [
  'Test statistics (100 runs)',
  '',
  'event cases (share of executed events):',
  '   32.6%  ADD / default: 115 executed, 39 ignored',
  '   35.7%  CHECKOUT / default: 126 executed, 44 ignored',
  '   31.7%  REMOVE / default: 112 executed, 35 ignored',
  '',
  'labels (share of runs):',
  '   14.0%  two-skus: 26 recorded'
].join('\n');

// ------------------------------------------------------- Playwright page fake

interface FakeRoute {
  fulfill: (response: { status: number }) => void;
}

/** A minimal in-memory stand-in for the Playwright `Page` the docs drive. */
class FakeFormPage {
  public gotos = 0;
  public readonly loadStates: string[] = [];
  public readonly routes: string[] = [];
  public installed: unknown[] = [];
  private step = 'name';
  private name = '';
  private error = '';
  private field = '';

  public goto(_url: string): Promise<void> {
    this.gotos++;
    this.step = 'name';
    this.name = '';
    this.error = '';
    this.field = '';
    return Promise.resolve();
  }

  public fill(_selector: string, value: string): Promise<void> {
    this.field = value;
    if (this.step === 'name') {
      this.name = value;
      this.error = '';
    }
    return Promise.resolve();
  }

  public click(selector: string): Promise<void> {
    if (selector === '#next' && this.step === 'name') {
      if (this.name) {
        this.step = 'review';
        this.error = '';
      } else {
        this.error = 'name is required';
      }
    } else if (selector === '#back' && this.step === 'review') {
      this.step = 'name';
      this.error = '';
    }
    return Promise.resolve();
  }

  public locator(selector: string) {
    return {
      textContent: (): Promise<string | null> =>
        Promise.resolve(
          selector === '#step'
            ? this.step
            : selector === '#error'
              ? this.error
              : this.field
        )
    };
  }

  public waitForLoadState(state?: string): Promise<void> {
    this.loadStates.push(state ?? 'load');
    return Promise.resolve();
  }

  public route(
    url: string,
    handler: (route: FakeRoute) => void
  ): Promise<void> {
    this.routes.push(url);
    this.installed.push(handler);
    return Promise.resolve();
  }

  public unroute(_url: string, handler?: unknown): Promise<void> {
    this.installed = this.installed.filter((entry) => entry !== handler);
    return Promise.resolve();
  }
}

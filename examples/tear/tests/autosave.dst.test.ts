/**
 * Stately Test runs the test, and tear runs the app's clock and randomness.
 * Run with `bun test`.
 */
import { expect, test } from 'bun:test';
import * as fc from 'fast-check';
import {
  ModelTestFailureError,
  propertyTest,
  replayTest
} from '@statelyai/test';
import { withTearSut } from '@statelyai/test/tear';
import { autosaveMachine } from './autosave.machine.ts';
import { openAutosave, projectModel } from './harness.ts';

const sutFor = (bug?: string) =>
  withTearSut({ create: () => openAutosave(bug), projectModel });

const run = (bug?: string) =>
  propertyTest(autosaveMachine, {
    mode: 'executed',
    seed: 1,
    numRuns: 200,
    maxCommands: 30,
    events: {
      EDIT: fc.record({ text: fc.constantFrom('one', 'two') }),
      SAVE_OK: {
        generate: fc.constant({}),
        when: ({ snapshot }) => snapshot.matches('saving')
      },
      SAVE_FAILED: {
        generate: fc.constant({}),
        when: ({ snapshot }) => snapshot.matches('saving')
      }
    },
    commands: { advance: fc.constantFrom(100, 300, 1000) },
    sut: sutFor(bug)
  });

test('autosave follows the machine', async () => {
  await run();
});

test.each(['failures-not-reset', 'early-retry'])('finds %s', async (bug) => {
  const failure = await run(bug).then(
    () => undefined,
    (error) => error
  );
  expect(failure).toBeInstanceOf(ModelTestFailureError);
  // The fixture replays the same events, clock and random draws.
  const replay = replayTest(autosaveMachine, failure.fixture, {
    sut: sutFor(bug)
  });
  expect(replay).rejects.toBeInstanceOf(ModelTestFailureError);
});

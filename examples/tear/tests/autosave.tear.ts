/**
 * tear runs the test, and the machine judges the app.
 * Run with `tear test tests/autosave.tear.ts`.
 */
import { host } from '@anomaly/tear/mbt';
import { machineTest } from '@statelyai/test/tear';
import type { EventFromLogic, SnapshotFrom } from 'xstate';
import { autosaveMachine } from './autosave.machine.ts';
import { openAutosave, projectModel } from './harness.ts';

const app = host({
  clock: 'virtual',
  open: (ctx) => openAutosave(ctx.bug),
  act: (autosave, event: EventFromLogic<typeof autosaveMachine>) =>
    autosave.send(event),
  observe: (autosave) => autosave.read()
});

const whileSaving = (snapshot: SnapshotFrom<typeof autosaveMachine>) =>
  snapshot.matches('saving') ? [{}] : [];

export default machineTest(autosaveMachine, {
  id: 'autosave',
  host: app,
  cases: {
    EDIT: [{ text: 'one' }, { text: 'two' }],
    SAVE_OK: whileSaving,
    SAVE_FAILED: whileSaving
  },
  advance: [100, 300, 1000],
  projectModel,
  maxSteps: 30,
  bug: 'failures-not-reset',
  cover: { offline: 0 }
});

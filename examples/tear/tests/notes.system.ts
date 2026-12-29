/**
 * Two tabs and a server, each in its own process, on tear's simulated network.
 * tear picks the edits, moves the clock, and holds or cuts connections. Each
 * tab's log is checked against the machine.
 * Run with `tear test tests/notes.system.ts`.
 */
import { js } from '@anomaly/tear/host/js';
import { assert, choice, env, test, type TestAction } from '@anomaly/tear/mbt';
import { checkLog } from '@statelyai/test/tear';
import type { LogEntry, Note } from '../app/autosave.ts';
import { autosaveMachine } from './autosave.machine.ts';
import { projectModel } from './harness.ts';

const server = js({
  env: (ctx) => ({ NOTES_BUG: ctx.bug ?? undefined }),
  main: new URL('../app/server.ts', import.meta.url),
  start: (_ctx, main) => main as { snapshot: () => Note },
  observe: (app) => app.snapshot()
});

const tab = js({
  start: async (ctx) => {
    const { createAutosave } = await import('../app/autosave.ts');
    return createAutosave({
      bug: ctx.bug ?? undefined,
      save: async (note) => {
        try {
          const response = await fetch(ctx.urls.server, {
            method: 'PUT',
            body: JSON.stringify(note)
          });
          return response.ok;
        } catch {
          return false;
        }
      }
    });
  },
  act: (app, event: { text: string }) => app.edit(event.text),
  observe: (app) => ({ shown: app.read(), ...app.history() })
});

interface TabSnapshot {
  shown: ReturnType<typeof projectModel>;
  startedAt: number;
  log: LogEntry[];
}

/** When the newest edit that the tab saved was made. */
function getNewestSave(log: LogEntry[]) {
  let edited = -Infinity;
  let sent = -Infinity;
  let saved = -Infinity;
  for (const entry of log) {
    if (entry.type === 'EDIT') edited = entry.at;
    if (entry.type === 'SAVE_STARTED') sent = edited;
    if (entry.type === 'SAVE_OK') saved = sent;
  }
  return saved;
}

const tabs = ['tabA', 'tabB'] as const;

export default test<TestAction>({
  id: 'notes',
  bug: 'early-retry',
  hosts: { server, tabA: tab, tabB: tab },
  links: { tabA: ['server'], tabB: ['server'] },
  horizonMs: 0,
  maxSteps: 30,
  allowPending: true,
  choices: () =>
    [
      ...tabs.map((name) => ({ [name]: { text: name } })),
      ...[100, 300, 1000].map((ms) => env.advance(ms)),
      ...tabs.flatMap((name) => {
        const link = `${name}>server`;
        return [env.hold(link), env.release(link), env.cut(link)];
      })
    ].map((action) => choice(action)),
  check(w) {
    const snapshots = tabs.map((name) => w.snapshots[name] as TabSnapshot);
    snapshots.forEach((snapshot, index) => {
      checkLog(autosaveMachine, snapshot.log, {
        name: tabs[index],
        time: (entry) => entry.at,
        now: Number(w.nowNs / 1_000_000n),
        startedAt: snapshot.startedAt,
        toStep: (entry, at) =>
          entry.type === 'SAVE_STARTED'
            ? {
                after: snapshot.log[at - 1].type === 'SAVE_FAILED' ? 1000 : 300
              }
            : entry,
        observed: snapshot.shown,
        projectModel
      });
    });
    // What no single tab's machine can say: the newest saved edit wins.
    const newest = Math.max(...snapshots.map(({ log }) => getNewestSave(log)));
    const stored = w.snapshots.server as Note;
    assert(
      newest <= stored.editedAt,
      'newest-edit-wins',
      `a tab saved an edit from ${newest}, and the server has one from ${stored.editedAt}`
    );
  }
});

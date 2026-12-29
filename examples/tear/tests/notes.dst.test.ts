/** What the assertion in `notes.system.ts` compares. */
import { expect, test } from 'bun:test';
import type { LogEntry, Note } from '../app/autosave.ts';
import notes from './notes.system.ts';

test('counts a save from a tab that is dirty again', () => {
  // Tab B's edit from 200 was saved. It was edited again during that save.
  const tabB: LogEntry[] = [
    { at: 200, type: 'EDIT', text: 'tabB' },
    { at: 500, type: 'SAVE_STARTED' },
    { at: 501, type: 'EDIT', text: 'tabB' },
    { at: 504, type: 'SAVE_OK' }
  ];
  const check = (stored: Note) =>
    notes.check!({
      nowNs: 504_000_000n,
      snapshots: {
        tabA: {
          shown: { status: 'saved', text: '' },
          startedAt: 0,
          log: []
        },
        tabB: {
          shown: { status: 'dirty', text: 'tabB' },
          startedAt: 0,
          log: tabB
        },
        server: stored
      }
    } as any);

  check({ text: 'tabB', editedAt: 200 });
  expect(() => check({ text: 'tabA', editedAt: 100 })).toThrow(
    /a tab saved an edit from 200, and the server has one from 100/
  );
});

/**
 * Autosave for a note, as plain TypeScript: no test imports, and the global
 * `setTimeout` and `Date`.
 *
 * - An edit is saved once no other edit has happened for 300 ms.
 * - One save runs at a time. An edit made meanwhile is saved after it.
 * - A failed save is retried after 1 s. After 3 failures in a row, autosave
 *   goes offline until the next edit.
 *
 * `bug` plants a mistake:
 *
 * - `failures-not-reset`: a successful save doesn't reset the failure count, so
 *   3 failures that aren't in a row also go offline.
 * - `early-retry`: a failed save is retried after 500 ms.
 */
export type Status = 'saved' | 'dirty' | 'saving' | 'error' | 'offline';

/** What the app did, in order, as a telemetry log would record it. */
export type LogEntry = { at: number } & (
  | { type: 'EDIT'; text: string }
  | { type: 'SAVE_STARTED' }
  | { type: 'SAVE_OK' }
  | { type: 'SAVE_FAILED' }
);

export interface Note {
  text: string;
  editedAt: number;
}

export function createAutosave(options: {
  /** Resolves with whether the note was saved. */
  save: (note: Note) => Promise<boolean>;
  bug?: string;
}) {
  const { save, bug } = options;
  const startedAt = Date.now();
  const log: LogEntry[] = [];
  let status: Status = 'saved';
  let note: Note = { text: '', editedAt: 0 };
  let edits = 0;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function edit(text: string) {
    log.push({ at: Date.now(), type: 'EDIT', text });
    note = { text, editedAt: Date.now() };
    edits++;
    if (status === 'saving') return;
    status = 'dirty';
    clearTimeout(timer);
    timer = setTimeout(run, 300);
  }

  async function run() {
    log.push({ at: Date.now(), type: 'SAVE_STARTED' });
    status = 'saving';
    const sent = edits;
    if (await save(note)) {
      log.push({ at: Date.now(), type: 'SAVE_OK' });
      if (bug !== 'failures-not-reset') failures = 0;
      status = edits === sent ? 'saved' : 'dirty';
      if (status === 'dirty') timer = setTimeout(run, 300);
      return;
    }
    log.push({ at: Date.now(), type: 'SAVE_FAILED' });
    failures++;
    status = failures >= 3 ? 'offline' : 'error';
    if (status === 'error') {
      timer = setTimeout(run, bug === 'early-retry' ? 500 : 1000);
    }
  }

  return {
    edit,
    read: () => ({ status, text: note.text }),
    history: () => ({ startedAt, log: [...log], note })
  };
}

/**
 * The notes server: one shared note in an async store. The newest edit wins.
 *
 * With `NOTES_BUG=lost-update`, the server reads the note and then writes it
 * without holding a lock, so an older edit can be written last.
 */
import type { Note } from './autosave.ts';

let note: Note = { text: '', editedAt: 0 };
let queue: Promise<unknown> = Promise.resolve();

const roundTrip = () => new Promise<void>((resolve) => setTimeout(resolve, 2));

async function update(next: Note) {
  await roundTrip();
  const { editedAt } = note;
  await roundTrip();
  if (next.editedAt >= editedAt) note = next;
}

export const server = Bun.serve({
  port: Number(process.env.PORT ?? 0),
  async fetch(request) {
    const next = (await request.json()) as Note;
    if (process.env.NOTES_BUG === 'lost-update') {
      await update(next);
    } else {
      const done = queue.then(() => update(next));
      queue = done;
      await done;
    }
    return Response.json({ ok: true });
  }
});

export const snapshot = () => note;

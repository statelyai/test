/** The app in one process, with a save the test answers. */
import type { EventFromLogic, SnapshotFrom } from 'xstate';
import { createAutosave } from '../app/autosave.ts';
import type { autosaveMachine } from './autosave.machine.ts';

export function openAutosave(bug?: string) {
  let answer: ((ok: boolean) => void) | undefined;
  const app = createAutosave({
    bug,
    save: () => new Promise((resolve) => (answer = resolve))
  });
  return {
    read: app.read,
    send(event: EventFromLogic<typeof autosaveMachine>) {
      if (event.type === 'EDIT') app.edit(event.text);
      else answer?.(event.type === 'SAVE_OK');
    }
  };
}

export const projectModel = (
  snapshot: SnapshotFrom<typeof autosaveMachine>
) => ({ status: snapshot.value, text: snapshot.context.text });

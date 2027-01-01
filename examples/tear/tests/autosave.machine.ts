/** The spec for autosave. Every test in this example uses it. */
import { createMachine, types } from 'xstate';

export const autosaveMachine = createMachine({
  id: 'autosave',
  schemas: {
    context: types<{ text: string; edited: boolean; failures: number }>(),
    events: {
      EDIT: types<{ text: string }>(),
      SAVE_OK: types<{}>(),
      SAVE_FAILED: types<{}>()
    }
  },
  context: { text: '', edited: false, failures: 0 },
  initial: 'saved',
  states: {
    saved: {
      on: {
        EDIT: ({ context, event }) => ({
          target: 'dirty',
          context: { ...context, text: event.text }
        })
      }
    },
    dirty: {
      on: {
        EDIT: ({ context, event }) => ({
          target: 'dirty',
          reenter: true,
          context: { ...context, text: event.text }
        })
      },
      after: {
        300: ({ context }) => ({
          target: 'saving',
          context: { ...context, edited: false }
        })
      }
    },
    saving: {
      on: {
        EDIT: ({ context, event }) => ({
          context: { ...context, text: event.text, edited: true }
        }),
        SAVE_OK: ({ context }) => ({
          target: context.edited ? 'dirty' : 'saved',
          context: { ...context, failures: 0 }
        }),
        SAVE_FAILED: ({ context }) => ({
          target: context.failures >= 2 ? 'offline' : 'error',
          context: { ...context, failures: context.failures + 1 }
        })
      }
    },
    error: {
      on: {
        EDIT: ({ context, event }) => ({
          target: 'dirty',
          context: { ...context, text: event.text }
        })
      },
      after: {
        1000: ({ context }) => ({
          target: 'saving',
          context: { ...context, edited: false }
        })
      }
    },
    offline: {
      on: {
        EDIT: ({ context, event }) => ({
          target: 'dirty',
          context: { ...context, text: event.text }
        })
      }
    }
  }
});

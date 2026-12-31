import { createAsyncLogic, createMachine, types } from 'xstate';
import type { EventFromLogic, SnapshotFrom } from 'xstate';
import { getShortestPaths } from 'xstate/graph';
import type { StatePath, TraversalEvent } from 'xstate/graph';
import { testPaths as publicTestPaths } from '@statelyai/test/paths';
import { testPaths } from '../../src/engine/index.ts';

const machine = createMachine({
  id: 'order',
  schemas: {
    context: types<{ receipt: unknown }>(),
    events: { CHECKOUT: types<{ total: number }>() }
  },
  actors: {
    pay: createAsyncLogic({
      run: async (): Promise<string> => {
        throw new Error('the real `pay` actor ran');
      }
    })
  },
  context: { receipt: null },
  initial: 'shopping',
  states: {
    shopping: { on: { CHECKOUT: { target: 'paying' } } },
    paying: {
      invoke: {
        id: 'payment',
        src: 'pay',
        onDone: ({ event }) => ({
          target: 'paid',
          context: { receipt: event.output }
        }),
        onError: { target: 'failed' }
      }
    },
    paid: { after: { 1000: { target: 'archived' } } },
    failed: {},
    archived: {}
  }
});

type Snapshot = SnapshotFrom<typeof machine>;
type Event = TraversalEvent<Snapshot, EventFromLogic<typeof machine>>;

const events: Event[] = [
  { type: 'CHECKOUT', total: 1 },
  { type: 'xstate.done.actor', actorId: 'payment', output: 'r1' },
  { type: 'xstate.error.actor', actorId: 'payment', error: 'declined' },
  { type: 'xstate.after', delay: 1000, stateId: 'order.paid' }
];
const paths: StatePath<Snapshot, Event>[] = getShortestPaths(machine, {
  events
});

void function publicTypes() {
  void publicTestPaths(machine, { paths, fromEvents: events });
  void publicTestPaths(machine, {
    // @ts-expect-error An unknown event is still rejected.
    fromEvents: [{ type: 'UNKNOWN' }]
  });
}

describe('paths that contain synthetic events', () => {
  it.each(['pure', 'executed'] as const)('runs them in %s mode', async (mode) => {
    expect(paths.map((path) => path.state.value)).toEqual([
      'shopping',
      'paying',
      'paid',
      'failed',
      'archived'
    ]);
    const { results } = await testPaths(machine, { mode, paths });
    expect(results.map(({ passed }) => passed)).toEqual(paths.map(() => true));
    expect(results[2].path.state.context.receipt).toBe('r1');
  });
  it.each(['pure', 'executed'] as const)('accepts them in `fromEvents` in %s mode', async (mode) => {
    const { results } = await testPaths(machine, {
      mode,
      fromEvents: [events[0], events[1], events[3]]
    });
    expect(results[0].path.state.value).toBe('archived');
  });
});

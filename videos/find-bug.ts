import { propertyTest, replayTest } from '@statelyai/test';
import { checkoutMachine, expected } from './machine.ts';
import { events } from './model.ts';
import { setup, sleep, label } from './rig.ts';
const r = await setup('find-bug', { bug: true });
await r.stage('set', { title: 'Find the bug you didn’t write a test for', sub: 'Stately Test sends random steps to the app and compares it with the state machine.', status: 'Run 1', count: '', hideBar: true });
await r.open(); const actors = [r.startActor(), r.startActor()]; await sleep(4000);
// Close the panels on a spare actor, so the replay keeps its zoomed-in view and the random runs open on the whole chart.
r.startActor(); await sleep(2000); await r.closePanels(); r.show(actors[0]); await sleep(2000);
await r.start(); await sleep(1600);
let run = 0, failed = false, slow = false, trail: string[] = [];
const same = (a: any, b: any) => a.screen === b.screen && a.total === b.total;
let actor: any = actors[0];
const sut: any = {
  create: async () => {
    run++; trail = [];
    if (!slow && run > 1) actor = r.restartAs(actors[0]);
    await r.open(); await r.stage('trail', []);
    if (!slow) await r.stage('set', failed ? { status: 'Shrinking the failing run' } : { status: `Run ${run}` });
    return {
      send: async (event: any) => {
        trail.push(label(event)); await r.stage('trail', trail); await r.perform(event); actor.send(event); await sleep(r.speed.pause);
      },
      read: async () => {
        const seen = await r.read(), want = expected(actor.getSnapshot());
        if (!same(seen, want)) {
          await r.stage('trail', trail, true);
          if (!failed) { failed = true; firstLength = trail.length; await r.stage('set', { status: `Run ${run} failed after ${trail.length} steps` }); await sleep(1500); }
          if (slow) await r.stage('diff', want.total, seen.total);
        }
        return seen;
      }
    };
  },
  projectModel: expected
};
let firstLength = 0;
Object.assign(r.speed, { move: 0, type: 0, pause: 35 }); await r.stage('cursor', false);
let failure: any;
try { await propertyTest(checkoutMachine, { seed: Number(process.env.SEED ?? 1), numRuns: 100, maxCommands: 25, events, sut } as any); } catch (e) { failure = e; }
if (!failure?.fixture) throw failure ?? new Error('no failure');
console.log(failure.message, 'first', firstLength, 'runs', run);
await sleep(700);
slow = true; Object.assign(r.speed, { move: 420, type: 45, pause: 1000 });
actor = actors[1]; r.show(actor);
await r.stage('trail', []); await r.stage('cursor', true);
await r.stage('set', { status: `Shrunk to the ${failure.fixture.timeline.length} steps that matter`, sub: 'It replays the shortest steps that still break the app.' });
await r.open(); await sleep(1500);
await replayTest(checkoutMachine, failure.fixture, { sut } as any).then(() => console.log('REPLAY PASSED?'), (e: any) => console.log('replay failed as expected:', e.message.split('\n')[0]));
await sleep(700); await r.stage('set', { sub: 'Backing out of checkout lets the coupon apply twice.' });
await sleep(4500);
await r.finish(); process.exit(0);

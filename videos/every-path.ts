import { testPaths, createSut } from '@statelyai/test';
import { checkoutMachine, expected } from './machine.ts';
import { events, transitions, transitionIds } from './model.ts';
import { setup, sleep, label } from './rig.ts';
const r = await setup('every-path');
await r.stage('set', { title: 'Test every step of your checkout flow', sub: 'Stately Test generates the paths from a state machine. Playwright runs them in the app.', status: '', count: `Transitions 0/${transitionIds.length}` });
await r.open();
// One actor per path. Open each chart once so switching between them is instant.
const actors = [r.startActor(), r.startActor(), r.startActor()];
await sleep(4000);
// Paths 2 and 3 open zoomed in, so the follow camera moves. Path 1 opens on the whole chart.
for (const actor of [actors[2], actors[1]]) { r.show(actor); await sleep(2000); }
await r.closePanels(); r.show(actors[0]); await sleep(1500);
await r.start(); await sleep(1800);
const covered = new Set<string>(); let path = 0;
const { results, coverage } = await testPaths(checkoutMachine, {
  events, limit: 400000, cover: { requirements: transitions, maxPaths: 4, maxStepsPerPath: 7 },
  sut: {
    create: async () => {
      const actor = actors[path++]; r.show(actor);
      const trail: string[] = []; await r.stage('set', { status: `Path ${path}` }); await r.stage('trail', []);
      if (path > 1) { await r.open(); await sleep(900); }
      return {
        send: async (event: any) => {
          trail.push(label(event)); await r.stage('trail', trail);
          const from = actor.getSnapshot().value; await r.perform(event); actor.send(event);
          covered.add(`${from}|${event.type}|${actor.getSnapshot().value}`);
          await r.stage('set', { count: `Transitions ${covered.size}/${transitionIds.length}`, fill: covered.size / transitionIds.length });
          await sleep(r.speed.pause);
        },
        read: r.read
      };
    },
    projectModel: expected
  }
} as any);
console.log(results.length, results.every((x) => x.passed), 'uncovered', coverage.transitionTargets.uncovered.length, covered.size);
await r.stage('cursor', false);
await r.stage('trail', []); await r.stage('install');
await r.stage('set', { status: `${results.length} paths passed` });
await r.editor.getByRole('button', { name: 'Reached' }).or(r.editor.getByText('Reached', { exact: true })).first().click();
await sleep(400);
await r.editor.getByRole('button', { name: 'Fit to content' }).last().click().catch(() => {});
await sleep(500); await r.editor.mouse.move(400, 400); await r.editor.mouse.wheel(0, 44);
await sleep(3800);
await r.finish(); process.exit(0);

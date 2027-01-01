/** Checks that each tear test finds the bug it is meant to find. */
import { spawnSync } from 'node:child_process';

const cases = [
  ['autosave.tear.ts', 'failures-not-reset', 'follows-machine'],
  ['autosave.tear.ts', 'early-retry', 'follows-machine'],
  ['notes.system.ts', 'early-retry', 'follows-machine:tab'],
  ['notes.system.ts', 'lost-update', 'newest-edit-wins']
];

for (const [file, bug, assertion] of cases) {
  const { status, stdout, stderr } = spawnSync(
    'tear',
    ['test', `tests/${file}`, '--bug-name', bug, '--runs', '500'],
    { encoding: 'utf8' }
  );
  const found = status === 1 && stdout.includes(`failed: assert:${assertion}`);
  console.log(`${found ? 'found' : 'MISSED'} ${bug} with ${file}`);
  if (!found) {
    console.error(stdout, stderr);
    process.exitCode = 1;
  }
}

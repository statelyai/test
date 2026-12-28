# Videos

Two recordings of `@statelyai/test` running against a demo checkout app. Playwright drives the app on the left. The hosted Stately editor follows the model on the right.

- `every-path`: `testPaths()` generates 3 paths that cover all 13 transitions.
- `find-bug`: `propertyTest()` finds a planted bug, shrinks the failing run from 9 steps to 4, and `replayTest()` replays it.

The GIFs are for the README. The MP4s are 1920x1080.

## Record again

Requires Node.js 24 or later, Google Chrome, and `ffmpeg`. Each script opens `editor.stately.ai/inspect` through a local relay and overwrites its MP4.

```bash
npm install
npm run every-path
npm run find-bug
```

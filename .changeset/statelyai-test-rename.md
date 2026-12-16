---
'@statelyai/test': minor
---

`@xstate/test` is now `@statelyai/test`, published from its own repository. It tests any app against a model (a React app, a web page through Playwright, an HTTP API, a CLI), not only apps built with XState. The API and every entry point are unchanged:

```diff
- import { propertyTest, testPaths } from '@xstate/test';
- import { createPlaywrightSut } from '@xstate/test/playwright';
+ import { propertyTest, testPaths } from '@statelyai/test';
+ import { createPlaywrightSut } from '@statelyai/test/playwright';
```

`xstate` is now a dependency instead of a peer dependency. Saved failures stay in `.xstate-test/`.

`z.partialRecord()` schemas generate records with optional keys again with Zod 4.6 and later.

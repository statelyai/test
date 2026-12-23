---
"@statelyai/test": patch
---

`testPaths()` with `pathGenerator: 'edges'` now reports contract violations as `TestContractViolationError` even when the app builds its machines with a different copy of `xstate` than `@statelyai/test` uses.

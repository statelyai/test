---
"@statelyai/test": patch
---

A run that exceeds `timeout` or `interruptAfterTimeLimit` now disposes its SUT and reference sessions right away, with `passed: false`. Before, a run waiting for a hook that never settles was never disposed, which left servers, pages and fake timers behind.

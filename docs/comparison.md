---
title: 'Comparison'
description: 'How @statelyai/test compares with fast-check, Playwright and earlier @xstate/test versions.'
---

| | `@statelyai/test` 2.0 | fast-check alone | Playwright alone | `@xstate/test` 0.x and 1.0 beta |
| --- | --- | --- | --- | --- |
| Model | An XState machine, or a standalone model of TypeScript functions | Hand-written model and `Command` classes | None | An XState machine |
| Sequences | Graph paths and random sequences | Random sequences | Hand-written scenarios | Graph paths |
| Payloads | Generated, or derived from Zod and Effect schemas | Generated | Hand-written | Fixed `cases` |
| Shrinking | Yes, with `propertyTest()` | Yes | No | No |
| Oracles | SUT comparison, invariants, temporal properties, state assertions, reference | Assertions in each command | Assertions in each test | State assertions |
| Coverage | States, transitions, pairs, requirements, event cases | None | None | State nodes |
| Replay | Portable JSON fixtures, a failure store replayed first, and fast-check seeds | Seeds and paths | Traces | None |
| Invoked actors and delays | `mode: 'executed'` with stubbed outcomes and a simulated clock | Hand-written | Real services and `page.clock` | Not modeled |
| UI | `@statelyai/test/playwright` | Manual | Native | Manual executors |

`@statelyai/test`: model-based testing for any app. Models run on XState v6 (a dependency).

## Dev

- `pnpm install`
- `pnpm test` runs the Vitest suite. Tests import `@statelyai/test/*`, which `vitest.config.mts` maps to `src/`.
- `pnpm typecheck`, `pnpm build` (plain `tsc` into `dist/`).
- Examples live in `examples/*` and depend on the root package through the pnpm workspace. Run `pnpm build` before the Playwright example.

## PRs

- Add a changeset with `pnpm changeset`: a short description for users, with a code example where useful. The repo is in `beta` pre mode.
- For every new feature or behavior change, update `README.md`; `test/docsExamples.test.ts` runs its examples.

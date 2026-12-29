`@statelyai/test`: model-based testing for any app. Models run on XState v6 (a dependency).

## Dev

- `pnpm install`
- `pnpm test` runs the Vitest suite. Tests import `@statelyai/test/*`, which `vitest.config.mts` maps to `src/`.
- `pnpm typecheck`, `pnpm build` (plain `tsc` into `dist/`).
- Examples live in `examples/*` and depend on the root package through the pnpm workspace. Run `pnpm build` before the Playwright example.

## PRs

- Add a changeset with `pnpm changeset`: a short description for users, with a code example where useful. The repo is in `beta` pre mode.
- For every new feature or behavior change, update the matching page in `docs/`; `test/docsExamples.test.ts` runs copies of the README and docs examples, so change the copy when you change an example (the deterministic simulation ones are in `test/dst.test.ts`, and the tear ones in `examples/tear`, which needs Bun). Keep `README.md` short: what the package is and one example. Options, API details and guides go in `docs/`.
- `docs/` is published at https://stately.ai/docs/packages/test. statelyai/docs pins a commit of this repo. List new pages in `docs/meta.json`, and link between pages with relative `.md` paths.

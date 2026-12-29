# Testing autosave with tear

One app, one machine, and three ways to use them together with
[tear](https://github.com/anomalyco/tear) through
[`@statelyai/test/tear`](../../docs/tear.md).

Run everything from this directory. You need [Bun](https://bun.sh), and
`pnpm build` in the repository root first:

```bash
pnpm test
```

## Files

| File | Contents |
| --- | --- |
| `app/autosave.ts` | The app: saves a note 300 ms after the last edit, retries, and goes offline after 3 failures in a row. |
| `app/server.ts` | The notes server. The newest edit wins. |
| `tests/autosave.machine.ts` | The spec for autosave, as a machine. All three tests use it. |
| `tests/autosave.dst.test.ts` | `withTearSut()`: `propertyTest()` runs the test on tear's clock. |
| `tests/autosave.tear.ts` | `machineTest()`: tear runs the test, and the machine judges the app. |
| `tests/notes.system.ts` | `checkLog()`: two tabs and a server on tear's simulated network. |
| `tests/notes.dst.test.ts` | What the assertion in `notes.system.ts` compares. |
| `tests/runtime.dst.test.ts` | What `withTearSut()` does for each run. |
| `tests/planted-bugs.mjs` | Runs the tear tests with each bug and checks they find it. |

## The planted bugs

| Bug | What goes wrong | Found by |
| --- | --- | --- |
| `failures-not-reset` | A successful save doesn't reset the failure count. | `autosave.dst.test.ts`, `autosave.tear.ts` |
| `early-retry` | A failed save is retried after 500 ms instead of 1 s. | all three |
| `lost-update` | The server reads, then writes, without a lock, so an older edit can win. | `notes.system.ts` |

`lost-update` needs two requests to overlap at the server. The machine
describes one tab, so an assertion in `notes.system.ts` catches this one.

Run one yourself, and replay it with the command it prints:

```bash
pnpm exec tear test tests/notes.system.ts --bug-name lost-update --runs 500
```

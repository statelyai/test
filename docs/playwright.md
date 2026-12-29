---
title: 'Test a web page with Playwright'
description: 'Drive a Playwright page from a model, check page errors on every step, and attach failures to the report.'
---

`createPlaywrightSut(page, config)` from `@statelyai/test/playwright` returns a
`sut` that drives a Playwright page:

```ts
import { test } from '@playwright/test';
import * as fc from 'fast-check';
import { propertyTest } from '@statelyai/test';
import { createPlaywrightSut } from '@statelyai/test/playwright';
import { formMachine } from './form.machine';

test('the form matches its model', async ({ page }) => {
  await propertyTest(formMachine, {
    numRuns: 25,
    maxCommands: 8,
    events: {
      FILL: fc.record({ value: fc.constantFrom('', 'Ada', 'ada@example.com') }),
      NEXT: fc.constant({}),
      BACK: fc.constant({})
    },
    sut: createPlaywrightSut(page, {
      reset: async (page) => {
        await page.goto('/');
      },
      events: {
        FILL: (page, event) => page.fill('#field', event.value),
        NEXT: (page) => page.click('#next'),
        BACK: (page) => page.click('#back')
      },
      read: async (page) => ({
        step: await page.locator('#step').textContent(),
        error: await page.locator('#error').textContent()
      }),
      projectModel: (snapshot) => ({
        step: String(snapshot.value),
        error: snapshot.context.error
      })
    })
  });
});
```

Put navigation in `reset`. It runs at the start of every run, and without it a
run starts from the page the previous run left behind.

These defaults apply to every step:

- `settle` waits for `page.waitForLoadState('load')`, then for pending
  microtasks, before each comparison. Pass `settle` to wait for something
  specific, such as `(page) => expect(page.locator('#step')).toBeVisible()`.
  Playwright discourages waiting for `'networkidle'`.
- `advance` calls `page.clock.runFor(ms)`. Call `page.clock.install()` before
  navigating for it to have an effect.
- The page oracles fail the step when the page threw an uncaught exception,
  logged a console error, left a promise rejection unhandled, or received a
  response with a status of 400 or above.

The page oracles are checked after every stable step. Choose them with
`oracles`. In the object form, oracles you leave out are off:

```ts
sut: createPlaywrightSut(page, {
  events,
  read,
  projectModel,
  // Fail on console warnings too, and only on server errors.
  oracles: { pageError: true, console: 'warn', http: 500, unhandledRejection: true }
})
```

`oracles: false` turns them all off. Responses to requests that a `mocks`
route handled are not checked, so a mocked `500` does not fail the step. A
failing oracle fails the run with `SUT check failed after N steps`, and its
cause is a `PlaywrightOracleError` whose `messages` list what the page
reported.

To attach failure artifacts to the Playwright report, pass the `testInfo`
fixture:

```ts
test('the form matches its model', async ({ page }, testInfo) => {
  await propertyTest(formMachine, {
    events,
    sut: createPlaywrightSut(page, {
      events: formActions,
      read,
      projectModel,
      testInfo,
      step: (name, body) => test.step(name, body)
    })
  });
});
```

With `testInfo`, every run records a Playwright trace. When the campaign
fails, the failing run's trace, a `fixture.json` with the `TestFixture`, and
a screenshot of the page are attached. The failing run is the shrunk
counterexample. `trace: 'on'` also attaches the last run's trace when the
campaign passes, and `screenshots: 'every-step'` attaches one screenshot per
stable step of the failing run. `step` wraps each event action, so the report
lists one step per event.

To stub network calls per event case, use `mocks`. The key is
`"<type>.<case>"` or `"<case>"`:

```ts
events: {
  SUBMIT: [
    { case: 'ok', generate: fc.constant({}) },
    { case: 'error', generate: fc.constant({}) }
  ]
},
sut: createPlaywrightSut(page, {
  events: { SUBMIT: (page) => page.click('#submit') },
  mocks: {
    'SUBMIT.ok': (page) =>
      page.route('**/api/submit', (route) => route.fulfill({ status: 200 })),
    'SUBMIT.error': (page) =>
      page.route('**/api/submit', (route) => route.fulfill({ status: 500 }))
  },
  read,
  projectModel
})
```

A mock runs before the event action, only when the resolved case differs from
the last one applied. Routes a mock installs are removed before another case's
mock is applied and when the run ends.
[`examples/property-testing-playwright`](https://github.com/statelyai/test/tree/main/examples/property-testing-playwright)
is a runnable version. All options are listed under
[`createPlaywrightSut()`](./reference.md#createplaywrightsut) in the reference.

---
title: 'Events and payloads'
description: 'Say which events a run may send, generate their payloads, derive generators from schemas, and supply exact cases.'
---

`events` says which events a run may send, and how their payloads are
produced. Each key is an event type, and each value is one of:

- a generator, such as `fc.record({ sku })`. The generator produces the payload
  without `type`; the key supplies `type`. The generator becomes one **event
  case** named `default`.
- a descriptor object, `{ case, generate, when, resolve, weight, offModel }`.
- an array of generators and descriptors, one event case each.

```ts
events: {
  ADD: [
    { case: 'apple', generate: fc.constant({ sku: 'apple' }) },
    {
      case: 'known-sku',
      generate: fc.constantFrom('apple', 'pear'),
      resolve: ({ generated }) => ({ sku: generated as string }),
      when: ({ snapshot }) => Object.keys(snapshot.context.items).length < 3
    }
  ]
}
```

| Descriptor field | Purpose |
| --- | --- |
| `generate` | Produces the payload, or with `resolve`, a value `resolve` turns into a payload. |
| `case` | Names the event case in coverage and in `sut.send()`. Defaults to `'default'`. |
| `when` | Returns `false` to make the case inapplicable for the current snapshot and event. |
| `resolve` | Turns the generated value into a payload using the current model snapshot. Returning `undefined` makes the case inapplicable. |
| `weight` | Relative generation frequency under `propertyTest()`. Defaults to `1`. |
| `offModel` | What the SUT does with this event when the model would not accept it: `'ignored'` (default), `'rejected'`, or `'unsendable'`. See below. |

The runner sends an applicable event even when the current state has no
transition for it. The machine does not change, the event reaches the SUT, and
the step checks that the SUT's observation does not change either. Such a step is **off-model**. Failure traces mark it with
`(off-model)`, and coverage counts it in `offModelSteps`. Off-model steps catch
a SUT that reacts to input the spec says it should not, such as a Save button
that still saves while offline.

Set `offModel` on a case when the SUT can't simply ignore the event:

```ts
events: {
  // The send may throw or reject (an API answering 409); the state must still not change.
  CHECKOUT: { generate: fc.constant({}), offModel: 'rejected' },
  // The SUT can't receive it then (a disabled button), so it is never sent off-model.
  PAY: { generate: fc.constant({}), offModel: 'unsendable' }
}
```

For events the SUT can't receive, prefer `offModel: 'unsendable'` to `when:
({ snapshot, event }) => snapshot.can(event)`, since `offModel` states why the
event is skipped. The two are close but not identical: an event is off-model
only when no transition handles it, so a handler that does nothing (`on: { GO:
{} }`) still counts as handled, while `snapshot.can()` returns `false` for it.
Keep `when` if you need exactly the `can()` filter, or for conditions the model
does not express. `testPaths()` follows the machine's own transitions, so its
steps are off-model only when `checkUnhandled` plans a probe for an unhandled
event.

Left alone, the share of off-model steps depends on how many events each state
handles. To set it, pass `offModelRatio` (0 to 1). Each run then skips picks
that move its share away from the ratio, so fast-check moves on to its next
command:

```ts
await propertyTest(machine, {
  seed: 12942,
  offModelRatio: 0.3, // about 30% of generated steps are off-model
  maxCommands: 60, // skips use up commands
  events,
  sut
});
```

A run never skips more than 16 picks in a row, so a state with no event of the
wanted kind does not stall it, and short runs can land away from the ratio.
`offModelRatio: 0` avoids off-model steps where it can. Failures replay the same
way as any other run.

When the SUT answers each send with a reply (a result object, an HTTP status),
`sut.accepted(result, event)` checks the reply too. It must return `true` for
an event the model handles and `false` for an off-model one. A SUT that
answers `ok` to a request the spec forbids now fails, even when its state does
not change:

```ts
sut: {
  create: () => {
    const service = createBookingService();
    return {
      send: (event) => service[event.type](event), // returns { ok, reason? }
      read: () => service.view()
    };
  },
  accepted: (result) => (result as { ok: boolean }).ok,
  projectModel: (snapshot) => project(snapshot.context)
}
```

The failure says `SUT accepted RELEASE, but the model has no transition for it
(off-model)` or `SUT refused HOLD, but the model accepts it`, and traces mark
an off-model step the SUT refused `(off-model, SUT rejected)`. With `accepted`
set, an off-model send may also throw, without `offModel: 'rejected'`. A throw
for an on-model event still fails with `SUT send failed`.

Observation checks need both `sut.read` and `sut.projectModel` (a `reference`
does not observe the SUT). Without them, an off-model step still checks that the
send succeeds (or, for `'rejected'`, may fail), but it can't detect a state
change.

`resolve` is for payloads that must refer to the current state, such as an item
that is already in the cart. fast-check shrinks the generated value, and the
resolved event is what gets recorded, so replay fixtures do not depend on the
resolver.

`pick(select, toPayload?)` builds such a descriptor. `select` lists the
candidates in the current snapshot, and `toPayload` turns the picked one into
the payload; without it, the candidate is the payload. The case is
inapplicable when `select` returns an empty array. The index into the
candidates is generated with `fc.nat()`, so a failing run shrinks towards the
first candidate. The snapshot type is inferred from the machine:

```ts
import { pick } from '@statelyai/test';

events: {
  REMOVE: pick(
    (snapshot) => Object.keys(snapshot.context.items),
    (sku) => ({ sku })
  )
}
```

`propertyTest()` sends only the event types that `events` configures, plus the
types it derives from schemas (see
[Derive event generators from schemas](#derive-event-generators-from-schemas)).
`testPaths()` also offers every event type the machine handles that `events`
does not configure, as a bare `{ type }` event.

Generated payloads must be plain objects. A generator that produces a
primitive, an array, or `null` fails the run with an error naming the event
case.

## Derive event generators from schemas

When the machine declares its event payloads as Zod schemas, `propertyTest()`
and `testPaths()` derive the generators from them:

```ts
import { setup } from 'xstate';
import * as z from 'zod';

const counterMachine = setup({
  schemas: {
    events: {
      INC: z.object({ by: z.number().int().min(1).max(5) }),
      RESET: z.object({})
    }
  }
}).createMachine({
  context: { count: 0 },
  on: {
    INC: ({ context, event }) => ({
      context: { count: context.count + event.by }
    }),
    RESET: () => ({ context: { count: 0 } })
  }
});

await propertyTest(counterMachine, {
  invariant: ({ snapshot }) => {
    expect(snapshot.context.count).toBeGreaterThanOrEqual(0);
  }
});
```

Declared constraints are honored: this `INC` generator only produces integers
from 1 to 5. Every event type with a runtime schema that `events` does not
configure is derived. Entries in `events` override derived ones. Pass
`deriveEvents: false` to derive nothing.

To inspect or edit the derived map, call `eventsFromSchemas()` yourself, and
merge overrides with `mergeEventGenerators()`:

```ts
import { eventsFromSchemas, mergeEventGenerators } from '@statelyai/test';

await propertyTest(counterMachine, {
  deriveEvents: false,
  events: mergeEventGenerators(eventsFromSchemas(counterMachine), {
    INC: fc.record({ by: fc.constant(1) })
  })
});
```

For Effect Schemas, import `eventsFromSchemas` from
`@statelyai/test/effect-schema`. `fromEffectSchema(schema)` and
`fromEffectSchemas(map)` from the same entrypoint convert schemas directly:

```ts
import * as Schema from 'effect/Schema';
import { fromEffectSchemas } from '@statelyai/test/effect-schema';

await propertyTest(counterMachine, {
  deriveEvents: false,
  events: fromEffectSchemas({
    INC: Schema.Struct({
      by: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)))
    }),
    RESET: Schema.Struct({})
  })
});
```

The [XState CLI](https://github.com/statelyai/xstate/blob/next/docs/agents.md#generate-examples-from-schemas) uses these generators for JSON machine definitions.

The Effect Schema conversion generates the schema's type (decoded) side. It
supports literals, enums, unions, primitives, arrays, tuples (with optional and
rest elements), structs (with optional properties), records with string keys,
and refinements such as `isInt`, `isBetween`, `isMinLength`, and `isPattern`.
Every check also filters the generated values. Generation fails if a check
rejects 1,000 consecutive attempts. Other AST nodes, such as
`Schema.Date` or recursive schemas, throw an error naming the node. Pass
`override` to supply an arbitrary for them:

```ts
fromEffectSchema(Schema.Struct({ at: Schema.Date }), {
  override: (ast) =>
    ast._tag === 'Declaration' ? fc.date({ noInvalidDate: true }) : undefined
});
```

Schemas that expose no structure cannot be derived from. That includes other
Standard Schema libraries and type-only `types<...>()` declarations. Implicit
derivation skips `types<...>()` declarations. For other schemas, configure the
event in `events`, or pass a `fallback` converter to `eventsFromSchemas()`.
The supported Zod kinds are listed under
[`eventsFromSchemas()`](./reference.md#eventsfromschemas) in the reference.

## Exact event cases for a machine

Use `testPaths(machine, { cases })` to supply exact payloads. The machine
provides event types and decides which concrete events are enabled. An entry
in `cases` can be an array of payloads or a function of the current snapshot.
Return `[]` to skip that event at the current snapshot. Supply payloads for
events whose types have no runtime schema or generator.

<!-- OpenCode machine usage from test/openCodeMachine.test.ts. -->

```ts
await testPaths(codeModeMachine, {
  cases: codeModeCases,
  invariant: ({ snapshot }) => checkCodeMode(snapshot.context),
  sut
});
```

The [OpenCode machine](https://github.com/statelyai/test/blob/main/test/openCodeMachine.ts) needs cases for the feature
flag and script IDs. The runner discovers payload-free events such as Ctrl+B
and the timeout. The [driver and replay tests](https://github.com/statelyai/test/blob/main/test/openCodeMachine.test.ts)
also use a `checkUnhandled.approve` predicate to verify that an approval sent
before a foreground script asks for permission leaves the observation
unchanged.

Leave `checkUnhandled` out for regular transition coverage. Use it when your
driver can deliver an event the model would ignore and you want to verify the
implementation ignores it too.

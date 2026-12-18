import type {
  AnyStateMachine,
  EventFromLogic,
  EventObject,
  InputFrom,
  Snapshot,
  SnapshotFrom
} from 'xstate';
import { initialTransition, isUnhandled, transition } from 'xstate';
import { serializeSnapshot, type EventCases } from 'xstate/graph';
import { getAllOwnEvents } from './utils.ts';
import type { TestInvariantContext, TestTemporal } from './propertyTest.ts';

/**
 * Options for {@link checkModel}.
 *
 * @experimental
 */
export interface CheckModelOptions<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  TInput
> {
  /**
   * The properties to check. They are evaluated on the model alone, so they
   * may read `snapshot`, `previousSnapshot`, `initialSnapshot` and `event`,
   * but not `observation`, `effects` or `elapsed`. A state is checked once,
   * however it is reached, so `step` is only the depth of the first path
   * that reached it: keep predicates independent of it.
   */
  readonly temporal: readonly TestTemporal<TSnapshot, TEvent>[];
  /**
   * Payloads for events that need them, as in `xstate/graph`. Each listed
   * payload becomes an edge of the state graph.
   */
  readonly cases?: EventCases<TSnapshot, TEvent>;
  /** Machine input. */
  readonly input?: TInput;
  /**
   * The most states to explore. A larger graph is cut off and the result is
   * marked `truncated`: a property that holds on the explored part is
   * reported as `holds` but is not proven. Defaults to 10,000.
   */
  readonly maxStates?: number;
  /**
   * `'environment'` (the default): invoke results and delays
   * (`xstate.done.actor`, `xstate.error.actor`, `xstate.after`) are weakly
   * fair: one that stays possible eventually happens. Input is never assumed:
   * a user may stop at any point, and may repeat input forever.
   * `'none'`: every infinite path counts, including ones where a pending
   * result never arrives.
   */
  readonly fairness?: 'environment' | 'none';
}

/**
 * A counterexample: the events from the initial state to where the property
 * fails. For a liveness property, `cycle` is a loop the run can repeat
 * forever from there without satisfying it, and `idle` says the run can stop
 * there: nothing but new input could move it.
 *
 * @experimental
 */
export interface CheckModelCounterexample<TEvent extends EventObject> {
  readonly prefix: readonly TEvent[];
  readonly cycle?: readonly TEvent[];
  readonly idle?: true;
}

/** @experimental */
export interface CheckModelViolation<TEvent extends EventObject> {
  readonly id: string;
  readonly type: TestTemporal<any, any>['type'];
  readonly message: string;
  readonly counterexample: CheckModelCounterexample<TEvent>;
}

/** @experimental */
export interface CheckModelResult<TEvent extends EventObject> {
  /** Ids of properties that hold on the explored graph. */
  readonly holds: readonly string[];
  readonly violations: readonly CheckModelViolation<TEvent>[];
  /** Properties this check cannot decide, with the reason. */
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
  readonly states: number;
  readonly truncated: boolean;
}

interface Edge<TSnapshot, TEvent> {
  readonly from: string;
  readonly to: string;
  readonly event: TEvent;
  readonly snapshot: TSnapshot;
  readonly previousSnapshot: TSnapshot;
  readonly environment: boolean;
}

/** A step: arriving at `node` through `edge` (none for the initial state). */
interface StepRef<TSnapshot, TEvent> {
  readonly node: string;
  readonly edge?: Edge<TSnapshot, TEvent>;
}

const ENVIRONMENT_EVENTS = new Set([
  'xstate.done.actor',
  'xstate.error.actor',
  'xstate.after'
]);

/**
 * Checks temporal properties on the model's state graph instead of on
 * sampled runs. `always` and `never` are searched over every reachable step;
 * `sometimes` must hold on some reachable step; unbounded `eventually`,
 * `until` and `respond` are liveness properties, and a violation comes back
 * as a lasso: a path to a place where the run can stop, or a loop it can
 * repeat, without the property ever being satisfied.
 *
 * Bounded properties (`within`) and `monitor` properties are skipped: they
 * are checked by `propertyTest()` and `testPaths()`.
 *
 * @experimental
 */
export async function checkModel<TMachine extends AnyStateMachine>(
  machine: TMachine,
  options: CheckModelOptions<
    SnapshotFrom<TMachine>,
    EventFromLogic<TMachine>,
    InputFrom<TMachine>
  >
): Promise<CheckModelResult<EventFromLogic<TMachine>>> {
  type TSnapshot = SnapshotFrom<TMachine>;
  type TEvent = EventFromLogic<TMachine>;
  const maxStates = options.maxStates ?? 10_000;
  const fair = (options.fairness ?? 'environment') === 'environment';
  const [initialSnapshot] = (initialTransition as any)(
    machine,
    options.input
  ) as [TSnapshot];
  const serialize = (snapshot: TSnapshot): string =>
    (serializeSnapshot as (snapshot: unknown) => string)(snapshot);
  const cases = options.cases as
    | Record<
        string,
        | readonly object[]
        | ((snapshot: TSnapshot) => readonly object[])
        | undefined
      >
    | undefined;
  // Virtual time: when each node was first reached, and when each scheduled
  // timer started, so only the timer due first is offered.
  const nodeTime = new Map<string, number>();
  const timerStartedAt = new WeakMap<object, number>();
  const timerDue = new WeakMap<object, number>();
  const earliestTimers = (
    snapshot: TSnapshot,
    now: number,
    afterEvents: readonly TEvent[]
  ): TEvent[] => {
    if (!afterEvents.length) return [];
    const timers =
      (
        snapshot as {
          timers?: ReadonlyArray<{
            readonly delay?: unknown;
            readonly event?: {
              type?: string;
              delay?: unknown;
              stateId?: unknown;
            };
          }>;
        }
      ).timers ?? [];
    for (const timer of timers) {
      if (!timerStartedAt.has(timer)) timerStartedAt.set(timer, now);
    }
    const due = afterEvents.map((event) => {
      const { delay, stateId } = event as unknown as {
        delay: unknown;
        stateId: unknown;
      };
      const timer = timers.find(
        ({ event: timerEvent }) =>
          timerEvent?.type === 'xstate.after' &&
          timerEvent.delay === delay &&
          timerEvent.stateId === stateId
      );
      const milliseconds =
        typeof timer?.delay === 'number'
          ? timer.delay
          : typeof delay === 'number'
            ? delay
            : Infinity;
      return (timer ? timerStartedAt.get(timer)! : now) + milliseconds;
    });
    const earliest = Math.min(...due);
    return afterEvents.filter((event, index) => {
      if (due[index] !== earliest) return false;
      timerDue.set(event as object, earliest);
      return true;
    });
  };
  const eventsFor = (snapshot: TSnapshot, now: number): TEvent[] => {
    const own = getAllOwnEvents(snapshot as never) as TEvent[];
    const events: TEvent[] = [];
    const afterEvents: TEvent[] = [];
    const expanded = new Set<string>();
    const expand = (type: string) => {
      if (expanded.has(type)) return;
      expanded.add(type);
      const configured = cases![type]!;
      const payloads =
        typeof configured === 'function' ? configured(snapshot) : configured;
      for (const payload of payloads) {
        events.push({ ...payload, type } as TEvent);
      }
    };
    for (const event of own) {
      if (event.type === 'xstate.after') {
        afterEvents.push(event);
      } else if (cases?.[event.type]) {
        expand(event.type);
      } else {
        events.push(event);
      }
    }
    // Case keys that only a wildcard handler accepts are not among the
    // machine's own events; unhandled ones are dropped by the caller.
    for (const type of Object.keys(cases ?? {})) {
      if (cases![type]) expand(type);
    }
    return [...events, ...earliestTimers(snapshot, now, afterEvents)];
  };
  // Breadth-first exploration of the state graph, cut off at `maxStates`.
  const states = new Map<string, TSnapshot>();
  const out = new Map<string, Edge<TSnapshot, TEvent>[]>();
  const initialKey = serialize(initialSnapshot);
  states.set(initialKey, initialSnapshot);
  nodeTime.set(initialKey, 0);
  const queue = [initialKey];
  let truncated = false;
  // States with an edge cut off by `maxStates`: they can't prove a run stops.
  const partial = new Set<string>();
  for (let index = 0; index < queue.length; index++) {
    const key = queue[index];
    const snapshot = states.get(key)!;
    const edges: Edge<TSnapshot, TEvent>[] = [];
    out.set(key, edges);
    if ((snapshot as { status?: string }).status !== 'active') continue;
    const now = nodeTime.get(key)!;
    for (const event of eventsFor(snapshot, now)) {
      const result = (transition as any)(machine, snapshot, event) as [
        TSnapshot,
        unknown[]
      ];
      if (isUnhandled(snapshot, result)) continue;
      const next = result[0];
      const nextKey = serialize(next);
      if (!states.has(nextKey)) {
        if (states.size >= maxStates) {
          truncated = true;
          partial.add(key);
          continue;
        }
        states.set(nextKey, next);
        nodeTime.set(nextKey, timerDue.get(event as object) ?? now);
        queue.push(nextKey);
      }
      edges.push({
        from: key,
        to: nextKey,
        event,
        // The step's own result: two edges into one node can differ in what
        // the key leaves out, such as a final state's output.
        snapshot: next,
        previousSnapshot: snapshot,
        environment: ENVIRONMENT_EVENTS.has(event.type)
      });
    }
  }
  const keys = [...states.keys()];

  const initialStep: StepRef<TSnapshot, TEvent> = { node: initialKey };
  const contextOf = (
    step: StepRef<TSnapshot, TEvent>,
    depth: number
  ): TestInvariantContext<TSnapshot, TEvent> => ({
    initialSnapshot,
    previousSnapshot: step.edge?.previousSnapshot ?? initialSnapshot,
    snapshot: step.edge?.snapshot ?? initialSnapshot,
    event: step.edge?.event,
    effects: [],
    step: depth,
    elapsed: 0,
    observation: undefined,
    label: () => {},
    classify: () => {},
    target: () => {}
  });
  const evaluate = async (
    predicate: (
      context: TestInvariantContext<TSnapshot, TEvent>
    ) => boolean | Promise<boolean>,
    step: StepRef<TSnapshot, TEvent>,
    depth: number
  ) => !!(await predicate(contextOf(step, depth)));

  // Every reachable step (the initial state, then every edge out of a
  // reachable node), in breadth-first order, with the shortest path to it.
  const reachable: {
    step: StepRef<TSnapshot, TEvent>;
    path: TEvent[];
  }[] = [{ step: initialStep, path: [] }];
  {
    const pathToNode = new Map<string, TEvent[]>([[initialKey, []]]);
    const queue = [initialKey];
    for (let index = 0; index < queue.length; index++) {
      const node = queue[index];
      for (const edge of out.get(node) ?? []) {
        const path = [...pathToNode.get(node)!, edge.event];
        reachable.push({ step: { node: edge.to, edge }, path });
        if (!pathToNode.has(edge.to)) {
          pathToNode.set(edge.to, path);
          queue.push(edge.to);
        }
      }
    }
  }

  /**
   * Searches for a run, starting after `start`, on which `goal` never holds
   * and `guard` (when given) holds on every step. Returns a counterexample or
   * `undefined` when every fair run reaches `goal`. `badStep` reports a step
   * where `guard` fails first (a safety violation of `until`).
   */
  const findLasso = async (
    start: StepRef<TSnapshot, TEvent>,
    prefix: readonly TEvent[],
    goal: (step: StepRef<TSnapshot, TEvent>, depth: number) => Promise<boolean>,
    guard?: (
      step: StepRef<TSnapshot, TEvent>,
      depth: number
    ) => Promise<boolean>
  ): Promise<
    | { kind: 'lasso'; counterexample: CheckModelCounterexample<TEvent> }
    | { kind: 'guard'; path: readonly TEvent[] }
    | undefined
  > => {
    // Nodes reachable from `start.node` through goal-free edges.
    const parent = new Map<string, Edge<TSnapshot, TEvent> | undefined>([
      [start.node, undefined]
    ]);
    const order = [start.node];
    const depthOf = new Map([[start.node, prefix.length]]);
    const freeEdges = new Map<string, Edge<TSnapshot, TEvent>[]>();
    for (let index = 0; index < order.length; index++) {
      const node = order[index];
      const free: Edge<TSnapshot, TEvent>[] = [];
      for (const edge of out.get(node) ?? []) {
        const step = { node: edge.to, edge };
        const depth = depthOf.get(node)! + 1;
        if (await goal(step, depth)) continue;
        if (guard && !(await guard(step, depth))) {
          return {
            kind: 'guard',
            path: [...prefix, ...pathTo(parent, node), edge.event]
          };
        }
        free.push(edge);
        if (!parent.has(edge.to)) {
          parent.set(edge.to, edge);
          depthOf.set(edge.to, depth);
          order.push(edge.to);
        }
      }
      freeEdges.set(node, free);
    }
    // A place the run can stop: no fair environment step remains.
    for (const node of order) {
      if (partial.has(node)) continue;
      const environment = (out.get(node) ?? []).filter(
        (edge) => edge.environment
      );
      // Without fairness, a run may also stop while a result is pending.
      if (!fair || environment.length === 0) {
        return {
          kind: 'lasso',
          counterexample: {
            prefix: [...prefix, ...pathTo(parent, node)],
            idle: true
          }
        };
      }
    }
    // A loop of goal-free steps that is fair to the environment.
    for (const component of stronglyConnected(order, freeEdges)) {
      const inside = new Set(component);
      const loopEdges = component.flatMap((node) =>
        (freeEdges.get(node) ?? []).filter((edge) => inside.has(edge.to))
      );
      if (!loopEdges.length) continue;
      if (fair) {
        // Weak fairness per scheduled timer or invocation instance: the
        // event's fields (delay and state, or actor and session) identify it.
        const starved = [
          ...new Set(
            (out.get(component[0]) ?? [])
              .filter((edge) => edge.environment)
              .map((edge) => obligationKey(edge.event))
          )
        ].filter(
          (key) =>
            component.every((node) =>
              (out.get(node) ?? []).some(
                (edge) => edge.environment && obligationKey(edge.event) === key
              )
            ) && !loopEdges.some((edge) => obligationKey(edge.event) === key)
        );
        if (starved.length) continue;
      }
      const entry = component[0];
      return {
        kind: 'lasso',
        counterexample: {
          prefix: [...prefix, ...pathTo(parent, entry)],
          cycle: cycleThrough(entry, inside, freeEdges)
        }
      };
    }
    return undefined;
  };

  const holds: string[] = [];
  const violations: CheckModelViolation<TEvent>[] = [];
  const skipped: { id: string; reason: string }[] = [];
  const violate = (
    definition: TestTemporal<TSnapshot, TEvent>,
    message: string,
    counterexample: CheckModelCounterexample<TEvent>
  ) =>
    violations.push({
      id: definition.id,
      type: definition.type,
      message,
      counterexample
    });

  for (const definition of options.temporal) {
    if (definition.type === 'monitor') {
      skipped.push({
        id: definition.id,
        reason: 'monitor properties are checked by runs'
      });
      continue;
    }
    if (
      (definition.type === 'eventually' ||
        definition.type === 'until' ||
        definition.type === 'respond') &&
      definition.within !== undefined
    ) {
      skipped.push({
        id: definition.id,
        reason: 'bounded properties are checked by runs'
      });
      continue;
    }
    switch (definition.type) {
      case 'always':
      case 'never': {
        let found: TEvent[] | undefined;
        for (const { step, path } of reachable) {
          const value = await evaluate(definition.predicate, step, path.length);
          if (definition.type === 'always' ? !value : value) {
            found = path;
            break;
          }
        }
        if (found) {
          violate(
            definition,
            `${definition.type} "${definition.id}" is violated after ${found.length} step(s)`,
            { prefix: found }
          );
        } else holds.push(definition.id);
        break;
      }
      case 'sometimes': {
        let found = false;
        for (const { step, path } of reachable) {
          if (await evaluate(definition.predicate, step, path.length)) {
            found = true;
            break;
          }
        }
        if (found) holds.push(definition.id);
        else
          violate(
            definition,
            `sometimes "${definition.id}" holds in no reachable state`,
            { prefix: [] }
          );
        break;
      }
      case 'eventually':
      case 'until': {
        const goal =
          definition.type === 'eventually'
            ? definition.predicate
            : definition.until;
        if (await evaluate(goal, initialStep, 0)) {
          holds.push(definition.id);
          break;
        }
        if (
          definition.type === 'until' &&
          !(await evaluate(definition.hold, initialStep, 0))
        ) {
          violate(
            definition,
            `until "${definition.id}" stops holding before \`until\` holds`,
            { prefix: [] }
          );
          break;
        }
        const result = await findLasso(
          initialStep,
          [],
          (step, depth) => evaluate(goal, step, depth),
          definition.type === 'until'
            ? (step, depth) => evaluate(definition.hold, step, depth)
            : undefined
        );
        if (!result) holds.push(definition.id);
        else if (result.kind === 'guard')
          violate(
            definition,
            `until "${definition.id}" stops holding before \`until\` holds`,
            { prefix: result.path }
          );
        else
          violate(
            definition,
            describeLasso(
              definition.type,
              definition.id,
              result.counterexample
            ),
            result.counterexample
          );
        break;
      }
      case 'respond': {
        let violation: CheckModelCounterexample<TEvent> | undefined;
        const triedNodes = new Set<string>();
        for (const { step, path } of reachable) {
          if (
            !(await evaluate(definition.trigger, step, path.length)) ||
            (await evaluate(definition.response, step, path.length))
          ) {
            continue;
          }
          // Liveness from here only depends on the node, not the path.
          if (triedNodes.has(step.node)) continue;
          triedNodes.add(step.node);
          const result = await findLasso(step, path, (next, depth) =>
            evaluate(definition.response, next, depth)
          );
          if (result?.kind === 'lasso') {
            violation = result.counterexample;
            break;
          }
        }
        if (violation)
          violate(
            definition,
            describeLasso('respond', definition.id, violation),
            violation
          );
        else holds.push(definition.id);
        break;
      }
    }
  }
  return {
    holds,
    violations,
    skipped,
    states: keys.length,
    truncated
  };
}

function obligationKey(event: EventObject): string {
  return JSON.stringify(event, Object.keys(event).sort());
}

function describeLasso(
  type: string,
  id: string,
  counterexample: CheckModelCounterexample<EventObject>
): string {
  const at = counterexample.prefix.length
    ? `after ${counterexample.prefix.map((event) => event.type).join(', ')}`
    : 'from the initial state';
  return counterexample.idle
    ? `${type} "${id}" can wait forever: ${at}, nothing but new input could satisfy it`
    : `${type} "${id}" can wait forever: ${at}, the run can repeat ${counterexample
        .cycle!.map((event) => event.type)
        .join(', ')} without satisfying it`;
}

function pathTo<TEvent>(
  parent: ReadonlyMap<string, { from: string; event: TEvent } | undefined>,
  node: string
): TEvent[] {
  const events: TEvent[] = [];
  let current = parent.get(node);
  while (current) {
    events.unshift(current.event);
    current = parent.get(current.from);
  }
  return events;
}

/** The shortest loop from `entry` back to itself, inside `inside`. */
function cycleThrough<TEvent>(
  entry: string,
  inside: ReadonlySet<string>,
  edges: ReadonlyMap<
    string,
    readonly { from: string; to: string; event: TEvent }[]
  >
): TEvent[] {
  const parent = new Map<string, { from: string; event: TEvent }>();
  const queue = [entry];
  for (let index = 0; index < queue.length; index++) {
    const node = queue[index];
    for (const edge of edges.get(node) ?? []) {
      if (!inside.has(edge.to)) continue;
      if (edge.to === entry) {
        const events = [edge.event];
        let current = node;
        while (current !== entry) {
          const back = parent.get(current)!;
          events.unshift(back.event);
          current = back.from;
        }
        return events;
      }
      if (!parent.has(edge.to)) {
        parent.set(edge.to, edge);
        queue.push(edge.to);
      }
    }
  }
  return [];
}

/** Tarjan's strongly connected components over `nodes`. */
function stronglyConnected(
  nodes: readonly string[],
  edges: ReadonlyMap<string, readonly { to: string }[]>
): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];
  const visit = (node: string) => {
    indices.set(node, index);
    low.set(node, index);
    index++;
    stack.push(node);
    onStack.add(node);
    for (const { to } of edges.get(node) ?? []) {
      if (!indices.has(to)) {
        visit(to);
        low.set(node, Math.min(low.get(node)!, low.get(to)!));
      } else if (onStack.has(to)) {
        low.set(node, Math.min(low.get(node)!, indices.get(to)!));
      }
    }
    if (low.get(node) === indices.get(node)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      components.push(component.reverse());
    }
  };
  for (const node of nodes) {
    if (!indices.has(node)) visit(node);
  }
  return components;
}

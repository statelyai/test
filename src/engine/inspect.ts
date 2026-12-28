import type { InspectionEvent, Snapshot } from 'xstate';
import { XSTATE_INIT } from './constants.ts';
import { hostSetTimeout } from './hostTimers.ts';

/**
 * Receives the model's steps as XState inspection events: the same callback as
 * the `inspect` option of `createActor()`.
 *
 * @experimental
 */
export type TestInspector = (event: InspectionEvent) => void;

/**
 * An inspector and the pace to show steps at. See the `inspect` option.
 *
 * @experimental
 */
export interface TestInspectOptions {
  readonly inspector: TestInspector;
  /**
   * Real milliseconds to wait after each step (and each run's initial state),
   * so a person can follow along. Counts toward the test timeout and
   * fast-check's time limits. Defaults to `0`.
   */
  readonly stepDelay?: number;
}

/** The actor an inspector sees for one model. */
interface InspectedModel {
  readonly id: string;
  readonly ref: { readonly sessionId: string };
  snapshot: Snapshot<unknown> | undefined;
  /** Whether a run is using it. */
  busy: boolean;
}

let inspectedModels = 0;

function createInspectedModel(logic: object): InspectedModel {
  const id = (logic as { id?: string }).id ?? 'model';
  const subscribe = () => ({ unsubscribe() {} });
  const model: InspectedModel = {
    id,
    ref: {
      id,
      sessionId: `test:${id}:${++inspectedModels}`,
      src: logic,
      logic,
      getSnapshot: () => model.snapshot,
      // Inspection only observes: the runner owns the model.
      send() {},
      subscribe,
      on: subscribe,
      system: { inspect: subscribe }
    } as { sessionId: string },
    snapshot: undefined,
    busy: false
  };
  return model;
}

/** The models each inspector has seen, by logic. */
const modelsByInspector = new WeakMap<
  TestInspector,
  WeakMap<object, InspectedModel[]>
>();

/**
 * Presents the model of a campaign to an inspector as an actor. Every run
 * restarts the same actor, also across campaigns that share an inspector and a
 * machine, so the viewer stays on one chart. Runs that overlap get an actor
 * each.
 *
 * @internal
 */
export class ModelInspector {
  private readonly inspector: TestInspector;
  private readonly stepDelay: number;
  private model: InspectedModel | undefined;
  /** Whether the step on show still has to be waited for. */
  private unpaced = false;
  /** Steps that came while another was on show. */
  private queue: (() => void)[] = [];
  private failed = false;

  /** Replays of saved failures share the campaign's inspector. */
  public static from(
    logic: object,
    option: TestInspector | TestInspectOptions | ModelInspector
  ): ModelInspector {
    return option instanceof ModelInspector
      ? option
      : new ModelInspector(logic, option);
  }

  private constructor(
    private readonly logic: object,
    option: TestInspector | TestInspectOptions
  ) {
    const { inspector, stepDelay = 0 } =
      typeof option === 'function' ? { inspector: option } : option;
    if (typeof inspector !== 'function') {
      throw new Error('inspect.inspector must be a function');
    }
    if (!Number.isFinite(stepDelay) || stepDelay < 0) {
      throw new Error('inspect.stepDelay must be a non-negative number');
    }
    this.inspector = inspector;
    this.stepDelay = stepDelay;
  }

  /** Starts, or restarts, the model for a run. */
  public start(
    snapshot: Snapshot<unknown>,
    microsteps: readonly unknown[]
  ): void {
    let byLogic = modelsByInspector.get(this.inspector);
    if (!byLogic) {
      byLogic = new WeakMap();
      modelsByInspector.set(this.inspector, byLogic);
    }
    let models = byLogic.get(this.logic);
    if (!models) {
      models = [];
      byLogic.set(this.logic, models);
    }
    let model = models.find(({ busy }) => !busy);
    const created = !model;
    if (!model) {
      model = createInspectedModel(this.logic);
      models.push(model);
    }
    model.busy = true;
    model.snapshot = snapshot;
    this.model = model;
    if (created) {
      this.publish(model, {
        type: '@xstate.actor',
        parentRef: undefined,
        id: model.id,
        src: this.logic,
        snapshot
      });
    }
    this.step({ type: XSTATE_INIT }, snapshot, microsteps);
  }

  /**
   * Shows the state the model is in after `event`. With a `stepDelay`, a step
   * that comes before the last one was waited for is shown later, by
   * {@link pace}, so the runner's own checks are never held up.
   */
  public step(
    event: { readonly type: string },
    snapshot: Snapshot<unknown>,
    microsteps: readonly unknown[] = [],
    effects: readonly unknown[] = []
  ): void {
    const { model } = this;
    if (!model) return;
    const show = () => this.show(model, event, snapshot, microsteps, effects);
    if (this.stepDelay > 0 && this.unpaced) {
      this.queue.push(show);
    } else {
      this.unpaced = true;
      show();
    }
  }

  private show(
    model: InspectedModel,
    event: { readonly type: string },
    snapshot: Snapshot<unknown>,
    microsteps: readonly unknown[],
    effects: readonly unknown[]
  ): void {
    // The next run restarts this actor. Viewers reload the chart of an actor
    // that finished and came back, so only a failure ends it.
    if (snapshot.status === 'done' || snapshot.status === 'stopped') {
      snapshot = { ...snapshot, status: 'active' } as Snapshot<unknown>;
    }
    model.snapshot = snapshot;
    this.publish(model, {
      type: '@xstate.transition',
      eventType: event.type,
      event,
      sourceRef: undefined,
      targetRef: model.ref,
      snapshot,
      microsteps,
      actions: effects.map((effect) => {
        const { type, params } = effect as { type: string; params?: unknown };
        return { type, params };
      }),
      sent: [],
      rejections: []
    });
  }

  /**
   * Ends the run. A run that did not pass marks the model as failed in
   * `snapshot`, the state it reached.
   */
  public end({
    passed,
    snapshot,
    failure
  }: {
    readonly passed: boolean;
    readonly snapshot: Snapshot<unknown> | undefined;
    readonly failure?: Error & { readonly summary?: string };
  }): void {
    const { model } = this;
    if (!model) return;
    for (const show of this.queue.splice(0)) show();
    this.unpaced = false;
    if (!passed) {
      this.step(
        {
          type: 'test.failed',
          message: failure?.summary ?? 'The run did not finish'
        } as never,
        {
          ...(snapshot ?? model.snapshot),
          status: 'error',
          error: failure
        } as Snapshot<unknown>
      );
    }
    this.unpaced = false;
    model.busy = false;
    this.model = undefined;
  }

  /** Waits for each step shown since the last call, on the host's clock. */
  public async pace(): Promise<void> {
    if (this.stepDelay > 0) {
      while (this.unpaced) {
        await new Promise<void>((resolve) => {
          hostSetTimeout(resolve, this.stepDelay);
        });
        const show = this.queue.shift();
        if (show) show();
        else this.unpaced = false;
      }
    }
  }

  private publish(model: InspectedModel, event: object): void {
    if (this.failed) return;
    try {
      this.inspector({
        ...event,
        rootId: model.ref.sessionId,
        actorRef: model.ref
      } as unknown as InspectionEvent);
    } catch (error) {
      // Watching a test must not change its result.
      this.failed = true;
      console.warn('The test inspector threw and was turned off:', error);
    }
  }
}

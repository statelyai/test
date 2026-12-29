import type { EventObject, Snapshot } from 'xstate';
import { hostSetImmediate, hostSetTimeout } from './engine/hostTimers.ts';
import type {
  TestSut,
  TestSutContext,
  TestSutSession
} from './engine/index.ts';

/** @experimental */
export interface TestTimingOptions {
  /**
   * The most events and clock advances a call is held back for before it runs
   * on its own. Each call draws its own delay from `0` to `maxHold`. Defaults
   * to `4`.
   */
  readonly maxHold?: number;
  /**
   * How often a lost call never runs at all, from `0` to `1`, instead of
   * running late with nobody listening. Defaults to `0.5`.
   */
  readonly dropRatio?: number;
  /**
   * Lets work that already started make progress while a step waits for a
   * result, such as `() => vi.advanceTimersByTimeAsync(1)` when the system
   * under test runs on fake timers. The model's clock does not move with it.
   */
  readonly tick?: () => unknown;
  /**
   * The most times in a row `tick` is called while nothing is held back.
   * Raise it for a system under test that waits longer than this many ticks.
   * Must be a positive integer. Defaults to `10_000`.
   */
  readonly maxTicks?: number;
}

/**
 * One call that a run's timing may hold back.
 *
 * @experimental
 */
export interface TestTimedCall<T> {
  /**
   * Resolves with the call's result. Other held calls may run first, in an
   * order the run's seed decides.
   */
  readonly finish: () => Promise<T>;
  /**
   * Gives up on the result, as when a connection drops. If the call has not
   * started, it either never runs or still runs late.
   */
  readonly lose: () => void;
}

/**
 * Decides when asynchronous work happens in one run, from the run's seed.
 *
 * @experimental
 */
export interface TestTiming {
  /** Starts a call that may be held back for some steps before it runs. */
  readonly call: <T>(run: () => T | Promise<T>, label: string) => TestTimedCall<T>;
  /**
   * Wraps an async function so that each call may be held back twice: before
   * it runs, and before its result (or error) reaches the caller.
   */
  readonly wrap: <TArgs extends unknown[], T>(
    fn: (...args: TArgs) => T | Promise<T>,
    label: string
  ) => (...args: TArgs) => Promise<T>;
  /**
   * Releases held work, in an order the run's seed decides, until `promise`
   * settles. Work that `promise` doesn't need may stay held.
   */
  readonly until: <T>(promise: T | Promise<T>) => Promise<T>;
  /** What was held, released, lost and dropped so far, one line each. */
  readonly log: readonly string[];
}

interface HeldTask {
  readonly name: string;
  readonly order: number;
  turnsLeft: number;
  readonly release: () => void;
}

/** A number in `[0, 1)` that depends only on `seed` and `key`. */
function draw(seed: number, key: string): number {
  let hash = (seed ^ 0x811c9dc5) >>> 0;
  for (let index = 0; index < key.length; index++) {
    hash = Math.imul(hash ^ key.charCodeAt(index), 0x01000193);
  }
  // FNV-1a barely mixes its last characters into the high bits, and keys often
  // differ only there, so finish with murmur3's avalanche.
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) / 2 ** 32;
}

/** Lets promise callbacks run, on the host's own timers. */
const macrotask = () =>
  new Promise<void>((resolve) => {
    if (hostSetImmediate) hostSetImmediate(resolve);
    else hostSetTimeout(resolve, 0);
  });

/**
 * Every decision is drawn from the seed and the name of the call it is about
 * (`PUT A#2`), not from one shared sequence of random numbers. Removing an
 * unrelated event while shrinking then leaves the other calls' timing alone.
 */
class SeededTiming implements TestTiming {
  public readonly log: string[] = [];
  private held: HeldTask[] = [];
  private readonly counts = new Map<string, number>();
  private readonly waiting = new Set<{ settling: boolean }>();
  private pumping: Promise<void> | undefined;
  private step = 0;
  /** Resumes a pump that waits for something to change. */
  private wake: () => void = () => {};
  private during = 'start';

  constructor(
    private readonly seed: number,
    private readonly options: TestTimingOptions
  ) {}

  public readonly call = <T>(
    run: () => T | Promise<T>,
    label: string
  ): TestTimedCall<T> => {
    const { task, released } = this.hold(label);
    const result = released.then(run);
    // A call nobody finishes may still fail; that is not an unhandled error.
    result.catch(() => {});
    return {
      finish: () => this.until(result),
      lose: () => {
        const waiting = this.held.includes(task);
        const dropped =
          waiting &&
          draw(this.seed, `${task.name}:drop`) < (this.options.dropRatio ?? 0.5);
        if (dropped) this.held = this.held.filter((other) => other !== task);
        this.note(
          dropped
            ? `${task.name} dropped before it ran`
            : `${task.name} lost${waiting ? ', but still on its way' : ' after it ran'}`
        );
      }
    };
  };

  public readonly wrap =
    <TArgs extends unknown[], T>(
      fn: (...args: TArgs) => T | Promise<T>,
      label: string
    ) =>
    async (...args: TArgs): Promise<T> => {
      await this.hold(label).released;
      try {
        return await fn(...args);
      } finally {
        await this.hold(`${label} result`).released;
      }
    };

  public readonly until = async <T>(promise: T | Promise<T>): Promise<T> => {
    const result = Promise.resolve(promise);
    const waiter = { settling: true };
    this.waiting.add(waiter);
    this.wake();
    const done = () => {
      this.waiting.delete(waiter);
      this.wake();
    };
    const settled = result.then(done, done);
    // Concurrent and nested callers share one pump, so only one place picks
    // what runs. The pump goes on until the last of them is done, so each one
    // stops waiting for it as soon as its own promise settles.
    while (this.waiting.has(waiter)) {
      this.pumping ??= this.pump().finally(() => {
        this.pumping = undefined;
      });
      try {
        await Promise.race([this.pumping, settled]);
      } catch (error) {
        this.waiting.delete(waiter);
        throw error;
      }
    }
    return result;
  };

  /** Names what the run is doing, for the log. */
  public beginStep(name: string): void {
    this.during = name;
  }

  /** Runs after every event and clock advance: releases the calls whose delay is over. */
  public async endStep(): Promise<void> {
    this.step++;
    const due = this.held.filter((task) => task.turnsLeft-- <= 0);
    for (const task of due.sort((a, b) => a.order - b.order)) {
      this.release(task);
    }
    if (due.length) await macrotask();
  }

  private async pump(): Promise<void> {
    const { tick, maxTicks = 10_000 } = this.options;
    // Counts seeded choices only. How often the loop goes round while started
    // work takes real time varies between runs, so it must not affect them.
    let choice = 0;
    let idleTicks = 0;
    while (this.waiting.size) {
      // Work that needs nothing released settles here, also when it starts
      // while the pump is finishing for an earlier caller.
      const waiters = [...this.waiting];
      if (waiters.every((waiter) => waiter.settling)) {
        for (const waiter of waiters) waiter.settling = false;
        choice = 0;
        idleTicks = 0;
        await macrotask();
        continue;
      }
      if (this.held.length) {
        idleTicks = 0;
        const candidates = [...this.held].sort((a, b) => a.order - b.order);
        // One extra choice lets started work run on before anything else does.
        const pick = Math.floor(
          draw(this.seed, `step ${this.step} choice ${choice++}`) *
            (candidates.length + 1)
        );
        if (candidates[pick]) this.release(candidates[pick]);
        else await tick?.();
      } else if (tick && idleTicks < maxTicks) {
        await tick();
        if (++idleTicks === maxTicks) {
          this.note(
            `still waiting after ${maxTicks} ticks, so the clock stopped (see maxTicks)`
          );
        }
      } else {
        // Started work may take real time, such as an actual request. The
        // test's own timeout bounds this wait, as for any other promise.
        await new Promise<void>((resolve) => (this.wake = resolve));
      }
      await macrotask();
    }
  }

  private hold(label: string): { task: HeldTask; released: Promise<void> } {
    const count = (this.counts.get(label) ?? 0) + 1;
    this.counts.set(label, count);
    const name = `${label}#${count}`;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const task: HeldTask = {
      name,
      order: draw(this.seed, `${name}:order`),
      turnsLeft: Math.floor(
        draw(this.seed, `${name}:hold`) * ((this.options.maxHold ?? 4) + 1)
      ),
      release
    };
    this.held.push(task);
    this.wake();
    this.note(`${name} waiting`);
    return { task, released };
  }

  private release(task: HeldTask): void {
    this.held = this.held.filter((other) => other !== task);
    this.note(`${task.name} released`);
    task.release();
  }

  private note(line: string): void {
    this.log.push(`${this.during}: ${line}`);
  }
}

/** @experimental */
export interface TimedTestSut<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> extends Omit<TestSut<TSnapshot, TEvent>, 'create'> {
  readonly create: (
    context: TestSutContext<TSnapshot, TEvent> & { readonly timing: TestTiming }
  ) =>
    | TestSutSession<TSnapshot, TEvent>
    | Promise<TestSutSession<TSnapshot, TEvent>>;
}

/**
 * Gives each run of a system under test its own timing: calls made through
 * `context.timing` may be held back for some steps, run in a different order,
 * or get lost. The model doesn't change; it still only says what is correct.
 *
 * All timing comes from the run's seed, so `replayTest()` repeats it from the
 * failure's fixture. The failure message lists when each call ran.
 *
 * @experimental
 */
export function withTiming<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
>(
  sut: TimedTestSut<TSnapshot, TEvent>,
  options: TestTimingOptions = {}
): TestSut<TSnapshot, TEvent> {
  const { maxTicks } = options;
  if (maxTicks !== undefined && !(Number.isInteger(maxTicks) && maxTicks > 0)) {
    throw new Error('maxTicks must be a positive integer');
  }
  let failedLog: readonly string[] | undefined;
  /** The run that has started and not ended yet. */
  let current: SeededTiming | undefined;
  // A run that timed out may never reach `dispose()`, so it is still current
  // when the next one starts, or when the property is complete.
  const saveTimedOutLog = () => {
    if (current) failedLog = [...current.log];
    current = undefined;
  };
  return {
    // Hooks are bound one by one, so a SUT or session may be a class instance.
    projectModel: sut.projectModel?.bind(sut),
    projectSut: sut.projectSut?.bind(sut),
    accepted: sut.accepted?.bind(sut),
    equivalent: sut.equivalent?.bind(sut),
    agreement: sut.agreement,
    create: async (context) => {
      saveTimedOutLog();
      const timing = new SeededTiming(context.seed, options);
      current = timing;
      const step = async <T>(name: string, run: () => Promise<T>) => {
        timing.beginStep(name);
        try {
          return await run();
        } finally {
          await timing.endStep();
        }
      };
      // `create()` and `send()` may depend on held calls, so those are released
      // while they run. The other hooks only observe the SUT or move its clock:
      // releasing calls whenever one of them takes a moment would undo the
      // delays. One that does wait for a held call uses `timing.until()`.
      const end = (passed: boolean) => {
        // A run that ends after a later one started has nothing left to report.
        if (current !== timing) return;
        if (!passed) failedLog = [...timing.log];
        current = undefined;
      };
      const session = await timing
        .until((async () => sut.create({ ...context, timing }))())
        .catch((error: unknown) => {
          end(false);
          throw error;
        });
      return {
        send: (event, sendContext) =>
          step(event.type, () =>
            timing.until((async () => session.send(event, sendContext))())
          ),
        advance:
          session.advance &&
          ((milliseconds) =>
            step(`advance ${milliseconds}ms`, async () =>
              session.advance!(milliseconds)
            )),
        states: session.states,
        receive: session.receive?.bind(session),
        read: session.read?.bind(session),
        settle: session.settle?.bind(session),
        checkpoint: session.checkpoint?.bind(session),
        stop: session.stop?.bind(session),
        check: session.check?.bind(session),
        dispose: async (result) => {
          // Ends the run only after its disposal, which may make timed calls
          // too, and may fail or time out after a run that passed.
          try {
            await session.dispose?.(result);
          } catch (error) {
            end(false);
            throw error;
          }
          // The last failing attempt is the counterexample that gets reported.
          end(result.passed);
        }
      };
    },
    complete: async (result) => {
      const { failure } = result;
      saveTimedOutLog();
      if (failure instanceof Error && failedLog?.length) {
        failure.message += `\n\nTiming of held calls:\n${failedLog
          .map((line) => `  ${line}`)
          .join('\n')}`;
      }
      failedLog = undefined;
      await sut.complete?.(result);
    }
  };
}

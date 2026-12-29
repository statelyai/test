import * as fc from 'fast-check';
import { createAsyncLogic, createMachine, setup, types } from 'xstate';
import { propertyTest } from '../src/index.ts';

const machine = createMachine({
  schemas: { events: { GO: types<{}>() } },
  on: { GO: () => ({}) }
});

const never = () => new Promise<never>(() => {});

const campaign = (sut: any, options: object = {}) =>
  propertyTest(machine, {
    seed: 1,
    numRuns: 5,
    timeout: 50,
    endOnFailure: true,
    events: { GO: fc.constant({}) },
    sut,
    ...options
  });

describe('runs that exceed their time limit', () => {
  it.each(['send', 'read', 'settle'])(
    'are disposed when %s never settles',
    async (hook) => {
      const disposed: boolean[] = [];
      await expect(
        campaign({
          create: () => ({
            send: () => {},
            read: () => null,
            [hook]: never,
            dispose: ({ passed }: { passed: boolean }) => disposed.push(passed)
          }),
          projectModel: () => null
        })
      ).rejects.toThrow('Property timeout');
      expect(disposed).toEqual([false]);
    }
  );

  it('are disposed when the time limit interrupts the campaign', async () => {
    const disposed: boolean[] = [];
    let runs = 0;
    await campaign(
      {
        create: () => {
          const stuck = ++runs === 2;
          return {
            send: () => (stuck ? never() : undefined),
            dispose: ({ passed }: { passed: boolean }) => disposed.push(passed)
          };
        }
      },
      { timeout: undefined, interruptAfterTimeLimit: 200 }
    );
    expect(disposed).toEqual([true, false]);
  });

  it('dispose every attempt once while shrinking', async () => {
    let created = 0;
    const disposed: number[] = [];
    await expect(
      campaign(
        {
          create: () => {
            const id = ++created;
            return { send: never, dispose: () => disposed.push(id) };
          }
        },
        { endOnFailure: false }
      )
    ).rejects.toThrow('Property timeout');
    expect(created).toBeGreaterThan(1);
    expect([...disposed].sort((a, b) => a - b)).toEqual(
      Array.from({ length: created }, (_, index) => index + 1)
    );
  });

  it('dispose a session that is created too late, and send it nothing', async () => {
    let finishCreate!: () => void;
    const created = new Promise<void>((resolve) => (finishCreate = resolve));
    let onDispose!: () => void;
    const disposed = new Promise<void>((resolve) => (onDispose = resolve));
    const send = vi.fn();
    await expect(
      campaign({
        create: async () => {
          await created;
          return { send, dispose: onDispose };
        }
      })
    ).rejects.toThrow('Property timeout');
    finishCreate();
    await disposed;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(send).not.toHaveBeenCalled();
  });

  it('stop at their next command when a slow hook settles after all', async () => {
    let finishSend!: () => void;
    const sent = new Promise<void>((resolve) => (finishSend = resolve));
    const send = vi.fn(() => sent);
    const dispose = vi.fn();
    await expect(
      campaign({ create: () => ({ send, dispose }) }, { maxCommands: 20 })
    ).rejects.toThrow('Property timeout');
    finishSend();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(send).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('still report the time limit when dispose fails or never settles', async () => {
    const fail = () => {
      throw new Error('still open');
    };
    for (const dispose of [never, fail]) {
      await expect(
        campaign({ create: () => ({ send: never, dispose }) })
      ).rejects.toThrow('Property timeout');
    }
  });

  it('dispose the reference session too', async () => {
    const dispose = vi.fn();
    await expect(
      campaign(
        { create: () => ({ send: never }) },
        {
          reference: {
            create: () => ({ transition: () => {}, read: () => null, dispose }),
            projectModel: () => null
          }
        }
      )
    ).rejects.toThrow('Property timeout');
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('dispose the reference session when the SUT never finishes disposing', async () => {
    const dispose = vi.fn();
    await expect(
      campaign(
        { create: () => ({ send: never, dispose: never }) },
        {
          reference: {
            create: () => ({ transition: () => {}, read: () => null, dispose }),
            projectModel: () => null
          }
        }
      )
    ).rejects.toThrow('Property timeout');
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('do not start the SUT when the reference is created too late', async () => {
    let finishCreate!: () => void;
    const created = new Promise<void>((resolve) => (finishCreate = resolve));
    let onDispose!: () => void;
    const disposed = new Promise<void>((resolve) => (onDispose = resolve));
    const createSut = vi.fn(never);
    await expect(
      campaign(
        { create: createSut },
        {
          reference: {
            create: async () => {
              await created;
              return {
                transition: () => {},
                read: () => null,
                dispose: onDispose
              };
            },
            projectModel: () => null
          }
        }
      )
    ).rejects.toThrow('Property timeout');
    finishCreate();
    await disposed;
    expect(createSut).not.toHaveBeenCalled();
  });

  it('do not use up the time limit of the next attempt with their cleanup', async () => {
    let open = 0;
    let commands: string | undefined;
    await expect(
      campaign(
        {
          create: () => {
            let stuck = false;
            open++;
            return {
              send: () => {
                stuck = true;
                return never();
              },
              dispose: async () => {
                if (stuck) {
                  await new Promise((resolve) => setTimeout(resolve, 120));
                }
                open--;
              }
            };
          }
        },
        {
          endOnFailure: false,
          reporter: (details: fc.RunDetails<[unknown]>) => {
            // Prints the commands that ran.
            commands = String(details.counterexample![0]);
          }
        }
      )
    ).rejects.toThrow('Property timeout');
    // An attempt without commands passes, so shrinking keeps the one that hangs.
    expect(commands).toContain('GO');
    expect(open).toBe(0);
  });

  it('dispose the reference session when the time runs out during cleanup', async () => {
    const dispose = vi.fn();
    const disposeSut = vi.fn(never);
    await expect(
      campaign(
        { create: () => ({ send: () => {}, dispose: disposeSut }) },
        {
          reference: {
            create: () => ({ transition: () => {}, read: () => null, dispose }),
            projectModel: () => null
          }
        }
      )
    ).rejects.toThrow('Property timeout');
    expect(disposeSut).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ passed: false })
    );
  });

  it('do not listen to a disposed session for output', async () => {
    let finishSend!: () => void;
    const sent = new Promise<void>((resolve) => (finishSend = resolve));
    let disposed = false;
    const receivedLate = vi.fn();
    await expect(
      campaign(
        {
          create: () => ({
            send: () => sent,
            receive: () => {
              if (disposed) receivedLate();
              return never();
            },
            dispose: () => {
              disposed = true;
            }
          })
        },
        { numRuns: 1 }
      )
    ).rejects.toThrow('Property timeout');
    expect(disposed).toBe(true);
    finishSend();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(receivedLate).not.toHaveBeenCalled();
  });

  it('abort the receive they wait for before they are disposed', async () => {
    const flip = createMachine({
      schemas: { events: { GO: types<{}>(), DONE: types<{}>() } },
      initial: 'idle',
      states: {
        idle: { on: { GO: { target: 'waiting' } } },
        waiting: { on: { DONE: { target: 'idle' } } }
      }
    });
    let signal: AbortSignal | undefined;
    const abortedAtDisposal: (boolean | undefined)[] = [];
    await expect(
      propertyTest(flip, {
        seed: 1,
        numRuns: 5,
        // Leaves time to reach `receive`, which itself gives up after 1,000ms.
        timeout: 500,
        endOnFailure: true,
        events: { GO: fc.constant({}) },
        sut: {
          create: () => {
            let sent = false;
            return {
              send: () => {
                sent = true;
              },
              receive: (context: { signal: AbortSignal }) => {
                signal = context.signal;
                return never();
              },
              dispose: () => {
                if (sent) abortedAtDisposal.push(signal?.aborted);
              }
            };
          }
        }
      })
    ).rejects.toThrow('Property timeout');
    expect(abortedAtDisposal).toEqual([true]);
  });

  it('leave the outcomes of a later attempt alone when they end late', async () => {
    const order = setup({
      schemas: { events: { GO: types<{}>() } },
      actors: { charge: createAsyncLogic({ run: never }) }
    }).createMachine({
      initial: 'idle',
      states: {
        idle: { on: { GO: { target: 'charging' } } },
        charging: {
          invoke: {
            src: 'charge',
            onDone: { target: 'paid' },
            onError: { target: 'broken' }
          }
        },
        paid: { on: { GO: { target: 'charging' } } },
        broken: {}
      }
    });
    let finishSend!: () => void;
    const sent = new Promise<void>((resolve) => (finishSend = resolve));
    let attempts = 0;
    let laterSends = 0;
    const reached = new Set<unknown>();
    await expect(
      propertyTest(order, {
        seed: 1,
        numRuns: 5,
        timeout: 200,
        maxCommands: 20,
        mode: 'executed',
        events: { GO: fc.constant({}) },
        outcomes: { charge: fc.constant({ ok: true as const, output: 1 }) },
        invariant: ({ snapshot }) => {
          reached.add(snapshot.value);
        },
        sut: {
          create: async () => {
            const first = ++attempts === 1;
            if (attempts === 3) {
              // The first attempt goes on, and ends, during this one. The
              // second has no commands: that is what shrinking tries first.
              finishSend();
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            let sends = 0;
            return {
              send: () => {
                if (attempts === 3) laterSends++;
                // Shrinking keeps a send only if another one comes after it.
                return first && ++sends === 2 ? sent : undefined;
              }
            };
          }
        }
      })
    ).rejects.toThrow('Property timeout');
    expect(laterSends).toBeGreaterThan(0);
    expect(reached).not.toContain('broken');
  });
});

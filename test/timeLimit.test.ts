import * as fc from 'fast-check';
import { createMachine, types } from 'xstate';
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
});

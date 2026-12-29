/**
 * Unit tests for task 3.5 of 010-workflow-self-service-forms (design D1): each organization has its
 * own runner of jq, in a set with a limit. They cover "A slow form of another organization" of
 * `specs/workflows/spec.md`.
 */
import { ExpressionError, type JqRunner } from '@tayzu/expressions';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFormRunners } from './form-runners.js';

type Runners = ReturnType<typeof createFormRunners>;

/** Runners that do nothing, and the owners of the ones that were closed. */
function fakes() {
  const created: string[] = [];
  const closed: string[] = [];
  const create = (owner: string): JqRunner => {
    created.push(owner);
    return {
      compile: () => Promise.resolve(undefined),
      evaluate: () => Promise.resolve([]),
      close: () => {
        closed.push(owner);
        return Promise.resolve();
      },
    };
  };
  return { created, closed, create };
}

const touch = (runners: Runners, tenantId: string) =>
  runners.use(tenantId, (jq) => Promise.resolve(jq));

/** Uses the runner of `tenantId` until `release`. */
async function hold(runners: Runners, tenantId: string) {
  let release = (): void => undefined;
  let done: Promise<void> = Promise.resolve();
  const jq = await new Promise<JqRunner>((resolve, reject) => {
    done = runners.use(tenantId, (runner) => {
      resolve(runner);
      return new Promise<void>((finish) => (release = finish));
    });
    done.catch(reject);
  });
  return {
    jq,
    release: () => {
      release();
      return done;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('a runner for each organization (010, 3.5)', () => {
  it('is created with its owner, used again, and gives what the work gives', async () => {
    const { created, create } = fakes();
    const runners = createFormRunners({ create });
    expect(runners.size).toBe(0);

    const first = await hold(runners, 'one');
    expect(await touch(runners, 'one')).toBe(first.jq);
    await first.release();
    expect(await touch(runners, 'one')).toBe(first.jq);
    expect(await touch(runners, 'two')).not.toBe(first.jq);
    expect(await runners.use('two', () => Promise.resolve(7))).toBe(7);

    expect(created).toEqual(['one', 'two']);
    expect(runners.size).toBe(2);
  });

  it('A slow form of another organization: the others do not wait for it', async () => {
    const runners = createFormRunners({});
    const run = (tenantId: string, program: string, timeoutMs: number) =>
      runners.use(tenantId, (jq) =>
        jq.evaluate({
          program,
          objects: [null],
          timeoutMs,
          maxObjectBytes: 100,
          maxTotalBytes: 100,
        }),
      );
    try {
      let isSlowOver = false;
      const slow = run('slow', 'last(repeat(1))', 2_000).catch((error: unknown) => {
        isSlowOver = true;
        return error;
      });
      expect(await run('other', '1', 10_000)).toEqual([{ type: 'output', text: '1' }]);
      expect(isSlowOver).toBe(false);
      await runners.close();
      expect(await slow).toBeInstanceOf(ExpressionError);
    } finally {
      await runners.close();
    }
  });

  it('there are 20 at most by default', async () => {
    const { closed, create } = fakes();
    const runners = createFormRunners({ create });
    for (let index = 0; index < 21; index += 1) await touch(runners, `t${String(index)}`);
    expect(closed).toEqual(['t0']);
    expect(runners.size).toBe(20);
  });

  it('past the limit it closes the one that was used the longest ago', async () => {
    const { created, closed, create } = fakes();
    const runners = createFormRunners({ max: 2, create });
    for (const tenantId of ['one', 'two', 'one', 'three']) await touch(runners, tenantId);
    expect(closed).toEqual(['two']);

    await touch(runners, 'two');
    expect(closed).toEqual(['two', 'one']);
    expect(created).toEqual(['one', 'two', 'three', 'two']);
    expect(runners.size).toBe(2);
  });

  it('never closes one that is in use, and with all of them in use a new one is busy', async () => {
    const { created, closed, create } = fakes();
    const runners = createFormRunners({ max: 2, create });
    const one = await hold(runners, 'one');
    await touch(runners, 'two');
    const three = await hold(runners, 'three');
    expect(closed).toEqual(['two']);

    const work = vi.fn(() => Promise.resolve());
    const refused = runners.use('four', work);
    await expect(refused).rejects.toBeInstanceOf(ExpressionError);
    await expect(refused).rejects.toMatchObject({ code: 'busy' });
    expect(work).not.toHaveBeenCalled();
    expect(created).toEqual(['one', 'two', 'three']);
    // One that has its runner goes on.
    expect(await touch(runners, 'one')).toBe(one.jq);

    await three.release();
    await touch(runners, 'four');
    expect(closed).toEqual(['two', 'three']);
    await one.release();
  });

  it('closes one that is idle for its time, which counts from the last use', async () => {
    vi.useFakeTimers();
    const { created, closed, create } = fakes();
    const runners = createFormRunners({ create });
    await touch(runners, 'one');
    await vi.advanceTimersByTimeAsync(40_000);
    await touch(runners, 'one');
    await vi.advanceTimersByTimeAsync(59_000);
    expect(closed).toEqual([]);

    // Twice its time at most, for one that looks every so often.
    await vi.advanceTimersByTimeAsync(61_000);
    expect(closed).toEqual(['one']);
    expect(runners.size).toBe(0);

    await touch(runners, 'one');
    expect(created).toEqual(['one', 'one']);
    await runners.close();
  });

  it('does not close one that is in use, also when another use of it is over', async () => {
    vi.useFakeTimers();
    const { closed, create } = fakes();
    const runners = createFormRunners({ idleMs: 1_000, create });
    const one = await hold(runners, 'one');
    await touch(runners, 'one');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(closed).toEqual([]);

    await one.release();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(closed).toEqual(['one']);
  });

  it('a work that fails leaves its runner idle, and good for the next one', async () => {
    const { created, closed, create } = fakes();
    const runners = createFormRunners({ max: 1, create });
    const failure = new Error('It failed');
    await expect(runners.use('one', () => Promise.reject(failure))).rejects.toBe(failure);
    await touch(runners, 'one');
    expect(created).toEqual(['one']);

    await expect(runners.use('one', () => Promise.reject(failure))).rejects.toBe(failure);
    await touch(runners, 'two');
    expect(closed).toEqual(['one']);
  });

  it('close closes all of them, also one in use, and nothing works after it', async () => {
    const { created, closed, create } = fakes();
    const runners = createFormRunners({ create });
    await touch(runners, 'one');
    const two = await hold(runners, 'two');
    await runners.close();
    expect(closed.toSorted()).toEqual(['one', 'two']);
    expect(runners.size).toBe(0);
    await two.release();

    const work = vi.fn(() => Promise.resolve());
    await expect(runners.use('one', work)).rejects.toThrow();
    expect(work).not.toHaveBeenCalled();
    expect(created).toEqual(['one', 'two']);
  });
});

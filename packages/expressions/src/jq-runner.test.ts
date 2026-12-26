/**
 * What several runners of one process share (006 design D8). What one of them does is in the tests
 * of the mapping and of the templates.
 */
import type { Worker } from 'node:worker_threads';

import { afterEach, describe, expect, it } from 'vitest';

import { createJqRunner, type JqRunner } from './index.js';

const LIMITS = { timeoutMs: 1_000, maxObjectBytes: 1_024, maxTotalBytes: 1_024 } as const;
const ENDLESS = 'last(repeat(1))';

const runners: JqRunner[] = [];

function runner(owner?: string): JqRunner {
  const created = createJqRunner(owner);
  runners.push(created);
  return created;
}

afterEach(async () => {
  await Promise.all(runners.splice(0).map((open) => open.close()));
});

describe('several runners', () => {
  it('evaluate three at once, and the next one waits with its time intact', async () => {
    const starts = new Map<string, number>();
    const evaluate = (name: string, program: string) =>
      runner().evaluate({
        ...LIMITS,
        program,
        objects: [null],
        onStart: () => starts.set(name, performance.now()),
      });

    const slow = ['first', 'second', 'third'].map((name) => evaluate(name, ENDLESS));
    const fourth = evaluate('fourth', '1');
    const ended = await Promise.allSettled(slow);

    expect(ended.map(({ status }) => status)).toEqual(['rejected', 'rejected', 'rejected']);
    expect(await fourth).toEqual([{ type: 'output', text: '1' }]);
    expect([...starts.keys()]).toEqual(['first', 'second', 'third', 'fourth']);
    const waited = (name: string) => (starts.get(name) ?? 0) - (starts.get('first') ?? 0);
    expect(waited('third')).toBeLessThan(500);
    expect(waited('fourth')).toBeGreaterThan(900);
  }, 20_000);

  it('one tenant with slow evaluations leaves a place for the others', async () => {
    const slow = [1, 2, 3].map(() =>
      runner('a tenant').evaluate({ ...LIMITS, program: ENDLESS, objects: [null] }),
    );
    const startedAt = performance.now();
    const other = await runner('another').evaluate({ ...LIMITS, program: '1', objects: [null] });

    expect(other).toEqual([{ type: 'output', text: '1' }]);
    expect(performance.now() - startedAt).toBeLessThan(900);
    const ended = await Promise.allSettled(slow);
    expect(ended.map(({ status }) => status)).toEqual(['rejected', 'rejected', 'rejected']);
  }, 20_000);

  it('one that is closed while it waits gives its place to the next one', async () => {
    const slow = [runner(), runner(), runner()].map((open) =>
      open.evaluate({ ...LIMITS, program: ENDLESS, objects: [null] }),
    );
    const closed = runner();
    const waiting = closed.evaluate({ ...LIMITS, program: '1', objects: [null] });
    const next = runner().evaluate({ ...LIMITS, program: '2', objects: [null] });
    await closed.close();

    await expect(waiting).rejects.toMatchObject({ code: 'failed' });
    await Promise.allSettled(slow);
    expect(await next).toEqual([{ type: 'output', text: '2' }]);
  }, 20_000);

  it('an output that is too large is not an answer, whatever its characters', async () => {
    const outputs = await runner().evaluate({
      program: '. as $n | "ñ" * $n',
      objects: [40, 60, 0],
      timeoutMs: 5_000,
      maxObjectBytes: 100,
      maxTotalBytes: 1_000,
    });

    expect(outputs).toMatchObject([
      { type: 'output', text: JSON.stringify('ñ'.repeat(40)) },
      { type: 'too_large' },
      { type: 'output' },
    ]);
  });

  it('one that uses much memory gives it back before the next one starts', async () => {
    const threads: Worker[] = [];
    const onWorker = (thread: Worker) => threads.push(thread);
    process.on('worker', onWorker);
    try {
      /** A thread that ended has the number -1, and its memory went with it. */
      const alive = () => threads.map(({ threadId }) => threadId !== -1);
      const one = runner('a tenant');
      const evaluate = (program: string) =>
        one.evaluate({ ...LIMITS, timeoutMs: 15_000, program, objects: [null] });

      await evaluate('1');
      await evaluate('2');
      expect(alive()).toEqual([true]);

      const heavy = evaluate('"x" * 80000000 | length');
      let atStart: boolean[] = [];
      const next = runner('a tenant').evaluate({
        ...LIMITS,
        timeoutMs: 15_000,
        program: '3',
        objects: [null],
        onStart: () => {
          atStart = alive();
        },
      });
      expect(await heavy).toEqual([{ type: 'output', text: '80000000' }]);
      expect(await next).toEqual([{ type: 'output', text: '3' }]);
      expect(atStart).toEqual([false]);
    } finally {
      process.off('worker', onWorker);
    }
  }, 40_000);
});

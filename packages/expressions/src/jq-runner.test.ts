/**
 * What several runners of one process share (006 design D8). What one of them does is in the tests
 * of the mapping and of the templates.
 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Worker } from 'node:worker_threads';

import { afterEach, describe, expect, it, vi } from 'vitest';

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

/** Runs `work` and gives the threads that started in it. */
async function threadsOf(work: () => Promise<void>): Promise<number> {
  let started = 0;
  const onWorker = () => (started += 1);
  process.on('worker', onWorker);
  try {
    await work();
  } finally {
    process.off('worker', onWorker);
  }
  return started;
}

const text = (value: string) => ({ type: 'output', text: value });
const FAILED = { type: 'failed' };
const TOO_LARGE = { type: 'too_large' };

/** Far from every limit but the one that a test is about. */
const WIDE = { timeoutMs: 30_000, maxObjectBytes: 1_024, maxTotalBytes: 1_048_576 } as const;

/** With this number, far more than the 128 MiB of the module at once. jq cannot know it before. */
const REPEATED = '("x" * . | length)';
const ALL_THE_MEMORY = 1e9;

/**
 * An empty list of 3 bytes takes about 270 bytes in jq, so one of these takes about 14 MiB, and 20
 * together twice the 128 MiB of the module.
 */
const LARGE = Array.from({ length: 50_000 }, () => []);

/** 056 design D3: up to 50 objects go to jq in one call. */
describe('objects in groups (056, 2.1)', () => {
  it('A bad object in a group: only that object fails, in any position of three groups', async () => {
    const good = (index: number) => ({ value: index });
    const objects: unknown[] = Array.from({ length: 120 }, (_, index) => good(index));
    const expected: unknown[] = objects.map((_, index) => text(String(index)));
    for (const [index, action, output] of [
      [0, 'error', FAILED],
      [7, 'error_null', FAILED],
      [20, 'empty', FAILED],
      [49, 'large', TOO_LARGE],
      [50, 'large', TOO_LARGE],
      [51, 'error', FAILED],
      [119, 'halt', FAILED],
    ] as const) {
      objects[index] = { action };
      expected[index] = output;
    }

    const outputs = await runner().evaluate({
      ...WIDE,
      program: `if .action == "error" then error("bad")
        elif .action == "error_null" then error(null)
        elif .action == "empty" then empty
        elif .action == "halt" then halt
        elif .action == "large" then "x" * 2000
        else .value end`,
      objects,
    });

    expect(outputs).toEqual(expected);
  });

  it('gives each value as it is alone', async () => {
    const values = [null, false, '', '!', 'null', 'a\nb', 'ñ', [], {}, [null], { a: [1] }, 0.5];
    const outputs = await runner().evaluate({
      ...WIDE,
      program: '. # the end',
      objects: values,
    });
    expect(outputs).toEqual(values.map((value) => text(JSON.stringify(value))));

    const numbers = await runner().evaluate({
      ...WIDE,
      program: 'if . == 0 then 100000000000000000000000001 else . end',
      objects: [0, 1e20, Number.MAX_SAFE_INTEGER],
    });
    expect(numbers).toEqual([
      text('100000000000000000000000001'),
      text('100000000000000000000'),
      text('9007199254740991'),
    ]);
  });

  it('counts the limit of all the outputs in the order of the objects, over every group', async () => {
    // With its quotes, each one takes 100 bytes, and the short ones 10.
    const sizes = Array.from({ length: 110 }, (_, index) => (index === 105 ? 8 : 98));
    const outputs = await runner().evaluate({
      ...WIDE,
      program: '. as $n | "x" * $n',
      objects: sizes,
      maxTotalBytes: 6_050,
    });

    // 60 of 100 bytes fit, and in the 50 that are left only the short one does.
    expect(outputs).toEqual(
      sizes.map((size, index) =>
        index < 60 || index === 105 ? text(JSON.stringify('x'.repeat(size))) : TOO_LARGE,
      ),
    );
  });

  it('A group that is too much together is evaluated again one by one, in a new thread', async () => {
    const small = Array.from({ length: 50 }, () => 7);
    const objects = [...small, ...Array.from({ length: 20 }, () => LARGE), 8];
    const expected = objects.map((object) =>
      text(String(object === LARGE ? LARGE.length : object)),
    );
    const one = runner();

    const started = await threadsOf(async () => {
      const outputs = await one.evaluate({
        ...WIDE,
        program: 'if type == "array" then length else . end',
        objects,
        // Exactly what they take: an output counts once, even if its object is evaluated twice.
        maxTotalBytes: 50 + 20 * 5 + 1,
      });
      expect(outputs).toEqual(expected);
    });

    expect(started).toBe(2);
  }, 40_000);

  it('A second crash fails the page, and the next evaluation works', async () => {
    const one = runner();
    const started = await threadsOf(async () => {
      const page = one.evaluate({ ...WIDE, program: REPEATED, objects: [1, ALL_THE_MEMORY, 3] });
      await expect(page).rejects.toMatchObject({ code: 'out_of_memory' });
    });

    expect(started).toBe(2);
    const next = await one.evaluate({ ...WIDE, program: REPEATED, objects: [1, 2, 3] });
    expect(next).toEqual([text('1'), text('2'), text('3')]);
  }, 40_000);
});

describe('the time of a page (056, 2.2)', () => {
  it('an expression that does not end for one object takes the limit once', async () => {
    const one = runner();
    let startedAt = 0;
    const started = await threadsOf(async () => {
      const page = one.evaluate({
        ...WIDE,
        timeoutMs: 1_500,
        program: `if . == 2 then ${ENDLESS} else . end`,
        objects: [1, 2, 3],
        onStart: () => (startedAt = performance.now()),
      });
      await expect(page).rejects.toMatchObject({ code: 'timeout' });
    });

    const took = performance.now() - startedAt;
    // A second attempt needs a new thread, whatever the machine takes.
    expect(started).toBe(1);
    expect(took).toBeGreaterThan(1_400);
    expect(took).toBeLessThan(3_000);
  }, 20_000);

  it('covers both attempts of a group that crashes', async () => {
    // It waits by the clock, and then crashes: 600 ms fit in the limit once and not twice.
    const page = runner().evaluate({
      ...WIDE,
      timeoutMs: 1_000,
      program: `if . == 1 then (now as $start | until(now - $start > 0.6; .)) else ${REPEATED} end`,
      objects: [1, ALL_THE_MEMORY],
    });

    await expect(page).rejects.toMatchObject({ code: 'timeout' });
  }, 20_000);
});

describe('the instance loaded ahead (056, 2.3)', () => {
  it('Nothing passes from one evaluation to another', async () => {
    const one = runner();
    const evaluate = (program: string, objects: readonly unknown[]) =>
      one.evaluate({ ...WIDE, program, objects });

    const started = await threadsOf(async () => {
      expect(await evaluate('def left: 1; left', [1, 2])).toEqual([text('1'), text('1')]);
      expect(await evaluate('left', [1, 2])).toEqual([FAILED, FAILED]);
      expect(await evaluate('1 as $left | $left', [1])).toEqual([text('1')]);
      expect(await evaluate('$left', [1])).toEqual([FAILED]);
      expect(await evaluate('halt', [1, 2])).toEqual([FAILED, FAILED]);
      expect(await evaluate('error("left")', [1, 2])).toEqual([FAILED, FAILED]);
      expect(await evaluate('input', [1])).toEqual([FAILED]);
      expect(await evaluate('.', [3, 4])).toEqual([text('3'), text('4')]);
    });

    expect(started).toBe(1);
  });
});

describe('the memory of large results (056 task 2.1)', () => {
  it('a group of them does not take that of all of them together', async () => {
    const program = fileURLToPath(new URL('./__fixtures__/large-outputs.ts', import.meta.url));

    // A process of its own: nobody can measure one thread.
    const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', program]);

    const { given, tooLarge, peak } = JSON.parse(stdout) as Record<string, number>;
    // Eight of 1 MiB would fit, and each one has its two quotation marks too.
    expect({ given, tooLarge }).toEqual({ given: 8, tooLarge: 42 });
    // With the limit it takes less than 200, and without it more than 350.
    expect(peak).toBeLessThan(320);
  }, 60_000);
});

/** 010 design D1: a form has one time, and the wait is part of it. */
describe('the time to start (010, 3.5)', () => {
  const one = (program: string) => ({ ...LIMITS, program, objects: [null] });
  const BUSY = { code: 'busy' };

  /** Loaded, so that what takes long is only what a test says. */
  async function loaded(owner?: string): Promise<JqRunner> {
    const created = runner(owner);
    await created.evaluate({ ...one('1'), timeoutMs: 10_000 });
    return created;
  }

  it('one that waits too long for an earlier one of its runner is busy, and never runs', async () => {
    const same = await loaded();
    const order: string[] = [];
    const slow = same.evaluate(one(ENDLESS)).catch(() => order.push('slow'));
    const startedAt = performance.now();
    const onStart = vi.fn();
    const busy = same
      .evaluate({ ...one(ENDLESS), timeoutMs: 10_000, queueMs: 200, onStart })
      .finally(() => order.push('busy'));
    const next = same.evaluate({ ...one('2'), onStart: () => order.push('next') });
    const last = same.evaluate({ ...one('3'), queueMs: 10_000, onStart: () => order.push('last') });

    await expect(busy).rejects.toMatchObject(BUSY);
    expect(performance.now() - startedAt).toBeLessThan(800);
    expect(await next).toEqual([text('2')]);
    expect(await last).toEqual([text('3')]);
    await slow;
    expect(order).toEqual(['busy', 'slow', 'next', 'last']);
    expect(onStart).not.toHaveBeenCalled();
  });

  it('the wait takes from its time when it has an end', async () => {
    const same = await loaded();
    const slow = same.evaluate({ ...one(ENDLESS), timeoutMs: 600 }).catch(() => undefined);
    const startedAt = performance.now();
    const late = same.evaluate({
      ...one(ENDLESS),
      ...{ timeoutMs: 1_000, queueMs: 1_000, endBy: startedAt + 1_000 },
    });

    await expect(late).rejects.toMatchObject({ code: 'timeout' });
    expect(performance.now() - startedAt).toBeLessThan(1_400);
    await slow;
  });

  it('one that waits too long for a place is busy, and does not take one later', async () => {
    const open = await Promise.all([loaded(), loaded(), loaded(), loaded()]);
    const [first, second, third, fourth] = open;
    const slow = [first, second, third].map((each) => each.evaluate(one(ENDLESS)));
    const ended = Promise.allSettled(slow);
    const startedAt = performance.now();
    const onStart = vi.fn();
    const busy = fourth.evaluate({ ...one('1'), queueMs: 200, onStart });
    const next = fourth.evaluate(one('2'));

    await expect(busy).rejects.toMatchObject(BUSY);
    expect(performance.now() - startedAt).toBeLessThan(800);
    expect(await next).toEqual([text('2')]);
    await ended;
    expect(onStart).not.toHaveBeenCalled();

    // The three places are free: each one starts before any other ends.
    let running = 0;
    let most = 0;
    const together = [runner(), runner(), runner()].map((each) =>
      each
        .evaluate({
          ...one('now as $start | until(now - $start > 0.3; .)'),
          timeoutMs: 10_000,
          onStart: () => (most = Math.max(most, (running += 1))),
        })
        .finally(() => (running -= 1)),
    );
    await Promise.all(together);
    expect(most).toBe(3);
  });

  it('the two waits have one time together', async () => {
    const [same, second, third, other] = await Promise.all([
      loaded(),
      loaded(),
      loaded(),
      loaded(),
    ]);
    const long = { ...one(ENDLESS), timeoutMs: 10_000 };
    const ended = Promise.allSettled([
      same.evaluate({ ...one(ENDLESS), timeoutMs: 600 }),
      second.evaluate(long),
      third.evaluate(long),
      // It takes the place that the first one leaves.
      other.evaluate(long),
    ]);
    const startedAt = performance.now();
    await expect(same.evaluate({ ...one('1'), queueMs: 900 })).rejects.toMatchObject(BUSY);
    expect(performance.now() - startedAt).toBeLessThan(1_300);
    await Promise.all([same, second, third, other].map((each) => each.close()));
    await ended;
  });

  it('it is not the time to run: one that started goes on after it', async () => {
    const same = await loaded();
    const program = 'now as $start | until(now - $start > 0.5; .)';
    const outputs = await same.evaluate({ ...one(program), queueMs: 100 });
    expect(outputs).toEqual([text('null')]);
  });
});

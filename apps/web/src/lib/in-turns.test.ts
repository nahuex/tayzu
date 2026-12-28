/** Work that waits for its turn (013 task 6.3, design D5: the numbers of a group, two at a time). */
import { describe, expect, it } from 'vitest';

import { inTurns } from './in-turns.js';

/** Lets everything that is ready go on. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

interface End {
  readonly resolve: (result: string) => void;
  readonly reject: (error: Error) => void;
}

/** Work that says when it starts, and ends when the test says so. */
function works() {
  const started: string[] = [];
  const ends = new Map<string, End>();
  const endOf = (name: string): End => {
    const end = ends.get(name);
    if (end === undefined) throw new Error(`${name} did not start`);
    return end;
  };
  return {
    started,
    work: (name: string) => (): Promise<string> =>
      new Promise((resolve, reject) => {
        started.push(name);
        ends.set(name, { resolve, reject });
      }),
    finish: (name: string): void => {
      endOf(name).resolve(`${name} done`);
    },
    fail: (name: string, error: Error): void => {
      endOf(name).reject(error);
    },
  };
}

describe('inTurns', () => {
  it('runs at most `limit` at once, in order, and gives each result to its caller', async () => {
    const take = inTurns(2);
    const { started, work, finish } = works();
    const results = Promise.all(['a', 'b', 'c', 'd'].map((name) => take(work(name))));
    await settle();
    expect(started).toEqual(['a', 'b']);

    finish('b');
    await settle();
    expect(started).toEqual(['a', 'b', 'c']);

    finish('c');
    await settle();
    expect(started).toEqual(['a', 'b', 'c', 'd']);

    finish('a');
    finish('d');
    expect(await results).toEqual(['a done', 'b done', 'c done', 'd done']);
  });

  it('has every place again when all have ended', async () => {
    const take = inTurns(2);
    const { started, work, finish } = works();
    const before = take(work('a'));
    await settle();
    finish('a');
    await before;

    const after = Promise.all(['b', 'c', 'd'].map((name) => take(work(name))));
    await settle();
    expect(started).toEqual(['a', 'b', 'c']);

    finish('b');
    await settle();
    finish('c');
    finish('d');
    await after;
  });

  it('frees the place of one that fails, and its error reaches only its caller', async () => {
    const take = inTurns(1);
    const { started, work, finish, fail } = works();
    const error = new Error('no');
    const failing = expect(take(work('a'))).rejects.toBe(error);
    const next = take(work('b'));
    await settle();
    expect(started).toEqual(['a']);

    fail('a', error);
    await failing;
    await settle();
    expect(started).toEqual(['a', 'b']);
    finish('b');
    expect(await next).toBe('b done');
  });

  it('frees the place of one that throws before it gives a promise', async () => {
    const take = inTurns(1);
    const error = new Error('no');
    const failing = expect(
      take((): Promise<string> => {
        throw error;
      }),
    ).rejects.toBe(error);

    expect(await take(() => Promise.resolve('next'))).toBe('next');
    await failing;
  });
});

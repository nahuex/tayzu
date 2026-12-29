/** Undo and redo (008 task 3.4, design D4). The keys are of the editor. */
import { describe, expect, it } from 'vitest';

import { begin, change, type History, MAX_CHANGES, redo, undo } from './history.js';

/** `begin(0)`, and then a change to each number from 1. */
function changed(times: number): History<number> {
  let history = begin(0);
  for (let next = 1; next <= times; next += 1) history = change(history, next);
  return history;
}

function repeat<T>(times: number, step: (history: History<T>) => History<T>, from: History<T>) {
  let history = from;
  for (let done = 0; done < times; done += 1) history = step(history);
  return history;
}

describe('history', () => {
  it('begins with nothing to undo or redo', () => {
    expect(begin('a')).toMatchObject({ past: [], now: 'a', future: [] });
  });

  it('goes back and forward, with the same values', () => {
    const [first, second, third] = [{ n: 1 }, { n: 2 }, { n: 3 }];
    const history = change(change(begin(first), second), third);

    const back = undo(undo(history));
    expect(back).toMatchObject({ past: [], future: [second, third] });
    expect(back.now).toBe(first);
    expect(redo(back).now).toBe(second);
    expect(redo(redo(back))).toMatchObject({ past: [first, second], future: [] });
    expect(redo(redo(back)).now).toBe(third);
  });

  it('does not change the history that it gets', () => {
    const history = undo(changed(2));

    change(history, 9);
    undo(history);
    redo(history);

    expect(history).toMatchObject({ past: [0], now: 1, future: [2] });
  });

  it('gives the same history for the same value, and keeps what can be redone', () => {
    const history = undo(changed(2));

    expect(change(history, 1)).toBe(history);
  });

  it('takes an equal value that is another one as a change', () => {
    expect(change(begin({ n: 1 }), { n: 1 }).past).toHaveLength(1);
  });

  it('forgets what was undone when there is a change after it', () => {
    const history = change(undo(changed(3)), 9);

    expect(history).toMatchObject({ past: [0, 1, 2], now: 9, future: [] });
    expect(redo(history)).toBe(history);
  });

  it('gives the same history when there is nothing to undo or redo', () => {
    const history = begin('a');

    expect(undo(history)).toBe(history);
    expect(redo(history)).toBe(history);
  });

  it('keeps 50 changes, and the oldest one goes with the next', () => {
    expect(MAX_CHANGES).toBe(50);
    expect(changed(50).past).toHaveLength(50);
    expect(repeat(50, undo, changed(50)).now).toBe(0);

    const history = changed(51);
    expect(history.past).toHaveLength(50);
    expect(history.past[0]).toBe(1);
    expect(repeat(60, undo, history)).toMatchObject({ past: [], now: 1 });
    expect(repeat(60, redo, repeat(60, undo, history))).toMatchObject({ now: 51, future: [] });
  });
});

describe('a group', () => {
  it('makes one change of the ones in a row', () => {
    const history = ['a', 'ab', 'abc'].reduce(
      (before, next) => change(before, next, 'title'),
      begin(''),
    );

    expect(history).toMatchObject({ past: [''], now: 'abc', future: [] });
    expect(undo(history)).toMatchObject({ past: [], now: '', future: ['abc'] });
  });

  it('is another one when the name is another one', () => {
    const history = change(change(begin(0), 1, 'title'), 2, 'url');

    expect(history).toMatchObject({ past: [0, 1], now: 2 });
  });

  it('ends with a change that has no group', () => {
    const history = change(change(change(begin(0), 1, 'title'), 2), 3, 'title');

    expect(history).toMatchObject({ past: [0, 1, 2], now: 3 });
  });

  it('ends when it is undone', () => {
    const history = change(undo(change(begin(0), 1, 'title')), 2, 'title');

    expect(history).toMatchObject({ past: [0], now: 2, future: [] });
  });

  it('ends when it is redone', () => {
    const history = change(redo(undo(change(begin(0), 1, 'title'))), 2, 'title');

    expect(history).toMatchObject({ past: [0, 1], now: 2, future: [] });
  });

  it('counts as one of the 50', () => {
    let history = changed(49);
    for (let next = 100; next < 200; next += 1) history = change(history, next, 'title');

    expect(history.past).toHaveLength(50);
    expect(history).toMatchObject({ now: 199 });
    expect(history.past[0]).toBe(0);
  });
});

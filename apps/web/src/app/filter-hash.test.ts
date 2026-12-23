/**
 * The filter in the link, after the `#` (005 task 9.1, design D7 and Q10).
 *
 * Assumed API of `./filter-hash.js`:
 *
 * ```ts
 * export function readFilterHash(hash: string):
 *   | { state: 'absent' }
 *   | { state: 'none' }
 *   | { state: 'filter'; filter: unknown }
 *   | { state: 'invalid' };
 * export function filterHash(filter: Filter | undefined): string | undefined;
 * ```
 *
 * Decisions this test pins:
 *
 * - `filterHash` gives the text after the `#`, ready for a link. `readFilterHash` takes the
 *   text with its `#` (the history's) or without it (the router's, already decoded in part).
 * - The limit is 2,000 UTF-16 code units of JSON, before it is encoded, both ways.
 * - Only JSON is read here: whether an object is a filter is for the filter language to say.
 */
import type { Filter } from '@tayzu/catalog/filter';
import { describe, expect, it } from 'vitest';

import { filterHash, readFilterHash } from './filter-hash.js';

const MAX_LENGTH = 2000;

function filterOn(value: string): Filter {
  return { combinator: 'and', rules: [{ property: 'language', operator: '=', value }] };
}

/** A filter whose JSON has exactly `length` characters. */
function filterOfLength(length: number): Filter {
  return filterOn('x'.repeat(length - JSON.stringify(filterOn('')).length));
}

const hashOf = (json: string): string => `#filter=${encodeURIComponent(json)}`;

describe('reading the filter of a link (9.1)', () => {
  it.each(['', '#', '#section', '#other=1', '#myfilter=%7B%7D'])('%j has no filter', (hash) => {
    expect(readFilterHash(hash)).toEqual({ state: 'absent' });
  });

  it.each(['#filter=', 'filter='])('%j says no filter', (hash) => {
    expect(readFilterHash(hash)).toEqual({ state: 'none' });
  });

  it('reads an object as it was written, also one that is not a filter', () => {
    expect(readFilterHash(hashOf('{"rules":7}'))).toEqual({
      state: 'filter',
      filter: { rules: 7 },
    });
  });

  it.each([
    ['malformed JSON', hashOf('{"combinator":')],
    ['a malformed encoding', '#filter=%E0%A4%A'],
    ['a list', hashOf('[]')],
    ['a text', hashOf('"tier"')],
    ['a number', hashOf('7')],
    ['null', hashOf('null')],
    ['__proto__', hashOf('{"__proto__":{"combinator":"and"}}')],
    ['a nested constructor', hashOf('{"combinator":"and","rules":[{"constructor":1}]}')],
    ['a nested prototype', hashOf('{"combinator":"and","rules":[{"value":{"prototype":1}}]}')],
    ['too many characters', hashOf(JSON.stringify(filterOfLength(MAX_LENGTH + 1)))],
  ])('refuses %s', (_name, hash) => {
    expect(readFilterHash(hash)).toEqual({ state: 'invalid' });
  });

  it('counts the characters of the JSON, not those of the link', () => {
    const filter = filterOn('"'.repeat(900));
    const hash = hashOf(JSON.stringify(filter));
    expect(hash.length).toBeGreaterThan(2 * MAX_LENGTH);
    expect(readFilterHash(hash)).toEqual({ state: 'filter', filter });
  });
});

describe('writing the filter of a link (9.1)', () => {
  it('writes no filter as an empty one', () => {
    expect(filterHash(undefined)).toBe('filter=');
  });

  it.each(['payments', '100% #1 & "a=b" \\ %23', 'ñandú 🚀', 'mia@example.com'])(
    'gives %j back',
    (value) => {
      const hash = filterHash(filterOn(value)) ?? '';
      // A link that is pasted somewhere must not end in the middle.
      expect(hash).toMatch(/^filter=[^\s#"<>]+$/);
      const read = { state: 'filter', filter: filterOn(value) };
      expect(readFilterHash(hash)).toEqual(read);
      expect(readFilterHash(`#${hash}`)).toEqual(read);
    },
  );

  it('refuses a filter over the limit, and only over it', () => {
    const longest = filterOfLength(MAX_LENGTH);
    expect(readFilterHash(filterHash(longest) ?? '')).toEqual({ state: 'filter', filter: longest });
    expect(filterHash(filterOfLength(MAX_LENGTH + 1))).toBeUndefined();
  });
});

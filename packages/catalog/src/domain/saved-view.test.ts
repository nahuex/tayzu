/**
 * Assumed API of `./saved-view.js` (047 task 7.1; design D5):
 *
 * ```ts
 * interface SavedViewConfig {
 *   formatVersion: 1;
 *   columns?: LayoutItem[]; // ./layout.js
 *   sort?: LayoutSort; // ./layout.js
 *   pageSize?: number;
 * }
 *
 * function parseSavedViewId(input: unknown): string;
 * function parseSavedViewName(input: unknown): string;
 * function parseSavedViewConfig(input: unknown): SavedViewConfig;
 * ```
 *
 * - The id fails at `/id` and the name at `/name`. The issues of the config are
 *   JSON Pointers into the config document.
 * - The name is trimmed and NFC-normalized, then checked, like the search query
 *   of `./search-query.js`; a control character is refused, and so are a character that
 *   hides or turns text and a name with no visible character (D6, task 14.3).
 * - The config has the limits of the layout, under the same names
 *   (`layout.maxItems`, `layout.maxBytes`). A page size above the maximum fails
 *   as in the list operations: `CATALOG_LIMIT_EXCEEDED`, `pagination.maxPageSize`.
 */
import { describe, expect, it } from 'vitest';
import { isCatalogError, type CatalogError } from './errors.js';
import { defaultCatalogLimits } from './limits.js';
import { parseSavedViewConfig, parseSavedViewId, parseSavedViewName } from './saved-view.js';

/** Tenant text that no error may repeat. */
const MARKER = 'tenant-marker-7f3a';

/** Design D6: the characters that hide or turn text. */
const HIDING_CHARACTERS: readonly [string, string][] = [
  0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x200b, 0x2060, 0xfeff,
].map((code) => [`U+${code.toString(16).toUpperCase()}`, String.fromCodePoint(code)]);

/** Text that needs a zero-width joiner or non-joiner: an emoji and a Persian word. */
const JOINED_TEXTS: readonly [string, string][] = [
  ['an emoji with U+200D', 'Dev \u{1f469}\u200d\u{1f4bb}'],
  ['a Persian word with U+200C', '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645'],
];

const INVISIBLE_TEXTS: readonly [string, string][] = [
  ['only U+200D', '\u200d'],
  ['only spaces and U+200C', ' \u200c \u200c '],
];

const shown = (id: string) => ({ id, hidden: false });
const hidden = (id: string) => ({ id, hidden: true });

function catchError(run: () => unknown): CatalogError {
  let thrown: unknown;
  try {
    run();
  } catch (error: unknown) {
    thrown = error;
  }
  if (!isCatalogError(thrown)) {
    throw new Error(`expected a CatalogError, got ${String(thrown)}`);
  }
  const text = JSON.stringify([thrown.message, thrown.issues, thrown.details]);
  expect(text).not.toContain(MARKER);
  return thrown;
}

function expectInvalid(run: () => unknown, path: string): void {
  const error = catchError(run);
  expect(error.code).toBe('CATALOG_VALIDATION_FAILED');
  expect(error.issues?.map((issue) => issue.path)).toContain(path);
}

function expectLimit(run: () => unknown, limit: string): void {
  const error = catchError(run);
  expect(error.code).toBe('CATALOG_LIMIT_EXCEEDED');
  expect(error.details).toMatchObject({ limit });
}

describe('parseSavedViewId (7.1)', () => {
  it('accepts a UUID', () => {
    const id = '0198c5a2-6f1e-7c3b-9d4a-2b7e5f8a1c60';

    expect(parseSavedViewId(id)).toBe(id);
  });

  it.each<[string, unknown]>([
    ['text', MARKER],
    ['an empty text', ''],
    ['a UUID with no hyphens', '0198c5a26f1e7c3b9d4a2b7e5f8a1c60'],
    ['a UUID in braces', '{0198c5a2-6f1e-7c3b-9d4a-2b7e5f8a1c60}'],
    ['a UUID with a space', ' 0198c5a2-6f1e-7c3b-9d4a-2b7e5f8a1c60'],
    ['a UUID with a line break', '0198c5a2-6f1e-7c3b-9d4a-2b7e5f8a1c60\n'],
    ['a UUID with a letter that is not hexadecimal', '0198c5a2-6f1e-7c3b-9d4a-2b7e5f8a1c6g'],
    ['a number', 1],
    ['a list with a UUID', ['0198c5a2-6f1e-7c3b-9d4a-2b7e5f8a1c60']],
    ['null', null],
    ['undefined', undefined],
  ])('refuses %s', (_label, id) => {
    expectInvalid(() => parseSavedViewId(id), '/id');
  });
});

describe('parseSavedViewName (7.1)', () => {
  it.each([
    ['1 character', 'x'],
    ['80 characters', 'x'.repeat(80)],
    ['spaces, accents and punctuation inside', 'Producción: tier 1 / "crítico"'],
    ['markup, which is only text', '<b>mine</b>'],
  ])('accepts %s', (_label, name) => {
    expect(parseSavedViewName(name)).toBe(name);
  });

  it('trims the name before it counts', () => {
    expect(parseSavedViewName(`  ${'x'.repeat(80)}  `)).toBe('x'.repeat(80));
  });

  it('normalizes the name to NFC, so two equal names are one', () => {
    expect(parseSavedViewName('cafe\u0301')).toBe('caf\u00e9');
  });

  it.each<[string, unknown]>([
    ['an empty name', ''],
    ['only blanks', ' \t\n '],
    ['81 characters', MARKER.padEnd(81, 'x')],
    ['a line break inside', `${MARKER}\nx`],
    ['a null character', `${MARKER}\u0000x`],
    ['a C1 control character', `${MARKER}\u0085x`],
    ['a number', 1],
    ['an object', { en: MARKER }],
    ['null', null],
    ['undefined', undefined],
  ])('refuses %s', (_label, name) => {
    expectInvalid(() => parseSavedViewName(name), '/name');
  });

  it.each(HIDING_CHARACTERS)('refuses %s, which hides or turns text', (_label, character) => {
    expectInvalid(() => parseSavedViewName(`${MARKER}${character}x`), '/name');
  });

  it.each(INVISIBLE_TEXTS)('refuses a name of %s', (_label, name) => {
    expectInvalid(() => parseSavedViewName(name), '/name');
  });

  it.each(JOINED_TEXTS)('accepts %s unchanged', (_label, name) => {
    expect(parseSavedViewName(name)).toBe(name);
  });
});

describe('parseSavedViewConfig (7.1)', () => {
  it('accepts a complete config', () => {
    const config = {
      formatVersion: 1,
      columns: [shown('identifier'), hidden('property:url'), shown('relation:team')],
      sort: { field: 'updatedAt', order: 'desc' },
      pageSize: 100,
    };

    expect(parseSavedViewConfig(config)).toEqual(config);
  });

  it('accepts a config with only its format version', () => {
    expect(parseSavedViewConfig({ formatVersion: 1 })).toEqual({ formatVersion: 1 });
  });

  it.each<[string, unknown]>([
    ['a later version', 2],
    ['version 0', 0],
    ['the version as text', '1'],
    ['null', null],
    ['no version', undefined],
  ])('refuses %s as the format version', (_label, formatVersion) => {
    expectInvalid(() => parseSavedViewConfig({ formatVersion, columns: [] }), '/formatVersion');
  });

  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['text', MARKER],
    ['a list', []],
  ])('refuses %s as the config', (_label, config) => {
    expectInvalid(() => parseSavedViewConfig(config), '');
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['columns that are not a list', { columns: MARKER }, '/columns'],
    ['an item that is null', { columns: [null] }, '/columns/0'],
    ['an item with no id', { columns: [{ hidden: false }] }, '/columns/0/id'],
    ['an item with no hidden', { columns: [{ id: MARKER }] }, '/columns/0/hidden'],
    ['a duplicate id', { columns: [shown(MARKER), hidden(MARKER)] }, '/columns/1/id'],
    ['a hidden `identifier`', { columns: [hidden('identifier')] }, '/columns/0/hidden'],
    ['a sort that is text', { sort: MARKER }, '/sort'],
    ['a sort with no field', { sort: { order: 'asc' } }, '/sort/field'],
    ['an unknown order', { sort: { field: 'title', order: MARKER } }, '/sort/order'],
    ['an unknown key', { [MARKER]: 1 }, ''],
    ['filters, which this version does not have', { filters: [] }, ''],
    ['the details of a layout', { details: { hideEmpty: true } }, ''],
    [
      'an unknown key in the sort',
      { sort: { field: 'title', order: 'asc', [MARKER]: 1 } },
      '/sort',
    ],
    ['an unknown key in an item', { columns: [{ ...shown('title'), [MARKER]: 1 }] }, '/columns/0'],
  ])('refuses %s', (_label, part, path) => {
    expectInvalid(() => parseSavedViewConfig({ formatVersion: 1, ...part }), path);
  });

  it.each(['__proto__', 'constructor', 'prototype'])(
    'refuses the unsafe key %s at any depth',
    (key) => {
      // `JSON.parse` creates `__proto__` as an own key, as a request body would.
      const parse = (json: string) => () => parseSavedViewConfig(JSON.parse(json));

      expectInvalid(parse(`{"formatVersion":1,"${key}":{}}`), `/${key}`);
      expectInvalid(
        parse(`{"formatVersion":1,"sort":{"field":"title","order":"asc","${key}":{}}}`),
        `/sort/${key}`,
      );
      expectInvalid(
        parse(`{"formatVersion":1,"columns":[{"id":"title","hidden":false,"${key}":{}}]}`),
        `/columns/0/${key}`,
      );
    },
  );

  it('accepts 256 columns and refuses 257', () => {
    const columns = (count: number) =>
      Array.from({ length: count }, (_, index) => shown(`property:p${String(index)}`));

    expect(parseSavedViewConfig({ formatVersion: 1, columns: columns(256) }).columns).toHaveLength(
      256,
    );
    expectLimit(
      () => parseSavedViewConfig({ formatVersion: 1, columns: columns(257) }),
      'layout.maxItems',
    );
  });

  it('refuses a config above 64 KiB, counted in bytes', () => {
    // 40 Ki characters, 80 KiB in UTF-8.
    const columns = [shown(`property:${'é'.repeat(40 * 1024)}`)];

    expectLimit(() => parseSavedViewConfig({ formatVersion: 1, columns }), 'layout.maxBytes');
  });

  it.each([1, 25, 50, 100, defaultCatalogLimits.pagination.maxPageSize])(
    'accepts a page size of %i',
    (pageSize) => {
      expect(parseSavedViewConfig({ formatVersion: 1, pageSize })).toEqual({
        formatVersion: 1,
        pageSize,
      });
    },
  );

  it('refuses a page size above the maximum of the list operations', () => {
    const pageSize = defaultCatalogLimits.pagination.maxPageSize + 1;

    expectLimit(
      () => parseSavedViewConfig({ formatVersion: 1, pageSize }),
      'pagination.maxPageSize',
    );
  });

  it.each<[string, unknown]>([
    ['0', 0],
    ['a negative number', -1],
    ['a fraction', 25.5],
    ['NaN', Number.NaN],
    ['text', '50'],
    ['null', null],
  ])('refuses %s as the page size', (_label, pageSize) => {
    expectInvalid(() => parseSavedViewConfig({ formatVersion: 1, pageSize }), '/pageSize');
  });
});

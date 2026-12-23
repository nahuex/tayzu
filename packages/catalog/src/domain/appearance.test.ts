/**
 * Assumed API of `./appearance.js` (047 task 8.1; design D6):
 *
 * ```ts
 * interface AppearanceBanner {
 *   text: LocalizedText; // ./localized-text.js
 *   level: 'info' | 'warning' | 'critical';
 *   endsAt?: string; // ISO 8601 date and time with `Z` or an offset
 * }
 * interface OrganizationAppearance {
 *   displayName?: string;
 *   icon?: string;
 *   banner?: AppearanceBanner;
 * }
 *
 * function parseAppearance(input: unknown): OrganizationAppearance;
 * ```
 *
 * - Issue paths are JSON Pointers into the document. An unknown key is reported
 *   at the object that holds it, so it is never echoed.
 * - A document above 8 KiB (UTF-8 bytes of its JSON) fails with
 *   `CATALOG_LIMIT_EXCEEDED` and `details.limit` `appearance.maxBytes`, before
 *   any field is checked; everything else with `CATALOG_VALIDATION_FAILED`.
 * - The display name is trimmed, NFC-normalized and refused with a control
 *   character, like the name of a saved view.
 * - A character that hides or turns text is refused in every text; the display name and
 *   each banner text need one visible character (D6, task 14.3).
 */
import { describe, expect, it } from 'vitest';
import { parseAppearance } from './appearance.js';
import { isCatalogError, type CatalogError } from './errors.js';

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

function expectInvalid(input: unknown, path: string): void {
  const error = catchError(() => parseAppearance(input));
  expect(error.code).toBe('CATALOG_VALIDATION_FAILED');
  expect(error.issues?.map((issue) => issue.path)).toContain(path);
}

function bannerWith(overrides: Record<string, unknown>) {
  return { banner: { text: { en: 'Maintenance tonight' }, level: 'info', ...overrides } };
}

describe('parseAppearance (8.1)', () => {
  it('accepts a complete appearance', () => {
    const appearance = {
      displayName: 'Acme Platform',
      icon: 'rocket',
      banner: {
        text: { en: 'Maintenance tonight', es: 'Mantenimiento esta noche' },
        level: 'critical',
        endsAt: '2026-12-31T23:59:59Z',
      },
    };

    expect(parseAppearance(appearance)).toEqual(appearance);
  });

  it('accepts an empty appearance, because every part is optional', () => {
    expect(parseAppearance({})).toEqual({});
  });

  it('accepts every text at its maximum length, in multi-byte characters', () => {
    const appearance = {
      displayName: '€'.repeat(64),
      icon: 'i'.repeat(64),
      banner: { text: { en: '€'.repeat(280), es: '€'.repeat(280) }, level: 'warning' },
    };

    expect(parseAppearance(appearance)).toEqual(appearance);
  });

  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['text', MARKER],
    ['a list', []],
    ['an unknown key', { [MARKER]: 1 }],
  ])('refuses %s as the document', (_label, input) => {
    expectInvalid(input, '');
  });

  it.each(['__proto__', 'constructor', 'prototype'])(
    'refuses the unsafe key %s at any depth',
    (key) => {
      // `JSON.parse` creates `__proto__` as an own key, as a request body would.
      expectInvalid(JSON.parse(`{"${key}":{}}`), `/${key}`);
      expectInvalid(
        JSON.parse(`{"banner":{"text":{"en":"x"},"level":"info","${key}":{}}}`),
        `/banner/${key}`,
      );
      expectInvalid(
        JSON.parse(`{"banner":{"text":{"en":"x","${key}":"x"},"level":"info"}}`),
        `/banner/text/${key}`,
      );
    },
  );

  it('refuses a document above 8 KiB, counted in bytes, before it checks the fields', () => {
    // 3000 characters, 9000 bytes in UTF-8.
    const error = catchError(() => parseAppearance({ displayName: '€'.repeat(3000) }));

    expect(error.code).toBe('CATALOG_LIMIT_EXCEEDED');
    expect(error.details).toMatchObject({ limit: 'appearance.maxBytes' });
  });

  describe('display name', () => {
    it('trims and normalizes it to NFC', () => {
      expect(parseAppearance({ displayName: '  Cafe\u0301 ' })).toEqual({
        displayName: 'Caf\u00e9',
      });
    });

    it.each<[string, unknown]>([
      ['an empty one', ''],
      ['only blanks', ' \t '],
      ['65 characters', MARKER.padEnd(65, 'x')],
      ['a line break inside', `${MARKER}\nx`],
      ['a null character', `${MARKER}\u0000x`],
      ['a localized text', { en: MARKER }],
      ['a number', 1],
      ['null', null],
    ])('refuses %s', (_label, displayName) => {
      expectInvalid({ displayName }, '/displayName');
    });
  });

  describe('characters that hide or turn text (D6, task 14.3)', () => {
    it.each(HIDING_CHARACTERS)('refuses %s in every text', (_label, character) => {
      const text = `${MARKER}${character}x`;

      expectInvalid({ displayName: text }, '/displayName');
      expectInvalid({ icon: text }, '/icon');
      expectInvalid(bannerWith({ text: { en: text } }), '/banner/text/en');
      expectInvalid(bannerWith({ text: { en: 'x', es: text } }), '/banner/text/es');
    });

    it.each(INVISIBLE_TEXTS)('refuses a name or a banner text of %s', (_label, text) => {
      expectInvalid({ displayName: text }, '/displayName');
      expectInvalid(bannerWith({ text: { en: text } }), '/banner/text/en');
      expectInvalid(bannerWith({ text: { en: 'x', es: text } }), '/banner/text/es');
    });

    it.each(JOINED_TEXTS)('keeps %s unchanged', (_label, text) => {
      const appearance = { displayName: text, ...bannerWith({ text: { en: text, es: text } }) };

      expect(parseAppearance(appearance)).toEqual(appearance);
    });
  });

  describe('icon', () => {
    it('accepts a name the library may not have (Q3)', () => {
      expect(parseAppearance({ icon: 'not-an-icon' })).toEqual({ icon: 'not-an-icon' });
    });

    it.each<[string, unknown]>([
      ['an empty one', ''],
      ['65 characters', MARKER.padEnd(65, 'x')],
      ['a null character', `${MARKER}\u0000`],
      ['a number', 1],
      ['null', null],
    ])('refuses %s', (_label, icon) => {
      expectInvalid({ icon }, '/icon');
    });
  });

  describe('banner', () => {
    it.each(['info', 'warning', 'critical'])('accepts the level %s', (level) => {
      expect(parseAppearance(bannerWith({ level }))).toEqual(bannerWith({ level }));
    });

    it.each(['https://example.com', '<b>now</b>'])(
      '"A banner with an address or markup": keeps %s as the same characters',
      (en) => {
        expect(parseAppearance(bannerWith({ text: { en } }))).toEqual(bannerWith({ text: { en } }));
      },
    );

    it.each<[string, Record<string, unknown>, string]>([
      ['no text', { text: undefined }, '/banner/text/en'],
      ['a text that is not localized', { text: MARKER }, '/banner/text/en'],
      ['a text with no `en`', { text: { es: MARKER } }, '/banner/text/en'],
      ['an empty text', { text: { en: '' } }, '/banner/text/en'],
      ['a blank text', { text: { en: ' \t ' } }, '/banner/text/en'],
      ['a blank `es`', { text: { en: MARKER, es: ' ' } }, '/banner/text/es'],
      ['281 characters in `en`', { text: { en: MARKER.padEnd(281, 'x') } }, '/banner/text/en'],
      [
        '281 characters in `es`',
        { text: { en: 'x', es: MARKER.padEnd(281, 'x') } },
        '/banner/text/es',
      ],
      ['a null character', { text: { en: `${MARKER}\u0000` } }, '/banner/text/en'],
      ['another locale', { text: { en: 'x', fr: MARKER } }, '/banner/text/fr'],
      ['no level', { level: undefined }, '/banner/level'],
      ['an unknown level', { level: MARKER }, '/banner/level'],
      ['a level in another case', { level: 'Info' }, '/banner/level'],
      ['an unknown key', { [MARKER]: 1 }, '/banner'],
      ['a link', { url: 'https://example.com' }, '/banner'],
    ])('refuses %s', (_label, overrides, path) => {
      expectInvalid(bannerWith(overrides), path);
    });

    it.each<[string, unknown]>([
      ['null', null],
      ['text', MARKER],
      ['a list', []],
    ])('refuses %s as the banner', (_label, banner) => {
      expectInvalid({ banner }, '/banner');
    });
  });

  describe('banner end time', () => {
    it.each([
      '2026-12-31T23:59:59Z',
      '2026-12-31T23:59:59.123Z',
      '2028-02-29T00:00:00Z',
      '2026-12-31T23:59:59-03:00',
    ])('accepts %s and keeps the instant', (endsAt) => {
      const parsed = parseAppearance(bannerWith({ endsAt }));

      expect(Date.parse(parsed.banner?.endsAt ?? '')).toBe(Date.parse(endsAt));
    });

    it.each<[string, unknown]>([
      ['text', MARKER],
      ['an empty text', ''],
      ['a date with no time', '2026-12-31'],
      ['a time with no offset, which is not one instant', '2026-12-31T23:59:59'],
      ['a date that does not exist', '2026-02-30T00:00:00Z'],
      ['a month that does not exist', '2026-13-01T00:00:00Z'],
      ['another date format', 'Thu, 31 Dec 2026 23:59:59 GMT'],
      ['a number', 1_798_761_599_000],
      ['null', null],
    ])('refuses %s', (_label, endsAt) => {
      expectInvalid(bannerWith({ endsAt }), '/banner/endsAt');
    });
  });
});

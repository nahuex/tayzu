/**
 * Assumed API of `./property-schema.js` (tasks 3.1, 3.2):
 *
 * ```ts
 * export interface StringPropertyDefinition {
 *   type: 'string';
 *   title: LocalizedText;
 *   format?: 'date-time' | 'url' | 'email' | 'markdown' | 'yaml';
 *   minLength?: number;
 *   maxLength?: number;
 *   pattern?: string;
 *   enum?: string[];
 *   default?: string;
 * }
 * export interface NumberPropertyDefinition {
 *   type: 'number' | 'integer';
 *   title: LocalizedText;
 *   minimum?: number;
 *   maximum?: number;
 *   enum?: number[];
 *   default?: number;
 * }
 * export interface BooleanPropertyDefinition {
 *   type: 'boolean';
 *   title: LocalizedText;
 *   default?: boolean;
 * }
 * export interface ArrayItemDefinition {
 *   type: 'string' | 'number' | 'integer' | 'boolean';
 *   // the same type-specific keywords as above, minus `title`
 * }
 * export interface ArrayPropertyDefinition {
 *   type: 'array';
 *   title: LocalizedText;
 *   items: ArrayItemDefinition;
 *   minItems?: number;
 *   maxItems?: number;
 *   uniqueItems?: boolean;
 * }
 * export interface ObjectPropertyDefinition {
 *   type: 'object';
 *   title: LocalizedText;
 * }
 * export type PropertyDefinition =
 *   | StringPropertyDefinition
 *   | NumberPropertyDefinition
 *   | BooleanPropertyDefinition
 *   | ArrayPropertyDefinition
 *   | ObjectPropertyDefinition;
 *
 * function parsePropertyDefinition(value: unknown, path: string): PropertyDefinition;
 * ```
 *
 * A strict Zod discriminated union on `type` (design D6): every property
 * definition requires a localized `title` and exactly one of the five
 * allowed `type`s, with only the type-specific keywords the spec's
 * "Property types" requirement lists. `path` is the JSON Pointer of the
 * property itself (for example `/schema/properties/docs`); `title` issues
 * are reported at `${path}/title/en` / `${path}/title/<locale>`
 * (`./localized-text.js`). Because every schema is `.strict()`, any other
 * key - including `$ref`, `$id`, `$defs`, `if`/`then`/`else`, a nested
 * object schema (`properties` on an `object`-typed definition), an unknown
 * `format`, or a keyword not listed for that `type` - is rejected as an
 * unrecognized key, reported at `${path}/<key>` (for example `${path}/$ref`,
 * `${path}/format`), with `CatalogError('CATALOG_VALIDATION_FAILED', ...,
 * { issues: [{ path, message }] })`. The `pattern` keyword is delegated to
 * `./pattern.js`'s `parsePattern`, called with `${path}/pattern`.
 * `parsePropertyDefinition` never performs network I/O: it never
 * dereferences `$ref` or any other URL, even when one is rejected.
 */
import { describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import * as propertySchemaModule from './property-schema.js';
import { parsePropertyDefinition } from './property-schema.js';
import { isCatalogError } from './errors.js';
import { defaultCatalogLimits } from './limits.js';

const PATH = '/schema/properties/docs';
const TITLE = { en: 'Title' };

function expectRejected(value: unknown, issuePath?: string): void {
  try {
    parsePropertyDefinition(value, PATH);
    expect.unreachable('parsePropertyDefinition should have thrown');
  } catch (error) {
    expect(isCatalogError(error)).toBe(true);
    if (!isCatalogError(error)) throw error;
    expect(error.code).toBe('CATALOG_VALIDATION_FAILED');
    if (issuePath) {
      expect(error.issues?.some((issue) => issue.path === issuePath)).toBe(true);
    }
  }
}

describe('"Supported property types are accepted"', () => {
  it.each([
    ['string with format url', { type: 'string', title: TITLE, format: 'url' }],
    ['string with format date-time', { type: 'string', title: TITLE, format: 'date-time' }],
    ['string with format email', { type: 'string', title: TITLE, format: 'email' }],
    ['string with format markdown', { type: 'string', title: TITLE, format: 'markdown' }],
    ['string with format yaml', { type: 'string', title: TITLE, format: 'yaml' }],
    [
      'string with pattern/enum/lengths',
      {
        type: 'string',
        title: TITLE,
        minLength: 1,
        maxLength: 10,
        pattern: '^[a-z]+$',
        enum: ['a', 'b'],
        default: 'a',
      },
    ],
    ['integer with minimum', { type: 'integer', title: TITLE, minimum: 0 }],
    [
      'number with minimum/maximum/default',
      { type: 'number', title: TITLE, minimum: 0, maximum: 1, default: 0.5 },
    ],
    ['boolean with default', { type: 'boolean', title: TITLE, default: true }],
    ['array of strings', { type: 'array', title: TITLE, items: { type: 'string' } }],
    [
      'array of integers with min/max/uniqueItems',
      {
        type: 'array',
        title: TITLE,
        items: { type: 'integer' },
        minItems: 1,
        maxItems: 5,
        uniqueItems: true,
      },
    ],
    ['object', { type: 'object', title: TITLE }],
  ])('%s is accepted', (_name, definition) => {
    const parsed = parsePropertyDefinition(definition, PATH);

    expect(parsed.type).toBe((definition as { type: string }).type);
  });
});

describe('a missing title is rejected', () => {
  it('reports the issue at "${path}/title/en"', () => {
    expectRejected({ type: 'string' }, `${PATH}/title/en`);
  });
});

describe('"Remote reference is rejected"', () => {
  it('rejects a property definition containing "$ref" and makes no network call', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const httpSpy = vi.spyOn(http, 'request');
    const httpsSpy = vi.spyOn(https, 'request');

    try {
      expectRejected(
        { type: 'string', title: TITLE, $ref: 'https://example.com/schema.json' },
        `${PATH}/$ref`,
      );

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(httpSpy).not.toHaveBeenCalled();
      expect(httpsSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      httpSpy.mockRestore();
      httpsSpy.mockRestore();
    }
  });
});

describe('other disallowed JSON Schema constructs are rejected with a JSON-Pointer path', () => {
  it('rejects "$id"', () => {
    expectRejected({ type: 'string', title: TITLE, $id: 'https://example.com/x' }, `${PATH}/$id`);
  });

  it('rejects "$defs"', () => {
    expectRejected({ type: 'string', title: TITLE, $defs: {} }, `${PATH}/$defs`);
  });

  it('rejects "if"/"then"/"else"', () => {
    expectRejected(
      { type: 'string', title: TITLE, if: { const: 'a' }, then: {}, else: {} },
      `${PATH}/if`,
    );
  });

  it('rejects a nested object schema ("properties" on an object-typed definition)', () => {
    expectRejected(
      { type: 'object', title: TITLE, properties: { nested: { type: 'string' } } },
      `${PATH}/properties`,
    );
  });

  it('rejects an unknown "format"', () => {
    expectRejected({ type: 'string', title: TITLE, format: 'html' }, `${PATH}/format`);
  });

  it('rejects a keyword not allowed for the declared type (pattern on an integer)', () => {
    expectRejected({ type: 'integer', title: TITLE, pattern: '^[0-9]+$' }, `${PATH}/pattern`);
  });

  it('rejects an unknown "type"', () => {
    expectRejected({ type: 'null', title: TITLE }, `${PATH}/type`);
  });

  it('rejects a nested object type as an array item', () => {
    expectRejected(
      { type: 'array', title: TITLE, items: { type: 'object' } },
      `${PATH}/items/type`,
    );
  });
});

/** The ten names of the palette (047 design D3). */
const PALETTE = [
  'blue',
  'teal',
  'green',
  'yellow',
  'orange',
  'red',
  'pink',
  'purple',
  'brown',
  'gray',
];

describe('"icon" on a property definition (047 task 2.1; design D2)', () => {
  const MAX_LENGTH = defaultCatalogLimits.icon.maxLength;

  it.each([
    ['string', { type: 'string', title: TITLE }],
    ['number', { type: 'number', title: TITLE }],
    ['integer', { type: 'integer', title: TITLE }],
    ['boolean', { type: 'boolean', title: TITLE }],
    ['array', { type: 'array', title: TITLE, items: { type: 'string' } }],
    ['object', { type: 'object', title: TITLE }],
  ])('is accepted and returned on a property of type %s', (_type, definition) => {
    const withIcon = { ...definition, icon: 'rocket' };

    expect(parsePropertyDefinition(withIcon, PATH)).toEqual(withIcon);
  });

  it('has the same length limit as the icon of a blueprint', () => {
    expect(MAX_LENGTH).toBe(64);
    const longest = { type: 'string', title: TITLE, icon: 'a'.repeat(MAX_LENGTH) };

    expect(parsePropertyDefinition(longest, PATH)).toEqual(longest);
    expectRejected({ ...longest, icon: 'a'.repeat(MAX_LENGTH + 1) }, `${PATH}/icon`);
  });

  it.each([
    ['a number', 7],
    ['null', null],
    ['an array', ['rocket']],
    ['an object', { name: 'rocket' }],
  ])('is rejected when it is %s', (_name, icon) => {
    const valid = { type: 'string', title: TITLE, icon: 'rocket' };

    expect(parsePropertyDefinition(valid, PATH)).toEqual(valid);
    expectRejected({ ...valid, icon }, `${PATH}/icon`);
  });

  it.each(['rocket', 'server', 'gauge', 'git-branch', 'Rocket', 'not-an-icon'])(
    'accepts the name %s',
    (icon) => {
      const definition = { type: 'string', title: TITLE, icon };

      expect(parsePropertyDefinition(definition, PATH)).toEqual(definition);
    },
  );

  it.each([
    ['empty', ''],
    ['blank', ' \t '],
    ['a name with a null character', 'rocket\u0000'],
    ['a name with a line break', 'roc\nket'],
    ['a name with a C1 control character', 'roc\u0085ket'],
    ['a name with an unpaired high surrogate', 'rocket\ud800'],
    ['a name with an unpaired low surrogate', '\udc00rocket'],
    // Design D6: the characters that hide or turn text.
    ...[
      0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x200b, 0x2060,
      0xfeff,
    ].map((code) => [
      `a name with U+${code.toString(16).toUpperCase()}`,
      `roc${String.fromCodePoint(code)}ket`,
    ]),
  ])('is rejected when it is %s (task 14.3)', (_name, icon) => {
    expectRejected({ type: 'string', title: TITLE, icon }, `${PATH}/icon`);
  });

  it('is not a keyword of the items of an array', () => {
    const valid = { type: 'array', title: TITLE, icon: 'rocket', items: { type: 'string' } };

    expect(parsePropertyDefinition(valid, PATH)).toEqual(valid);
    expectRejected({ ...valid, items: { type: 'string', icon: 'rocket' } }, `${PATH}/items/icon`);
  });
});

describe('"enumColors" on a property definition (047 task 2.2; design D3)', () => {
  /** Where the keyword may appear: on the property itself, or on the `items` of an array. */
  const PLACES = [
    {
      place: 'a property',
      colorsPath: `${PATH}/enumColors`,
      build: (keywords: Record<string, unknown>): unknown => ({ title: TITLE, ...keywords }),
    },
    {
      place: 'array items',
      colorsPath: `${PATH}/items/enumColors`,
      build: (keywords: Record<string, unknown>): unknown => ({
        type: 'array',
        title: TITLE,
        items: keywords,
      }),
    },
  ];

  /** `JSON.parse`, unlike an object literal, makes `__proto__` an own key. */
  function colorsWithKey(key: string): unknown {
    return JSON.parse(`{ ${JSON.stringify(key)}: "red" }`);
  }

  /** Exactly one issue, at `colorsPath`, and none of `secrets` anywhere in the error. */
  function expectColorsRejected(value: unknown, colorsPath: string, secrets: string[] = []): void {
    let caught: unknown;
    try {
      parsePropertyDefinition(value, PATH);
    } catch (error) {
      caught = error;
    }
    if (!isCatalogError(caught)) throw new Error('expected a CatalogError', { cause: caught });
    expect(caught.code).toBe('CATALOG_VALIDATION_FAILED');
    expect(caught.issues?.map((issue) => issue.path)).toEqual([colorsPath]);
    const serialized = JSON.stringify({
      message: caught.message,
      issues: caught.issues,
      details: caught.details,
    });
    for (const secret of secrets) expect(serialized).not.toContain(secret);
  }

  it('exports the palette of ten colors as ENUM_COLORS', () => {
    const exported = (propertySchemaModule as Record<string, unknown>)['ENUM_COLORS'];

    expect(exported).toBeDefined();
    expect([...(exported as Iterable<string>)].sort()).toEqual([...PALETTE].sort());
  });

  describe.each(PLACES)('on $place', ({ build, colorsPath }) => {
    const VALID = { type: 'string', enum: ['low', 'high'], enumColors: { high: 'red' } };

    /** The valid definition is accepted, so a rejection is due to the changed keyword only. */
    function expectValidAccepted(): void {
      expect(parsePropertyDefinition(build(VALID), PATH)).toEqual(build(VALID));
    }

    it('Colors on an enum', () => {
      expectValidAccepted();
    });

    it.each(PALETTE)('accepts the color %s', (color) => {
      const definition = build({ ...VALID, enumColors: { low: color } });

      expect(parsePropertyDefinition(definition, PATH)).toEqual(definition);
    });

    it.each([
      [
        'number',
        { type: 'number', enum: [0.5, -1, 10], enumColors: { '0.5': 'red', '-1': 'blue' } },
      ],
      ['integer', { type: 'integer', enum: [1, 2], enumColors: { '1': 'green', '2': 'gray' } }],
    ])('accepts the values of a %s enum, written as strings', (_type, keywords) => {
      expect(parsePropertyDefinition(build(keywords), PATH)).toEqual(build(keywords));
    });

    it('A color for a value that is not in the enum', () => {
      expectValidAccepted();
      expectColorsRejected(
        build({ ...VALID, enumColors: { high: 'red', medium: 'blue' } }),
        colorsPath,
        ['medium', 'blue'],
      );
    });

    it('rejects a number key that is not how the enum value is written', () => {
      const valid = { type: 'number', enum: [1], enumColors: { '1': 'red' } };

      expect(parsePropertyDefinition(build(valid), PATH)).toEqual(build(valid));
      expectColorsRejected(build({ ...valid, enumColors: { '1.0': 'red' } }), colorsPath, ['1.0']);
    });

    it.each([
      ['a name outside the palette', 'magenta'],
      ['a name in another case', 'Red'],
      ['a CSS color', '#ff0000'],
      ['the name of an inherited member', 'toString'],
      ['a number', 1234],
      ['null', null],
      ['an array with a color', ['red']],
    ])('rejects a color that is %s', (_name, color) => {
      expectValidAccepted();
      expectColorsRejected(
        build({ ...VALID, enumColors: { high: color } }),
        colorsPath,
        typeof color === 'string' ? ['high', color] : ['high'],
      );
    });

    it('rejects colors without an enum', () => {
      expectValidAccepted();
      expectColorsRejected(build({ type: 'string', enumColors: { high: 'red' } }), colorsPath, [
        'high',
      ]);
      expectColorsRejected(build({ type: 'integer', enumColors: { '1': 'red' } }), colorsPath);
    });

    it('rejects colors on a type that has no enum', () => {
      expectValidAccepted();
      expectColorsRejected(build({ type: 'boolean', enumColors: { true: 'red' } }), colorsPath);
    });

    it.each([
      ['an array', ['red']],
      ['an empty array', []],
      ['a string', 'red'],
      ['a number', 1],
      ['null', null],
    ])('rejects colors that are %s, not an object', (_name, enumColors) => {
      expectValidAccepted();
      expectColorsRejected(build({ ...VALID, enumColors }), colorsPath);
    });

    it.each(['__proto__', 'constructor', 'prototype'])(
      'An unsafe key in the colors: %s, even when the enum holds that text',
      (key) => {
        expectValidAccepted();
        const enumColors = colorsWithKey(key);
        expect(Object.keys(enumColors as object)).toEqual([key]);

        expectColorsRejected(build({ ...VALID, enumColors }), colorsPath, [key]);
        expectColorsRejected(build({ ...VALID, enum: ['low', key], enumColors }), colorsPath, [
          key,
        ]);
      },
    );
  });
});

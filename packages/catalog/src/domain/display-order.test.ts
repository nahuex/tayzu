/**
 * Unit tests for 047 task 3.1 (design D1; spec "A blueprint keeps its authored order").
 *
 * Assumed API of `./display-order.js`:
 *
 * ```ts
 * export interface DisplayOrder { schema: string[]; statusSchema: string[]; relations: string[] }
 * function displayOrderOf(definition: ParsedBlueprintDefinition): DisplayOrder;
 * function applyDisplayOrder<T>(
 *   record: Readonly<Record<string, T>>,
 *   order: readonly string[] | undefined,
 * ): Record<string, T>;
 * function parseDisplayOrder(value: unknown): DisplayOrder | undefined; // never throws
 * ```
 *
 * `toEqual` ignores the order of keys, so every order is asserted on `Object.keys`.
 */
import { describe, expect, it } from 'vitest';
import { parseBlueprintDefinition } from './blueprint-definition.js';
import { applyDisplayOrder, displayOrderOf, parseDisplayOrder } from './display-order.js';

function propertiesNamed(...names: string[]): Record<string, unknown> {
  return Object.fromEntries(names.map((name) => [name, { type: 'string', title: { en: name } }]));
}

function relationsNamed(...names: string[]): Record<string, unknown> {
  return Object.fromEntries(names.map((name) => [name, { title: { en: name }, target: 'team' }]));
}

describe('displayOrderOf', () => {
  it('reads the authored order of the properties, the status properties and the relations', () => {
    const definition = parseBlueprintDefinition({
      identifier: 'service',
      title: { en: 'Service' },
      schema: { properties: propertiesNamed('tier', 'language', 'url'), required: ['url'] },
      statusSchema: { properties: propertiesNamed('version', 'health') },
      relations: relationsNamed('team', 'dependsOn'),
    });

    expect(displayOrderOf(definition)).toEqual({
      schema: ['tier', 'language', 'url'],
      statusSchema: ['version', 'health'],
      relations: ['team', 'dependsOn'],
    });
  });

  it('has empty lists for an absent status schema and absent relations', () => {
    const definition = parseBlueprintDefinition({
      identifier: 'service',
      title: { en: 'Service' },
      schema: { properties: propertiesNamed('tier') },
    });

    expect(displayOrderOf(definition)).toEqual({
      schema: ['tier'],
      statusSchema: [],
      relations: [],
    });
  });
});

describe('applyDisplayOrder', () => {
  const record = { language: 1, tier: 2, url: 3 };

  it('returns the keys in the given order, each with its own value', () => {
    const ordered = applyDisplayOrder(record, ['tier', 'url', 'language']);

    expect(Object.keys(ordered)).toEqual(['tier', 'url', 'language']);
    expect(ordered).toEqual(record);
  });

  it('puts the keys the order does not know last, in the order of the record', () => {
    const ordered = applyDisplayOrder({ d: 1, c: 2, b: 3, a: 4 }, ['b']);

    expect(Object.keys(ordered)).toEqual(['b', 'd', 'c', 'a']);
    expect(ordered).toEqual({ a: 4, b: 3, c: 2, d: 1 });
  });

  it.each([
    ['without an order', undefined],
    ['with an empty order', []],
  ])('A blueprint without a stored order: keeps the order of the record %s', (_name, order) => {
    const ordered = applyDisplayOrder(record, order);

    expect(Object.keys(ordered)).toEqual(['language', 'tier', 'url']);
    expect(ordered).toEqual(record);
  });

  it('ignores the entries that have no key in the record', () => {
    const ordered = applyDisplayOrder(record, ['removed', 'url', 'gone', 'tier']);

    expect(Object.keys(ordered)).toEqual(['url', 'tier', 'language']);
    expect(ordered).toEqual(record);
  });

  it('ignores repeated entries: the first one decides', () => {
    const ordered = applyDisplayOrder(record, ['url', 'language', 'url', 'language']);

    expect(Object.keys(ordered)).toEqual(['url', 'language', 'tier']);
  });

  it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty'])(
    'does not take the inherited member %s for a key',
    (name) => {
      const ordered = applyDisplayOrder(record, [name, 'url']);

      expect(Object.keys(ordered)).toEqual(['url', 'language', 'tier']);
    },
  );

  it('copies own keys only', () => {
    const inheriting = Object.assign(Object.create({ inherited: 0 }) as Record<string, number>, {
      own: 1,
    });

    expect(Object.keys(applyDisplayOrder(inheriting, ['inherited', 'own']))).toEqual(['own']);
    expect(Object.keys(applyDisplayOrder(inheriting, undefined))).toEqual(['own']);
  });

  it('works on an object with a null prototype', () => {
    const bare = Object.assign(Object.create(null) as Record<string, number>, { a: 1, b: 2 });

    expect(Object.keys(applyDisplayOrder(bare, ['b']))).toEqual(['b', 'a']);
  });

  it('never changes its input', () => {
    const input = Object.freeze({ a: 1, b: 2, c: 3 });
    const order = Object.freeze(['c', 'missing', 'a', 'a']);

    expect(Object.keys(applyDisplayOrder(input, order))).toEqual(['c', 'a', 'b']);
    expect(Object.keys(input)).toEqual(['a', 'b', 'c']);
    expect(order).toEqual(['c', 'missing', 'a', 'a']);
  });
});

describe('parseDisplayOrder', () => {
  it.each([
    [
      'a full order',
      { schema: ['tier', 'language'], statusSchema: ['health'], relations: ['team'] },
    ],
    ['empty lists', { schema: [], statusSchema: [], relations: [] }],
  ])('returns %s as it was stored', (_name, stored) => {
    expect(parseDisplayOrder(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
  });

  const valid = { schema: ['a'], statusSchema: ['b'], relations: ['c'] };

  it.each<[string, unknown]>([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'schema'],
    ['a number', 1],
    ['a boolean', true],
    ['an array', ['a']],
    ['an empty object', {}],
    ['no schema', { statusSchema: ['b'], relations: ['c'] }],
    ['no statusSchema', { schema: ['a'], relations: ['c'] }],
    ['no relations', { schema: ['a'], statusSchema: ['b'] }],
    ['a null list', { ...valid, schema: null }],
    ['a string for a list', { ...valid, statusSchema: 'b' }],
    ['an object for a list', { ...valid, relations: { 0: 'c' } }],
    ['a number in a list', { ...valid, schema: ['a', 1] }],
    ['a null in a list', { ...valid, statusSchema: [null] }],
    ['a nested list', { ...valid, relations: [['c']] }],
  ])('returns undefined, and does not throw, for %s', (_name, stored) => {
    expect(parseDisplayOrder(stored)).toBeUndefined();
  });
});

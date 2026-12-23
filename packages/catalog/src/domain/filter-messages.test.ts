/**
 * Task 2.9 of openspec/changes/archive/2026-12-23-005-search-and-query: "No message repeats a
 * value or an unknown name". One row for every refusal of `./filter.js`, each
 * with a marker in the place the caller controls. The path is a pointer of
 * known keys and indexes, and a limit carries its name only.
 */
import { describe, expect, it } from 'vitest';

import {
  and,
  catchError,
  MARKER,
  NUMBER_MARKER,
  resolve,
  type ResolveOptions,
} from './__fixtures__/filter-test-helpers.js';

const property = (name: string, operator: string, value: unknown) =>
  and({ property: name, operator, value });
const path = (steps: unknown, value: unknown = MARKER, rest: object = {}) =>
  and({ property: { path: steps, ...rest }, operator: 'matchAny', value });
const relatedTo = (rest: object) =>
  and({ operator: 'relatedTo', blueprint: 'system', value: MARKER, ...rest });
const fill = (count: number, item: unknown): unknown[] => Array<unknown>(count).fill(item);

const rule = { property: 'language', operator: '=', value: MARKER };
const deep = and(and(and(and(and(and(rule))))));

const REFUSALS: [string, unknown, ResolveOptions?][] = [
  // Limits.
  ['maxBytes', property('language', 'in', fill(80, MARKER.repeat(20)))],
  ['maxRules', and(...fill(51, rule))],
  ['maxDepth', deep],
  ['maxRelationRules', and(...fill(6, { relation: MARKER, operator: '=', value: MARKER }))],
  ['maxPathSteps', path(fill(6, MARKER))],
  ['maxHops', path([{ relation: MARKER, maxHops: NUMBER_MARKER }])],
  ['maxListValues', property('language', 'in', fill(101, MARKER))],
  ['maxTextLength', property('language', '=', MARKER.repeat(30))],
  // Shape.
  ['the filter is a text', MARKER],
  ['an unknown key of the filter', { ...and(rule), [MARKER]: 1 }],
  ['an unknown combinator', { combinator: MARKER, rules: [rule] }],
  ['rules that are no list', { combinator: 'and', rules: MARKER }],
  ['a rule that is a text', and(MARKER)],
  ['an unknown key of a rule', and({ ...rule, [MARKER]: MARKER })],
  ['an unsafe key', JSON.parse(`{"combinator":"${MARKER}","rules":[],"__proto__":"${MARKER}"}`)],
  [
    'an unsafe key under an unknown one',
    and({ [MARKER]: JSON.parse('{"__proto__":1}') as unknown }),
  ],
  ['an unknown operator', and({ ...rule, operator: MARKER })],
  // Properties.
  ['an unknown property', property(MARKER, '=', 'a')],
  ['an unknown status property', property(`status:${MARKER}`, '=', 'a')],
  ['an unknown meta-property', property(`$${MARKER}`, '=', 'a')],
  ['an operator that does not fit', property('replicas', 'contains', MARKER)],
  ['a text for a number', property('replicas', '=', MARKER)],
  ['a number for a text', property('language', '=', NUMBER_MARKER)],
  ['a text for a boolean', property('active', '=', MARKER)],
  ['a number in a list of texts', property('language', 'in', [MARKER, NUMBER_MARKER])],
  ['a text for in', property('language', 'in', MARKER)],
  ['a list for =', property('language', '=', [MARKER])],
  ['an object as a value', property('language', '=', { [MARKER]: MARKER })],
  ['a number in a list of texts, on a list', property('tags', 'contains', NUMBER_MARKER)],
  ['a value for isEmpty', property('language', 'isEmpty', MARKER)],
  // Dates.
  ['a text that is no date', property('releasedAt', '=', MARKER)],
  ['a number for a date', property('releasedAt', '=', NUMBER_MARKER)],
  ['a start that is no date', property('releasedAt', 'between', { from: MARKER, to: MARKER })],
  ['an unknown preset', property('releasedAt', 'between', { preset: MARKER })],
  ['an unknown key of a period', property('releasedAt', 'between', { [MARKER]: MARKER })],
  // Relations.
  ['an unknown relation', and({ relation: MARKER, operator: '=', value: MARKER })],
  ['an operator of no relation', and({ relation: 'system', operator: 'contains', value: MARKER })],
  ['a number for a relation', and({ relation: 'system', operator: '=', value: NUMBER_MARKER })],
  ['an unknown blueprint', relatedTo({ blueprint: MARKER })],
  ['an unknown direction', relatedTo({ direction: MARKER })],
  ['a required that is a text', relatedTo({ required: MARKER })],
  ['a number for relatedTo', relatedTo({ value: NUMBER_MARKER })],
  ['an unknown first step', path([MARKER])],
  ['an unknown second step', path(['system', MARKER])],
  ['an unknown key of a step', path([{ relation: 'system', [MARKER]: 1 }])],
  ['an unknown key of a path', path(['system'], 'a', { [MARKER]: 1 })],
  ['an unknown fromBlueprint', path(['system'], 'a', { fromBlueprint: MARKER })],
  ['maxHops that is a text', path([{ relation: 'dependsOn', maxHops: MARKER }])],
  ['maxHops to another blueprint', path([{ relation: 'system', maxHops: 2 }])],
  ['a number for a path', path(['system'], NUMBER_MARKER)],
  // The caller.
  ['an unknown context', property('$createdBy', '=', { context: MARKER, property: '$identifier' })],
  ['a property of the user', property('$createdBy', '=', { context: 'user', property: MARKER })],
];

describe('no refusal repeats a value or an unknown name (2.9)', () => {
  it.each(REFUSALS)('%s', (name, input, options) => {
    const written = JSON.stringify(input);
    expect(written.includes(MARKER) || written.includes(String(NUMBER_MARKER))).toBe(true);

    // catchError checks that the message, the issues and the details hold no marker.
    const error = catchError(() => resolve(input, options));
    if (name.startsWith('max') && !name.includes(' ')) {
      expect(error.code).toBe('CATALOG_LIMIT_EXCEEDED');
      expect(error.details).toEqual({ limit: `filter.${name}` });
    } else {
      expect(error.code).toBe('CATALOG_VALIDATION_FAILED');
      expect(error.issues).toHaveLength(1);
    }
  });

  it('an unknown time zone', () => {
    const input = property('releasedAt', 'between', { preset: 'today' });
    expect(catchError(() => resolve(input, { timeZone: MARKER })).code).toBe(
      'CATALOG_VALIDATION_FAILED',
    );
  });
});

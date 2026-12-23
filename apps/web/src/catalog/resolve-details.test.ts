/**
 * The properties of the entity page (047 task 11.5, design D4 and D8): the layout's order,
 * with stale ids left out and new ones last, each region with its own.
 *
 * ```ts
 * // src/catalog/resolve-details.ts
 * export function resolveDetails(input: {
 *   blueprint: Pick<Blueprint, 'schema' | 'statusSchema'>;
 *   layout: LayoutAnswer | undefined; // the answer of `layouts.get`
 * }): {
 *   spec: { id: string; hidden: boolean }[];   // `property:<name>`
 *   status: { id: string; hidden: boolean }[]; // `status:<name>`
 *   hideEmpty: boolean;
 * };
 * ```
 */
import { describe, expect, it } from 'vitest';

import { resolveDetails } from './resolve-details.js';

const text = (en: string) => ({ type: 'string' as const, title: { en } });

const BLUEPRINT = {
  schema: {
    properties: { tier: text('Tier'), language: text('Language'), url: text('URL') },
    required: [],
  },
  statusSchema: { properties: { health: text('Health'), phase: text('Phase') }, required: [] },
};

const shown = (id: string) => ({ id, hidden: false });
const hidden = (id: string) => ({ id, hidden: true });

function layoutOf(properties: { id: string; hidden: boolean }[], hideEmpty = false) {
  return {
    layout: { table: { columns: [] }, details: { properties, hideEmpty } },
    version: 1,
    canUpdate: false,
  };
}

const AUTHORED = {
  spec: [shown('property:tier'), shown('property:language'), shown('property:url')],
  status: [shown('status:health'), shown('status:phase')],
  hideEmpty: false,
};

describe('resolveDetails', () => {
  it.each([
    ['no answer', undefined],
    ['no stored layout', { layout: null, version: null, canUpdate: true }],
  ])('uses the authored order, all shown, with %s', (_case, layout) => {
    expect(resolveDetails({ blueprint: BLUEPRINT, layout })).toEqual(AUTHORED);
  });

  it('splits the layout into the two regions, each in the order of the layout', () => {
    const layout = layoutOf(
      [
        shown('status:phase'),
        shown('property:url'),
        hidden('status:health'),
        hidden('property:tier'),
        shown('property:language'),
      ],
      true,
    );
    expect(resolveDetails({ blueprint: BLUEPRINT, layout })).toEqual({
      spec: [shown('property:url'), hidden('property:tier'), shown('property:language')],
      status: [shown('status:phase'), hidden('status:health')],
      hideEmpty: true,
    });
  });

  it('leaves out stale and repeated ids, and puts new ones last, shown', () => {
    const layout = layoutOf([
      hidden('property:removed'),
      shown('property:health'),
      shown('status:tier'),
      shown('property:constructor'),
      hidden('property:url'),
      shown('property:url'),
      shown('status:phase'),
    ]);
    expect(resolveDetails({ blueprint: BLUEPRINT, layout })).toEqual({
      spec: [hidden('property:url'), shown('property:tier'), shown('property:language')],
      status: [shown('status:phase'), shown('status:health')],
      hideEmpty: false,
    });
  });

  it('has no status property for a blueprint without a status schema', () => {
    const { spec, status } = resolveDetails({
      blueprint: { schema: BLUEPRINT.schema },
      layout: layoutOf([shown('status:health')]),
    });
    expect(spec).toEqual(AUTHORED.spec);
    expect(status).toEqual([]);
  });
});

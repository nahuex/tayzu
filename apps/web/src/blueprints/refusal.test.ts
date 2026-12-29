/** Where an error of the server goes (061 task 2.3, design D4). */
import { describe, expect, it } from 'vitest';

import { placeOf } from './refusal.js';

const definition = {
  title: { en: 'Service' },
  schema: { properties: { tier: { type: 'string' }, 'a/b~c': { type: 'string' } } },
  statusSchema: { properties: { health: { type: 'string' } } },
  relations: { system: { target: 'system' } },
  mirrorProperties: { domain: { path: 'system.$title' } },
  calculationProperties: { label: { type: 'string', calculation: '.identifier' } },
  aggregationProperties: { deploys: { target: 'deployment' } },
};

describe('A definition that is not good', () => {
  it.each([
    ['/schema/properties/tier/enum/0', 'properties', 'tier', ['enum', '0']],
    ['/schema/properties/tier', 'properties', 'tier', []],
    ['/statusSchema/properties/health/format', 'status', 'health', ['format']],
    ['/relations/system/target', 'relations', 'system', ['target']],
    ['/mirrorProperties/domain/path', 'mirrors', 'domain', ['path']],
    ['/calculationProperties/label/items/type', 'calculations', 'label', ['items', 'type']],
    [
      '/aggregationProperties/deploys/calculationSpec/func',
      'aggregations',
      'deploys',
      ['calculationSpec', 'func'],
    ],
  ])('finds the field of %s', (pointer, kind, name, field) => {
    expect(placeOf(definition, pointer)).toEqual({ kind, name, field });
  });

  it('reads the escapes of a pointer', () => {
    expect(placeOf(definition, '/schema/properties/a~1b~0c/enumColors/x~01y')).toEqual({
      kind: 'properties',
      name: 'a/b~c',
      field: ['enumColors', 'x~1y'],
    });
  });

  it.each([
    ['/title/en', ['title', 'en']],
    ['/description/es', ['description', 'es']],
    ['/icon', ['icon']],
    ['/identifier', ['identifier']],
  ])('finds %s, which is above the tabs', (pointer, field) => {
    expect(placeOf(definition, pointer)).toEqual({ field });
  });

  it.each([
    '',
    '/',
    '/nope',
    '/schema',
    '/schema/properties',
    '/schema/required/0',
    '/relations',
    '/schema/properties/nope/type',
    '/schema/properties/health/type',
    '/schema/properties/constructor/name',
    '/relations/toString',
    'schema/properties/tier',
  ])('does not know %j', (pointer) => {
    expect(placeOf(definition, pointer)).toBeUndefined();
  });

  it('does not know a kind that the definition does not have', () => {
    expect(placeOf({}, '/mirrorProperties/domain/path')).toBeUndefined();
  });
});

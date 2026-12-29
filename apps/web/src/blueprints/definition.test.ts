/** The changes of the draft of a blueprint (061 task 2.1, design D2 and D3). */
import { describe, expect, it } from 'vitest';

import {
  addItem,
  definitionOf,
  isReadable,
  isRequired,
  itemsOf,
  KINDS,
  moveItem,
  removeItem,
  renameItem,
  setAt,
  setItem,
  setRequired,
  titleIsEmpty,
} from './definition.js';

type Fields = Record<string, unknown>;

/** A change that writes on what it gets fails. */
function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

const text = (en: string) => ({ en, es: `${en} (es)` });

/** Every keyword of the contract, in no alphabetical order, and some that no version knows. */
const written = () =>
  freeze({
    title: text('Service'),
    description: text('What runs'),
    icon: 'Server',
    schema: {
      properties: {
        tier: {
          type: 'string',
          title: text('Tier'),
          icon: 'Star',
          enum: ['gold', 'a/b'],
          enumColors: { gold: 'yellow', 'a/b': 'gray' },
          default: 'gold',
          future: { level: 3 },
        },
        code: {
          pattern: '^[a-z]+$',
          title: text('Code'),
          type: 'string',
          minLength: 0,
          maxLength: 9,
        },
        launched: { type: 'string', format: 'date-time', title: text('Launched') },
        site: { type: 'string', format: 'url', title: text('Site') },
        contact: { type: 'string', format: 'email', title: text('Contact') },
        readme: { type: 'string', format: 'markdown', title: text('Readme') },
        manifest: { type: 'string', format: 'yaml', title: text('Manifest') },
        cost: { type: 'number', title: text('Cost'), minimum: 0, maximum: 1.5, default: 0 },
        replicas: {
          type: 'integer',
          title: text('Replicas'),
          enum: [1, 3],
          enumColors: { '1': 'red', '3': 'green' },
        },
        active: { type: 'boolean', title: text('Active'), default: false },
        tags: {
          type: 'array',
          title: text('Tags'),
          items: { type: 'string', format: 'url', enum: ['x'], enumColors: { x: 'blue' } },
          minItems: 0,
          maxItems: 4,
          uniqueItems: false,
        },
        extra: { type: 'object', title: text('Extra') },
      },
      required: ['tier', 'code'],
    },
    statusSchema: {
      properties: {
        health: { type: 'string', title: text('Health') },
        load: { type: 'number', title: text('Load') },
      },
      required: ['health'],
    },
    relations: {
      system: { title: text('System'), target: 'system', many: false, required: true },
      uses: { title: text('Uses'), target: 'service', many: true, required: false },
    },
    mirrorProperties: {
      domain: { title: text('Domain'), icon: 'Globe', path: 'system.domain.$title' },
    },
    calculationProperties: {
      label: {
        title: text('Label'),
        type: 'string',
        format: 'markdown',
        calculation: '.properties.tier',
        colorized: true,
        colors: { gold: 'yellow' },
      },
      parts: {
        title: text('Parts'),
        type: 'array',
        items: { type: 'number' },
        calculation: '[1]',
      },
    },
    aggregationProperties: {
      deploys: {
        title: text('Deploys'),
        target: 'deployment',
        calculationSpec: {
          calculationBy: 'entities',
          func: 'average',
          averageOf: 'week',
          measureTimeBy: '$createdAt',
        },
        query: { combinator: 'and', rules: [{ property: 'ok', operator: '=', value: true }] },
        pathFilter: [{ path: ['service'], fromBlueprint: 'deployment' }],
      },
    },
  });

const names = (definition: Fields, kind: (typeof ALL)[number]) =>
  itemsOf(definition, kind).map(([name]) => name);

const ALL = [
  'properties',
  'status',
  'relations',
  'mirrors',
  'calculations',
  'aggregations',
] as const;

/** The name of an item of each kind in `written()`. */
const ONE = [
  ['properties', 'code'],
  ['status', 'health'],
  ['relations', 'system'],
  ['mirrors', 'domain'],
  ['calculations', 'label'],
  ['aggregations', 'deploys'],
] as const;

const minimal = () => freeze({ title: { en: 'Service' }, schema: { properties: {} } });
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

it('knows the six kinds', () => {
  expect([...KINDS].sort()).toEqual([...ALL].sort());
});

describe('A definition that was written with the API', () => {
  const answer = () =>
    freeze({
      identifier: 'service',
      version: 7,
      createdAt: '2026-01-01T00:00:00.000Z',
      createdBy: { type: 'user', id: 'ana' },
      updatedAt: '2026-01-02T00:00:00.000Z',
      updatedBy: { type: 'user', id: 'ana' },
      computed: { domain: { kind: 'mirror', property: { type: 'string' }, restricted: false } },
      ...written(),
    });

  it('has only what an update takes, as it was written', () => {
    expect(definitionOf(answer())).toStrictEqual(written());
  });

  it('keeps the order of each part', () => {
    const definition = definitionOf(answer()) as Fields;

    for (const [part, value] of Object.entries(written())) {
      expect(JSON.stringify(definition[part]), part).toBe(JSON.stringify(value));
    }
  });

  it('does not add a part that is absent', () => {
    const { title, schema, relations } = written();
    const definition = definitionOf(
      freeze({ identifier: 'service', version: 1, title, schema, relations }),
    );

    expect(Object.keys(definition).sort()).toEqual(['relations', 'schema', 'title']);
  });

  it('changes nothing else when only the title changes', () => {
    const changed = setAt(definitionOf(answer()), ['title', 'en'], 'Component');

    expect(changed).toStrictEqual({ ...written(), title: { ...text('Service'), en: 'Component' } });
  });
});

describe('isReadable', () => {
  it('is true for every kind, and for absent parts', () => {
    expect(isReadable(written())).toBe(true);
    expect(isReadable(minimal())).toBe(true);
    expect(isReadable({})).toBe(true);
  });

  it.each<[string, Fields]>([
    ['a schema that is a text', { schema: 'x' }],
    ['properties that are a list', { schema: { properties: [] } }],
    ['a property that is a text', { schema: { properties: { tier: 'string' } } }],
    ['a property that is null', { schema: { properties: { tier: null } } }],
    ['a required that is a text', { schema: { properties: {}, required: 'tier' } }],
    ['a required with a number', { schema: { properties: {}, required: ['tier', 1] } }],
    ['a status that is a list', { statusSchema: { properties: { health: [] } } }],
    ['a required of the status', { statusSchema: { properties: {}, required: {} } }],
    ['relations that are a list', { relations: [] }],
    ['a relation that is a text', { relations: { system: 'system' } }],
    ['mirrors that are a text', { mirrorProperties: 'x' }],
    ['a calculation that is a number', { calculationProperties: { label: 1 } }],
    ['an aggregation that is a list', { aggregationProperties: { deploys: [] } }],
  ])('is false for %s', (_, part) => {
    expect(isReadable({ ...minimal(), ...part })).toBe(false);
  });
});

describe('itemsOf', () => {
  it('gives each kind in its order', () => {
    const definition = written();

    expect(itemsOf(definition, 'properties')).toEqual(Object.entries(definition.schema.properties));
    expect(itemsOf(definition, 'status')).toEqual(
      Object.entries(definition.statusSchema.properties),
    );
    expect(itemsOf(definition, 'relations')).toEqual(Object.entries(definition.relations));
    expect(itemsOf(definition, 'mirrors')).toEqual(Object.entries(definition.mirrorProperties));
    expect(itemsOf(definition, 'calculations')).toEqual(
      Object.entries(definition.calculationProperties),
    );
    expect(itemsOf(definition, 'aggregations')).toEqual(
      Object.entries(definition.aggregationProperties),
    );
  });

  it.each(ALL)('gives none of %s when they are absent', (kind) => {
    expect(itemsOf({}, kind)).toEqual([]);
  });
});

describe('titleIsEmpty', () => {
  it.each<[string, Fields]>([
    ['no title', {}],
    ['an empty one', { title: { en: '' } }],
    ['only spaces', { title: { en: ' \n' } }],
    ['one only in Spanish', { title: { es: 'Nivel' } }],
    ['a text in its place', { title: 'Tier' }],
    ['a number', { title: { en: 1 } }],
  ])('is true for %s', (_, item) => {
    expect(titleIsEmpty(item)).toBe(true);
  });

  it('is false for one in English', () => {
    expect(titleIsEmpty({ title: { en: 'Tier' } })).toBe(false);
  });
});

describe('addItem', () => {
  it.each(ALL)('adds one of %s at the end, and changes no other', (kind) => {
    const before = written();
    const { definition, name } = addItem(before, kind, 'Brand new', { icon: 'Star' });

    expect(name).toBe('brandNew');
    expect(itemsOf(definition, kind)).toEqual([
      ...itemsOf(before, kind),
      ['brandNew', { title: { en: 'Brand new' }, icon: 'Star' }],
    ]);
    for (const other of ALL.filter((one) => one !== kind)) {
      expect(itemsOf(definition, other)).toEqual(itemsOf(before, other));
    }
    expect(removeItem(definition, kind, name)).toEqual(before);
  });

  it.each(ALL)('adds the first one of %s', (kind) => {
    const { definition, name } = addItem(minimal(), kind, 'Tier', { type: 'string' });

    expect(itemsOf(definition, kind)).toEqual([[name, { title: { en: 'Tier' }, type: 'string' }]]);
  });

  it('makes the name from the title, without accents', () => {
    expect(addItem(minimal(), 'properties', 'Número de réplicas', {}).name).toBe(
      'numeroDeReplicas',
    );
  });

  it.each(['2 factor', '  _x', '99', 'a'.repeat(80), 'Cost ($/month)', '日本 tier'])(
    'makes a name that the API takes from %j',
    (title) => {
      expect(addItem(minimal(), 'properties', title, {}).name).toMatch(NAME);
    },
  );

  it('has a name when nothing of the title is left', () => {
    const first = addItem(minimal(), 'properties', '日本', {});

    expect(first.name).toBe('property');
    expect(addItem(first.definition, 'properties', '???', {}).name).toBe('property2');
    expect(addItem(minimal(), 'relations', '???', {}).name).toBe('relation');
  });

  it.each(['constructor', 'Constructor', 'prototype', '__proto__'])(
    'never makes an unsafe name from %s',
    (title) => {
      for (const kind of ALL) {
        const { definition, name } = addItem(minimal(), kind, title, {});

        expect(name).toMatch(NAME);
        expect(['constructor', 'prototype', '__proto__']).not.toContain(name);
        expect(names(definition, kind)).toEqual([name]);
      }
    },
  );

  it('adds a number to a name that is taken', () => {
    const second = addItem(written(), 'properties', 'Tier', {});

    expect(second.name).toBe('tier2');
    expect(addItem(second.definition, 'properties', 'Tier', {}).name).toBe('tier3');
  });

  it('keeps a long name that is taken in its limit', () => {
    const title = 'a'.repeat(80);
    const first = addItem(minimal(), 'properties', title, {});
    const second = addItem(first.definition, 'properties', title, {});

    expect(second.name).toMatch(NAME);
    expect(second.name).not.toBe(first.name);
    expect(names(second.definition, 'properties')).toEqual([first.name, second.name]);
  });

  it.each(ONE)('shares the names of %s with every kind', (taken, title) => {
    expect(ALL.map((kind) => [taken, kind, addItem(written(), kind, title, {}).name])).toEqual(
      ALL.map((kind) => [taken, kind, `${title}2`]),
    );
  });
});

describe('setItem', () => {
  it.each(ONE)('changes one of %s in its place', (kind, name) => {
    const before = written();
    const item = { title: { en: 'Changed' }, future: 1 };

    expect(itemsOf(setItem(before, kind, name, item), kind)).toEqual(
      itemsOf(before, kind).map(([own, value]) => [own, own === name ? item : value]),
    );
  });

  it('changes nothing else', () => {
    const before = written();
    const code = before.schema.properties.code;

    expect(setItem(before, 'properties', 'code', { ...code })).toStrictEqual(before);
  });
});

describe('removeItem', () => {
  it.each(ONE)('takes out one of %s, and no other', (kind, name) => {
    const before = written();

    expect(itemsOf(removeItem(before, kind, name), kind)).toEqual(
      itemsOf(before, kind).filter(([own]) => own !== name),
    );
  });

  it('takes it out of the required ones', () => {
    expect(removeItem(written(), 'properties', 'code')).toMatchObject({
      schema: { required: ['tier'] },
    });
    const { statusSchema } = removeItem(written(), 'status', 'health') as Fields;
    expect((statusSchema as { required?: string[] }).required ?? []).toEqual([]);
  });

  it('takes out a list that is left empty', () => {
    const noStatus = removeItem(removeItem(written(), 'status', 'health'), 'status', 'load');

    expect(noStatus).not.toHaveProperty('statusSchema');
    expect(removeItem(written(), 'mirrors', 'domain')).not.toHaveProperty('mirrorProperties');
    expect(removeItem(written(), 'aggregations', 'deploys')).not.toHaveProperty(
      'aggregationProperties',
    );
  });

  it('keeps the properties and the relations that are left empty', () => {
    const one = freeze({
      schema: { properties: { tier: { type: 'string' } } },
      relations: { system: { target: 'system' } },
    });

    expect(removeItem(one, 'properties', 'tier')).toMatchObject({ schema: { properties: {} } });
    expect(removeItem(one, 'relations', 'system')).toHaveProperty('relations', {});
  });
});

describe('moveItem', () => {
  it('moves one up and down, and changes no item', () => {
    const before = written();
    const up = moveItem(before, 'properties', 'code', -1);

    expect(names(up, 'properties').slice(0, 3)).toEqual(['code', 'tier', 'launched']);
    expect(up).toEqual(before);
    expect(JSON.stringify(moveItem(up, 'properties', 'code', 1))).toBe(JSON.stringify(before));
    expect(names(moveItem(before, 'status', 'load', -1), 'status')).toEqual(['load', 'health']);
    expect(names(moveItem(before, 'relations', 'system', 1), 'relations')).toEqual([
      'uses',
      'system',
    ]);
    expect(names(moveItem(before, 'calculations', 'parts', -1), 'calculations')).toEqual([
      'parts',
      'label',
    ]);
  });

  it('gives the same object when it cannot', () => {
    const before = written();

    expect(moveItem(before, 'properties', 'tier', -1)).toBe(before);
    expect(moveItem(before, 'properties', 'extra', 1)).toBe(before);
    expect(moveItem(before, 'mirrors', 'domain', 1)).toBe(before);
    expect(moveItem(before, 'properties', 'nope', 1)).toBe(before);
  });
});

describe('renameItem', () => {
  it.each(ONE)('keeps the place and the item of one of %s', (kind, name) => {
    const before = written();

    expect(itemsOf(renameItem(before, kind, name, 'renamed'), kind)).toEqual(
      itemsOf(before, kind).map(([own, value]) => [own === name ? 'renamed' : own, value]),
    );
  });

  it('is still required', () => {
    const properties = renameItem(written(), 'properties', 'tier', 'level');

    expect(properties).toMatchObject({ schema: { required: ['level', 'code'] } });
    expect(isRequired(properties, 'properties', 'level')).toBe(true);
    expect(renameItem(written(), 'status', 'health', 'state')).toMatchObject({
      statusSchema: { required: ['state'] },
    });
  });

  it('gives the same object when the name is taken', () => {
    const before = written();

    expect(renameItem(before, 'properties', 'tier', 'code')).toBe(before);
    expect(renameItem(before, 'properties', 'tier', 'domain')).toBe(before);
    expect(renameItem(before, 'mirrors', 'domain', 'deploys')).toBe(before);
    expect(renameItem(before, 'relations', 'system', 'uses')).toBe(before);
  });

  it.each(ONE)('gives the same object when one of %s has the name', (_kind, taken) => {
    const before = written();
    for (const [kind, name] of ONE) {
      expect(renameItem(before, kind, name, taken)).toBe(before);
    }
  });
});

describe('isRequired and setRequired', () => {
  it('reads it from the schema, and from the item of a relation', () => {
    expect(isRequired(written(), 'properties', 'tier')).toBe(true);
    expect(isRequired(written(), 'properties', 'cost')).toBe(false);
    expect(isRequired(minimal(), 'properties', 'cost')).toBe(false);
    expect(isRequired(written(), 'relations', 'system')).toBe(true);
    expect(isRequired(written(), 'relations', 'uses')).toBe(false);
  });

  it('writes it in the schema for a property', () => {
    const on = setRequired(written(), 'properties', 'cost', true);

    expect(on).toMatchObject({ schema: { required: ['tier', 'code', 'cost'] } });
    expect(on).toMatchObject({ schema: { properties: written().schema.properties } });
    expect(setRequired(on, 'properties', 'cost', false)).toEqual(written());
    expect(setRequired(written(), 'properties', 'tier', true)).toEqual(written());
    expect(setRequired(minimal(), 'properties', 'cost', true)).toMatchObject({
      schema: { required: ['cost'] },
    });
  });

  it('writes it in the item for a relation', () => {
    const on = setRequired(written(), 'relations', 'uses', true);

    expect(on).toMatchObject({
      schema: { required: ['tier', 'code'] },
      relations: { uses: { target: 'service', many: true, required: true } },
    });
    const off = setRequired(on, 'relations', 'uses', false);
    expect(isRequired(off, 'relations', 'uses')).toBe(false);
  });
});

describe('setAt', () => {
  const object = freeze({ type: 'array', items: { type: 'string', format: 'url' }, future: 1 });

  it('sets a value, and keeps the rest in its order', () => {
    expect(JSON.stringify(setAt(object, ['items', 'type'], 'number'))).toBe(
      JSON.stringify({ type: 'array', items: { type: 'number', format: 'url' }, future: 1 }),
    );
    expect(setAt(object, ['maxItems'], 0)).toEqual({ ...object, maxItems: 0 });
  });

  it('sets a value inside something that is absent', () => {
    expect(setAt(object, ['title', 'en'], 'Tags')).toEqual({ ...object, title: { en: 'Tags' } });
  });

  it('takes out what is undefined', () => {
    expect(setAt(object, ['items', 'format'], undefined)).toStrictEqual({
      type: 'array',
      items: { type: 'string' },
      future: 1,
    });
    expect(setAt(object, ['future'], undefined)).not.toHaveProperty('future');
  });
});

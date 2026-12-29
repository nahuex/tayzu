/** What a save would lose, and which scorecards use it (061 task 2.2, design D5). */
import { describe, expect, it } from 'vitest';

import { lossesOf, usersOf } from './compare.js';

type Fields = Record<string, unknown>;
type Losses = ReturnType<typeof lossesOf>;

const base = () => ({
  title: { en: 'Service' },
  schema: {
    properties: {
      tier: { type: 'string', title: { en: 'Tier' }, enum: ['gold'] },
      tags: { type: 'array', title: { en: 'Tags' }, items: { type: 'string' } },
    },
    required: [] as string[],
  },
  statusSchema: { properties: { health: { type: 'string', title: { en: 'Health' } } } },
  relations: { system: { title: { en: 'System' }, target: 'system', many: false } },
  mirrorProperties: { domain: { title: { en: 'Domain' }, path: 'system.$title' } },
  calculationProperties: {
    label: { title: { en: 'Label' }, type: 'string', calculation: '.identifier' },
  },
  aggregationProperties: {
    deploys: {
      title: { en: 'Deploys' },
      target: 'deployment',
      calculationSpec: { calculationBy: 'entities', func: 'count' },
    },
  },
});
type Base = ReturnType<typeof base>;

function after(change: (draft: Base) => void): Fields {
  const draft = base();
  change(draft);
  return draft;
}

describe('lossesOf', () => {
  it.each<[string, string, (draft: Base) => void]>([
    ['properties', 'tier', ({ schema }) => Reflect.deleteProperty(schema.properties, 'tier')],
    ['status', 'health', (draft) => Reflect.deleteProperty(draft, 'statusSchema')],
    ['relations', 'system', ({ relations }) => Reflect.deleteProperty(relations, 'system')],
    ['mirrors', 'domain', (draft) => Reflect.deleteProperty(draft, 'mirrorProperties')],
    ['calculations', 'label', (draft) => Reflect.deleteProperty(draft, 'calculationProperties')],
    ['aggregations', 'deploys', (draft) => Reflect.deleteProperty(draft, 'aggregationProperties')],
  ])('says a deleted one of %s', (kind, name, change) => {
    expect(lossesOf(base(), after(change))).toEqual([{ kind, name, why: 'deleted' }]);
  });

  it.each<[string, string, string, (draft: Base) => void]>([
    ['type', 'properties', 'tier', (d) => (d.schema.properties.tier.type = 'number')],
    [
      'format',
      'properties',
      'tier',
      (d) => Object.assign(d.schema.properties.tier, { format: 'url' }),
    ],
    ['items.type', 'properties', 'tags', (d) => (d.schema.properties.tags.items.type = 'number')],
    ['type', 'status', 'health', (d) => (d.statusSchema.properties.health.type = 'boolean')],
    ['type', 'calculations', 'label', (d) => (d.calculationProperties.label.type = 'number')],
    [
      'format',
      'calculations',
      'label',
      (d) => Object.assign(d.calculationProperties.label, { format: 'markdown' }),
    ],
  ])('says another %s of one of %s', (_, kind, name, change) => {
    expect(lossesOf(base(), after(change))).toEqual([{ kind, name, why: 'type' }]);
  });

  it.each<[string, string, string, (draft: Base) => void]>([
    ['target', 'relations', 'system', (d) => (d.relations.system.target = 'domain')],
    ['many', 'relations', 'system', (d) => (d.relations.system.many = true)],
    ['target', 'aggregations', 'deploys', (d) => (d.aggregationProperties.deploys.target = 'pod')],
  ])('says another %s of one of %s', (_, kind, name, change) => {
    expect(lossesOf(base(), after(change))).toEqual([{ kind, name, why: 'target' }]);
  });

  it('says nothing when nothing is lost', () => {
    const changed = after((draft) => {
      const { tier, tags } = draft.schema.properties;
      draft.title.en = 'Component';
      tier.title.en = 'Level';
      tier.enum.push('silver');
      draft.schema.properties = {
        tags: { ...tags, ...{ maxItems: 3 } },
        tier,
        ...{ added: { type: 'number', title: { en: 'Added' } } },
      };
      draft.schema.required.push('tier');
      Reflect.deleteProperty(draft.relations.system, 'many');
      Object.assign(draft.relations, { owner: { title: { en: 'Owner' }, target: 'team' } });
    });

    expect(lossesOf(base(), base())).toEqual([]);
    expect(lossesOf(base(), changed)).toEqual([]);
  });

  it('says that a name that goes to another kind is deleted', () => {
    const changed = after((draft) => {
      Reflect.deleteProperty(draft.schema.properties, 'tier');
      Object.assign(draft.mirrorProperties, {
        tier: { title: { en: 'Tier' }, path: 'system.tier' },
      });
    });

    expect(lossesOf(base(), changed)).toEqual([
      { kind: 'properties', name: 'tier', why: 'deleted' },
    ]);
  });

  it('says each one', () => {
    const losses = lossesOf(base(), { title: { en: 'Service' }, schema: { properties: {} } });

    expect(losses.map(({ name }) => name).sort()).toEqual(
      ['deploys', 'domain', 'health', 'label', 'system', 'tags', 'tier'].sort(),
    );
  });
});

describe('A property that a scorecard uses', () => {
  const query = (...conditions: Fields[]) => ({ combinator: 'and' as const, conditions });
  const card = (identifier: string, rules: Fields[], filter?: Fields) => ({
    identifier,
    title: identifier.toUpperCase(),
    ...(filter && { filter: query(filter) }),
    rules: rules.map((condition) => ({ query: query(condition) })),
  });
  const names = (losses: Losses, cards: ReturnType<typeof card>[]) =>
    usersOf(losses, cards).map(({ identifier }) => identifier);

  const is = (name: string) => ({ property: name, operator: 'isNotEmpty' });
  const points = (name: string) => ({ relation: name, operator: 'isNotEmpty' });
  const cards = [
    card('in-rule', [is('other'), is('tier')]),
    card('in-filter', [is('other')], is('tier')),
    card('status', [is('status:health')]),
    card('relation', [points('system')]),
    card('group', [query(is('other'), query(is('tier')))]),
    card('twice', [is('tier'), is('tier')], is('tier')),
    card('other', [is('other'), is('health'), is('system'), points('tier')]),
  ];

  it('gives the ones whose filter or rule names it, each once', () => {
    expect(names([{ kind: 'properties', name: 'tier', why: 'deleted' }], cards)).toEqual([
      'in-rule',
      'in-filter',
      'group',
      'twice',
    ]);
  });

  it('tells a status and a relation from a property', () => {
    expect(names([{ kind: 'status', name: 'health', why: 'type' }], cards)).toEqual(['status']);
    expect(names([{ kind: 'relations', name: 'system', why: 'target' }], cards)).toEqual([
      'relation',
    ]);
  });

  it.each(['mirrors', 'calculations', 'aggregations'] as const)('finds one of %s', (kind) => {
    const user = card('user', [is('worked')]);

    expect(names([{ kind, name: 'worked', why: 'deleted' }], [user, ...cards])).toEqual(['user']);
  });

  it('gives none when nothing is lost, or nothing uses it', () => {
    expect(usersOf([], cards)).toEqual([]);
    expect(usersOf([{ kind: 'properties', name: 'nope', why: 'deleted' }], cards)).toEqual([]);
  });
});

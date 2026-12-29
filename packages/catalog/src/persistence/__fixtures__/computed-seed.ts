/** Blueprints, direct seeding and queries for the `computed-*.int.test.ts` files (011 tasks 3.1 to 3.5). */
import { randomUUID } from 'node:crypto';

import { withTenantTransaction } from '@tayzu/db';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect } from 'vitest';

import { parseBlueprintDefinition } from '../../domain/blueprint-definition.js';
import { parseComputedDefinitions } from '../../domain/computed-definition.js';
import {
  resolveComputed,
  type ComputedBlueprint,
  type ComputedProperty,
} from '../../domain/computed-resolve.js';
import type { FilterBlueprint } from '../../domain/filter-types.js';
import { parseFilter, resolveFilter } from '../../domain/filter.js';
import { defaultCatalogLimits } from '../../domain/limits.js';
import { randomTenantId, type TestDb } from '../../service/__fixtures__/blueprint-test-helpers.js';
import { compileFilter, computedValues } from '../filter-sql.js';
import {
  catalogBlueprint,
  catalogEntity,
  catalogEntityRelation,
  catalogRelationDefinition,
} from '../schema.js';

type Json = Record<string, unknown>;

const title = { en: 'Title' };
const text = { type: 'string', title };
const number = { type: 'number', title };
const date = { ...text, format: 'date-time' };
const texts = { type: 'array', title, items: { type: 'string' } };
const to = (target: string, many = false) => ({ title, target, many });

const mirrors = (paths: Record<string, string>): Json =>
  Object.fromEntries(Object.entries(paths).map(([name, path]) => [name, { title: 'M', path }]));

const COUNT = { calculationBy: 'entities', func: 'count' };
const count = (target: string, rest: Json = {}): Json => ({
  title: 'A',
  target,
  calculationSpec: COUNT,
  ...rest,
});
const ofIncidents = (calculationSpec: Json, rest: Json = {}): Json =>
  count('incident', { calculationSpec, ...rest });
const ofHours = (func: string, rest: Json = {}): Json =>
  ofIncidents({ calculationBy: 'property', func, property: 'hours', ...rest });
const query = (...rules: Json[]): Json => ({ query: { combinator: 'and', rules } });
const open = query({ property: 'status', operator: '=', value: 'OPEN' });
const each = (averageOf: string, measureTimeBy?: string): Json => ({
  averageOf,
  ...(measureTimeBy !== undefined && { measureTimeBy }),
});
const ofEntities = { calculationBy: 'entities', func: 'average' };

interface Parts {
  properties?: Json;
  status?: Json;
  relations?: Json;
  computed?: Json;
}

function blueprint(identifier: string, parts: Parts = {}) {
  const { properties = {}, status, relations = {}, computed = {} } = parts;
  return {
    ...parseBlueprintDefinition({
      identifier,
      title,
      schema: { properties },
      ...(status !== undefined && { statusSchema: { properties: status } }),
      relations,
    }),
    computed: parseComputedDefinitions(computed, {
      taken: new Set(),
      limits: defaultCatalogLimits,
    }),
  };
}

const definitions = [
  blueprint('_team'),
  blueprint('domain', {
    relations: { parent: to('domain') },
    computed: {
      aggregationProperties: {
        services: count('service', {
          pathFilter: [{ path: ['systems', 'domain'], fromBlueprint: 'service' }],
        }),
      },
    },
  }),
  blueprint('system', {
    properties: {
      tier: text,
      note: text,
      weight: number,
      live: { type: 'boolean', title },
      releasedAt: date,
      tags: texts,
    },
    status: { health: text },
    relations: { domain: to('domain'), ownerTeam: to('_team') },
    computed: { aggregationProperties: { incidents: count('incident') } },
  }),
  blueprint('service', {
    relations: {
      system: to('system'),
      systems: to('system', true),
      parent: to('service'),
      mainIncident: to('incident'),
    },
    computed: {
      mirrorProperties: mirrors({
        systemTitle: 'system.$title',
        far: 'system.domain.parent.parent.parent.$title',
        parentId: 'parent.$identifier',
        team: 'system.$team',
        createdAt: 'system.$createdAt',
        updatedAt: 'system.$updatedAt',
        health: 'system.status:health',
        tier: 'system.tier',
        note: 'system.note',
        weight: 'system.weight',
        live: 'system.live',
        releasedAt: 'system.releasedAt',
        titles: 'systems.$title',
        tags: 'systems.tags',
        domainTitle: 'system.domain.$title',
        systemIncidents: 'system.incidents',
      }),
      aggregationProperties: {
        incidents: count('incident'),
        open: count('incident', open),
        ofLedger: count('incident', query({ relation: 'system', operator: '=', value: 'ledger' })),
        domains: count('domain', { pathFilter: [{ path: ['systems', 'domain'] }] }),
      },
    },
  }),
  blueprint('incident', {
    properties: { status: text, hours: number, at: date },
    relations: { service: to('service'), system: to('system') },
  }),
  // Its relation has the name of the one of `incident`.
  blueprint('change', { relations: { service: to('service') } }),
  // The numbers of its incidents. A blueprint has at most 10 aggregations.
  blueprint('team', {
    relations: { incidents: to('incident', true) },
    computed: {
      aggregationProperties: {
        count: count('incident'),
        sum: ofHours('sum'),
        min: ofHours('min'),
        max: ofHours('max'),
        median: ofHours('median'),
        average: ofHours('average', { averageOf: 'total' }),
      },
    },
  }),
  blueprint('period', {
    relations: { incidents: to('incident', true) },
    computed: {
      aggregationProperties: {
        perDay: ofIncidents({ ...ofEntities, ...each('day', '$createdAt') }, open),
        perHour: ofIncidents({ ...ofEntities, ...each('hour') }, open),
        perWeek: ofIncidents({ ...ofEntities, ...each('week') }, open),
        perMonth: ofIncidents({ ...ofEntities, ...each('month') }, open),
        perDayAt: ofIncidents({ ...ofEntities, ...each('day', 'at') }, open),
        hoursPerDay: ofHours('average', each('day')),
      },
    },
  }),
];

type SeedBlueprint = (typeof definitions)[number];

const byIdentifier = new Map(definitions.map((item) => [item.identifier, item]));

function found(identifier: string): SeedBlueprint {
  const definition = byIdentifier.get(identifier);
  if (definition === undefined) throw new Error(`no blueprint ${identifier}`);
  return definition;
}

const find = (identifier: string): ComputedBlueprint | undefined => byIdentifier.get(identifier);

/** How a property of a blueprint is worked out. */
export function planFor(blueprintIdentifier: string, name: string): ComputedProperty {
  const plan = resolveComputed(found(blueprintIdentifier), find, new Date()).get(name);
  if (plan === undefined) throw new Error(`no plan for ${blueprintIdentifier}.${name}`);
  return plan;
}

export interface EntitySeed {
  readonly title?: string;
  readonly spec?: Json;
  readonly status?: Json;
  readonly relations?: Record<string, string | readonly string[]>;
  readonly createdAt?: Date;
  readonly updatedAt?: Date;
}

/** Entities by blueprint, then by identifier. */
export type ComputedSeed = Record<string, Record<string, EntitySeed>>;

export interface ComputedWorld {
  readonly tenantId: string;
  readonly blueprintId: (identifier: string) => string;
}

function idOf(ids: ReadonlyMap<string, string>, name: string): string {
  const id = ids.get(name);
  if (id === undefined) throw new Error(`not in the seed: ${name}`);
  return id;
}

/** A new tenant with every blueprint above and these entities, written directly, without validation. */
export async function seedComputed(owner: TestDb, seed: ComputedSeed): Promise<ComputedWorld> {
  const tenantId = randomTenantId();
  const at = new Date('2026-01-01T00:00:00Z');
  const audit = {
    createdAt: at,
    createdByType: 'user',
    createdById: 'seed',
    updatedAt: at,
    updatedByType: 'user',
    updatedById: 'seed',
  };
  const blueprintIds = new Map(definitions.map((item) => [item.identifier, randomUUID()]));
  await owner.insert(catalogBlueprint).values(
    definitions.map(({ identifier, schema, statusSchema }) => ({
      id: idOf(blueprintIds, identifier),
      tenantId,
      identifier,
      title,
      schema,
      statusSchema: statusSchema ?? null,
      version: 1,
      ...audit,
    })),
  );

  const relations = definitions.flatMap((source) =>
    Object.entries(source.relations).map(([identifier, { target, many }]) => ({
      key: `${source.identifier} ${identifier}`,
      row: {
        id: randomUUID(),
        tenantId,
        sourceBlueprintId: idOf(blueprintIds, source.identifier),
        identifier,
        title,
        targetBlueprintId: idOf(blueprintIds, target),
        many,
        required: false,
      },
    })),
  );
  await owner.insert(catalogRelationDefinition).values(relations.map(({ row }) => row));
  const relationIds = new Map(relations.map(({ key, row }) => [key, row.id]));

  const rows = Object.entries(seed).flatMap(([source, entities]) =>
    Object.entries(entities).map(([identifier, entity]) => ({
      source,
      identifier,
      entity,
      id: randomUUID(),
    })),
  );
  const entityIds = new Map(
    rows.map(({ source, identifier, id }) => [`${source} ${identifier}`, id]),
  );
  await owner.insert(catalogEntity).values(
    rows.map(({ source, identifier, entity, id }) => ({
      id,
      tenantId,
      blueprintId: idOf(blueprintIds, source),
      identifier,
      title: entity.title ?? identifier,
      specProperties: entity.spec ?? {},
      statusProperties: entity.status ?? null,
      generation: 1,
      version: 1,
      ...audit,
      createdAt: entity.createdAt ?? at,
      updatedAt: entity.updatedAt ?? at,
    })),
  );

  const edges = rows.flatMap(({ source, id, entity }) =>
    Object.entries(entity.relations ?? {}).flatMap(([name, targets]) =>
      [targets].flat().map((target, position) => ({
        tenantId,
        sourceEntityId: id,
        relationDefinitionId: idOf(relationIds, `${source} ${name}`),
        scope: 'spec' as const,
        targetEntityId: idOf(
          entityIds,
          `${found(source).relations[name]?.target ?? 'no such relation'} ${target}`,
        ),
        position,
      })),
    ),
  );
  if (edges.length > 0) await owner.insert(catalogEntityRelation).values(edges);
  return { tenantId, blueprintId: (identifier) => idOf(blueprintIds, identifier) };
}

export interface ReadOptions {
  readonly authorizationFilter?: SQL;
  /** The plan as one that was worked out with everything (D5). */
  readonly restricted?: boolean;
  /** Works the values out for this tenant, and not for the one of the entities. */
  readonly tenantId?: string;
}

const planned = (blueprintIdentifier: string, name: string, restricted?: boolean) => {
  const plan = planFor(blueprintIdentifier, name);
  return restricted === true ? { ...plan, restricted } : plan;
};

const scopeOf = ({ authorizationFilter }: ReadOptions) =>
  authorizationFilter === undefined ? {} : { authorizationFilter };

/**
 * The value of a property for every entity of its blueprint, by identifier, or
 * `{ problem }` when it has one. Checks that each entity has exactly one row,
 * that no value is a JSON null or comes with a problem, and that none is old.
 */
export async function readValues(
  pool: TestDb,
  world: ComputedWorld,
  blueprintIdentifier: string,
  name: string,
  options: ReadOptions = {},
): Promise<Json> {
  const tenantId = options.tenantId ?? world.tenantId;
  const base = sql`select id from catalog_entity where tenant_id = ${world.tenantId}
    and blueprint_id = ${world.blueprintId(blueprintIdentifier)}`;
  const values = computedValues(planned(blueprintIdentifier, name, options.restricted), base, {
    tenantId,
    ...scopeOf(options),
  });
  return withTenantTransaction(pool.$client, { tenantId: world.tenantId }, async (client) => {
    const db = drizzle(client);
    const entities = await db.execute<{ id: string; identifier: string }>(
      sql`select id, identifier from catalog_entity where id in (${base})`,
    );
    const { rows } = await db.execute<{
      id: string;
      value: unknown;
      kind: string | null;
      problem: string | null;
      stale: boolean;
    }>(sql`select *, jsonb_typeof(value) as kind from (${values}) v`);
    expect(rows.map(({ id }) => id).sort()).toEqual(entities.rows.map(({ id }) => id).sort());
    const byId = new Map(rows.map((row) => [row.id, row]));
    return Object.fromEntries(
      entities.rows.map(({ id, identifier }) => {
        const row = byId.get(id);
        expect(row?.stale).toBe(false);
        expect(row?.kind).not.toBe('null');
        if (row?.problem != null) expect(row.value).toBeNull();
        return [identifier, row?.problem == null ? row?.value : { problem: row.problem }];
      }),
    );
  });
}

export type Rule = readonly [property: string, operator: string, value?: unknown];

/**
 * The identifiers that a filter by one property selects, sorted. Checks that the
 * filter is null on no entity.
 */
export async function filterBy(
  pool: TestDb,
  world: ComputedWorld,
  blueprintIdentifier: string,
  [property, operator, value]: Rule,
  options: ReadOptions = {},
): Promise<string[]> {
  const definition = found(blueprintIdentifier);
  const plan = planned(blueprintIdentifier, property, options.restricted);
  const known: FilterBlueprint = {
    ...definition,
    computed: { [property]: { property: plan.property, plan } },
  };
  const rule = { property, operator, ...(value !== undefined && { value }) };
  const filter = resolveFilter(parseFilter({ combinator: 'and', rules: [rule] }), {
    blueprint: known,
    blueprints: () => undefined,
    now: new Date(),
  });
  const fragment = compileFilter(filter, {
    tenantId: world.tenantId,
    caller: { actorId: 'nobody', teams: [] },
    ...scopeOf(options),
  });
  return withTenantTransaction(pool.$client, { tenantId: world.tenantId }, async (client) => {
    const { rows } = await drizzle(client).execute<{ identifier: string; passed: boolean | null }>(
      sql`select identifier, ${fragment} as passed from catalog_entity
        where tenant_id = ${world.tenantId}
          and blueprint_id = ${world.blueprintId(blueprintIdentifier)}`,
    );
    expect(rows.filter((row) => row.passed === null)).toEqual([]);
    return rows
      .filter((row) => row.passed)
      .map((row) => row.identifier)
      .sort();
  });
}

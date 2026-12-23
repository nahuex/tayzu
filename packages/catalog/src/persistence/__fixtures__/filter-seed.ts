/** Blueprints and direct seeding for the filter tests (005 groups 3 to 7). */
import { randomUUID } from 'node:crypto';

import { parseBlueprintDefinition } from '../../domain/blueprint-definition.js';
import { randomTenantId, type TestDb } from '../../service/__fixtures__/blueprint-test-helpers.js';
import {
  catalogBlueprint,
  catalogEntity,
  catalogEntityRelation,
  catalogRelationDefinition,
} from '../schema.js';

const title = { en: 'Title' };
const text = { type: 'string', title };
const texts = { type: 'array', title, items: { type: 'string' } };
const date = { ...text, format: 'date-time' };
const relation = (target: string, flags: object = {}) => ({ title, target, ...flags });
const ownerTeam = relation('_team');

function blueprint(
  identifier: string,
  relations: Record<string, unknown> = {},
  rest: Record<string, unknown> = {},
) {
  return parseBlueprintDefinition({
    identifier,
    title,
    schema: { properties: {} },
    relations,
    ...rest,
  });
}

export type SeedBlueprint = ReturnType<typeof blueprint>;

/** Every name and value that must never be in the text of a query starts with `marker`. */
const definitions = [
  blueprint(
    'service',
    {
      system: relation('system'),
      runtime: relation('system', { required: true }),
      lead: relation('_user'),
      reviewers: relation('_user', { many: true }),
      teams: relation('_team', { many: true }),
      dependsOn: relation('service', { many: true }),
      uses: relation('system', { many: true }),
      ownerTeam,
    },
    {
      schema: {
        properties: {
          tier: { ...text, enum: ['critical', 'high', 'low'] },
          language: text,
          owner: text,
          replicas: { type: 'number', title },
          active: { type: 'boolean', title },
          releasedAt: date,
          tags: texts,
          ports: { type: 'array', title, items: { type: 'number' } },
          flags: { type: 'array', title, items: { type: 'boolean' } },
          config: { type: 'object', title },
        },
      },
      statusSchema: {
        properties: {
          health: text,
          load: { type: 'number', title },
          checkedAt: date,
          alerts: texts,
        },
      },
    },
  ),
  blueprint('deployment', { service: relation('service'), ownerTeam }),
  blueprint('system', { domain: relation('domain'), ownerTeam }),
  blueprint('domain', { ownerTeam }),
  blueprint('squad', { parent: relation('squad'), ownerTeam }),
  blueprint('_user', { memberOf: relation('_team') }),
  blueprint('_team', { parent: relation('_team') }),
  blueprint(
    'markerBlueprint',
    { markerRelation: relation('markerBlueprint'), markerLead: relation('_user') },
    {
      schema: {
        properties: {
          markerText: text,
          markerNumber: { type: 'number', title },
          markerFlag: { type: 'boolean', title },
          markerDate: date,
          markerList: texts,
          markerObject: { type: 'object', title },
        },
      },
      statusSchema: { properties: { markerStatus: text } },
    },
  ),
];

const byIdentifier = new Map<string, SeedBlueprint>(
  definitions.map((item) => [item.identifier, item]),
);

export const findBlueprint = (identifier: string): SeedBlueprint | undefined =>
  byIdentifier.get(identifier);

type Targets = Record<string, string | readonly string[]>;

export interface EntitySeed {
  readonly title?: string;
  readonly spec?: Record<string, unknown>;
  readonly status?: Record<string, unknown>;
  readonly relations?: Targets;
  /** Relations an integration observed: never seen by a filter. */
  readonly statusRelations?: Targets;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

/** Entities by blueprint, then by identifier. */
export type CatalogSeed = Record<string, Record<string, EntitySeed>>;

export interface World {
  readonly tenantId: string;
  readonly blueprintId: (identifier: string) => string;
  readonly entityId: (blueprintIdentifier: string, identifier: string) => string;
}

function getter(ids: ReadonlyMap<string, string>) {
  return (...names: string[]): string => {
    const id = ids.get(names.join(' '));
    if (id === undefined) throw new Error(`not in the seed: ${names.join(' ')}`);
    return id;
  };
}

/**
 * A new tenant with every blueprint above and these entities. It writes the rows
 * directly, without validation, so a value may be of an older type.
 */
export async function seedCatalog(owner: TestDb, seed: CatalogSeed): Promise<World> {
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
  const blueprintId = getter(blueprintIds);
  await owner.insert(catalogBlueprint).values(
    definitions.map(({ identifier, schema, statusSchema }) => ({
      id: blueprintId(identifier),
      tenantId,
      identifier,
      title,
      schema,
      statusSchema: statusSchema ?? null,
      version: 1,
      ...audit,
    })),
  );

  const definitionIds = new Map<string, string>();
  await owner.insert(catalogRelationDefinition).values(
    definitions.flatMap((source) =>
      Object.entries(source.relations).map(([identifier, { target, many, required }]) => {
        const id = randomUUID();
        definitionIds.set(`${source.identifier} ${identifier}`, id);
        return {
          id,
          tenantId,
          sourceBlueprintId: blueprintId(source.identifier),
          identifier,
          title,
          targetBlueprintId: blueprintId(target),
          many,
          required,
        };
      }),
    ),
  );
  const definitionId = getter(definitionIds);

  const rows = Object.entries(seed).flatMap(([source, entities]) =>
    Object.entries(entities).map(([identifier, entity]) => ({ source, identifier, entity })),
  );
  const entityIds = new Map(
    rows.map(({ source, identifier }) => [`${source} ${identifier}`, randomUUID()]),
  );
  const entityId = getter(entityIds);
  await owner.insert(catalogEntity).values(
    rows.map(({ source, identifier, entity }) => ({
      id: entityId(source, identifier),
      tenantId,
      blueprintId: blueprintId(source),
      identifier,
      title: entity.title ?? identifier,
      specProperties: entity.spec ?? {},
      statusProperties: entity.status ?? null,
      generation: 1,
      version: 1,
      ...audit,
      createdById: entity.createdBy ?? 'seed',
      updatedById: entity.updatedBy ?? 'seed',
      createdAt: entity.createdAt === undefined ? at : new Date(entity.createdAt),
      updatedAt: entity.updatedAt === undefined ? at : new Date(entity.updatedAt),
    })),
  );

  const edges = rows.flatMap(({ source, identifier, entity }) =>
    (['spec', 'status'] as const).flatMap((scope) =>
      Object.entries((scope === 'spec' ? entity.relations : entity.statusRelations) ?? {}).flatMap(
        ([name, targets]) =>
          [targets].flat().map((target, position) => ({
            tenantId,
            sourceEntityId: entityId(source, identifier),
            relationDefinitionId: definitionId(source, name),
            scope,
            targetEntityId: entityId(
              findBlueprint(source)?.relations[name]?.target ?? 'no such relation',
              target,
            ),
            position,
          })),
      ),
    ),
  );
  if (edges.length > 0) await owner.insert(catalogEntityRelation).values(edges);
  return { tenantId, blueprintId, entityId };
}

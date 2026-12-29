/**
 * The blueprints of a tenant with the properties that Tayzu works out (011 design D2): what each one
 * is, and whether a save leaves one that cannot be worked out any more.
 */
import { RESOURCE_KINDS, type CerbosClient } from '@tayzu/authz';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { readComputedDefinitions } from '../domain/computed-definition.js';
import {
  calculationsBasis,
  type ComputedBlueprint,
  computedProblems,
  type ComputedProperty,
  type ComputedType,
  resolveComputed,
} from '../domain/computed-resolve.js';
import type { CatalogContext } from '../domain/context.js';
import { CatalogError } from '../domain/errors.js';
import {
  hasComputedBlueprints,
  selectBlueprintsWithRelations,
} from '../persistence/blueprints-repository.js';
import { countFailedCalculations } from '../persistence/calculations-repository.js';
import { callerMayEach } from './caller-may.js';
import { planEntityList } from './entity-list-plan.js';

/** Most properties of other blueprints that an error names. */
const MAX_NAMED = 10;

/** What a reader needs to show a value and to filter by it. */
export interface ComputedPropertyOutput {
  readonly kind: ComputedProperty['kind'];
  readonly property: ComputedType;
  /** Only who can see everything in the organization gets it (D5). */
  readonly restricted: boolean;
  /** In how many entities a calculation has no value because it failed. */
  readonly failed?: number;
}

export type ComputedBlueprints = ReadonlyMap<string, ComputedBlueprint>;

/** Every blueprint of the tenant, or none when no one has these properties. */
export async function loadComputedBlueprints(
  tx: NodePgDatabase,
  tenantId: string,
): Promise<ComputedBlueprints> {
  if (!(await hasComputedBlueprints(tx, tenantId))) return new Map();
  const rows = await selectBlueprintsWithRelations(tx, tenantId);
  return new Map(
    rows.map((row) => [
      row.identifier,
      {
        identifier: row.identifier,
        schema: row.schema as ComputedBlueprint['schema'],
        statusSchema: (row.status_schema ?? undefined) as ComputedBlueprint['statusSchema'],
        relations: row.relations,
        computed: readComputedDefinitions(row.computed),
      },
    ]),
  );
}

/** How each property of `identifier` is worked out. */
export function resolveIn(
  blueprints: ComputedBlueprints,
  identifier: string,
): ReadonlyMap<string, ComputedProperty> {
  const blueprint = blueprints.get(identifier);
  if (blueprint?.computed === undefined) return new Map();
  return resolveComputed(blueprint, (name) => blueprints.get(name), new Date());
}

/** `undefined` for a blueprint with none, as in an answer of before. */
export function describeComputed(
  identifier: string,
  blueprints: ComputedBlueprints,
): Record<string, ComputedPropertyOutput> | undefined {
  const resolved = resolveIn(blueprints, identifier);
  if (resolved.size === 0) return undefined;
  return Object.fromEntries(
    [...resolved].map(([name, { kind, property, restricted }]) => [
      name,
      { kind, property, restricted },
    ]),
  );
}

/** How many of its calculations failed, for a caller who may know it (D5). */
export async function withFailures(
  { tx, authz, ctx }: { tx: NodePgDatabase; authz: CerbosClient; ctx: CatalogContext },
  blueprintId: string,
  blueprint: ComputedBlueprint | undefined,
  computed: Record<string, ComputedPropertyOutput>,
): Promise<Record<string, ComputedPropertyOutput>> {
  if (blueprint?.computed?.calculationProperties === undefined) return computed;
  const basis = calculationsBasis(blueprint);
  const failures = await countFailedCalculations(tx, ctx.tenantId, blueprintId, basis);
  if (failures.size === 0) return computed;
  // With one that was worked out with everything, it would be a hint about what they cannot see.
  const isAnyRestricted = [...failures.keys()].some((name) => computed[name]?.restricted);
  const plan = isAnyRestricted ? await planEntityList(authz, ctx) : undefined;
  const listsAll = plan?.kind === 'allowed' && plan.filter === undefined;
  return Object.fromEntries(
    Object.entries(computed).map(([name, output]) => {
      const failed = failures.get(name);
      const isTold = failed !== undefined && (!output.restricted || listsAll);
      return [name, { ...output, ...(isTold && { failed }) }];
    }),
  );
}

/**
 * Refuses what the transaction has just written to `identifier` when a property of any blueprint
 * cannot be worked out with it.
 */
export async function refuseBrokenComputed(
  { tx, authz, ctx }: { tx: NodePgDatabase; authz: CerbosClient; ctx: CatalogContext },
  identifier: string,
): Promise<ComputedBlueprints> {
  const blueprints = await loadComputedBlueprints(tx, ctx.tenantId);
  const now = new Date();
  const problems = [...blueprints.values()].flatMap((blueprint) =>
    computedProblems(blueprint, (name) => blueprints.get(name), now).map((problem) => ({
      ...problem,
      blueprint: blueprint.identifier,
    })),
  );
  const own = problems.filter(({ blueprint }) => blueprint === identifier);
  if (own.length > 0) {
    throw new CatalogError('CATALOG_VALIDATION_FAILED', 'Blueprint definition is invalid', {
      issues: own.map(({ path, message }) => ({ path, message })),
    });
  }
  if (problems.length === 0) return blueprints;

  const others = [...new Set(problems.map(({ blueprint }) => blueprint))];
  const visible = await callerMayEach(
    authz,
    ctx,
    others.map((other) => ({
      kind: RESOURCE_KINDS.catalogBlueprint,
      action: 'view',
      resourceId: other,
    })),
  );
  const named = problems.filter(({ blueprint }) => visible[others.indexOf(blueprint)] === true);
  const notVisible = problems.length - named.length;
  throw new CatalogError(
    'CATALOG_REFERENCE_VIOLATION',
    'Properties of other blueprints are worked out with this one',
    {
      details: {
        usedBy: named
          .slice(0, MAX_NAMED)
          .map(({ blueprint, name }) => ({ blueprint, property: name })),
        ...(notVisible > 0 && { notVisible }),
      },
    },
  );
}

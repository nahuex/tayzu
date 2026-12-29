/**
 * Writes the entity of something that lives in another table (006 design D2), as a workflow, in the
 * transaction that writes that table: both are there, or neither. Only for the reserved blueprints,
 * which only the `system` actor writes. The operation around was already authorized.
 */
import { SpanStatusCode } from '@opentelemetry/api';
import type { CerbosClient } from '@tayzu/authz';
import type { PoolClient } from 'pg';

import type { CatalogContext } from '../domain/context.js';
import { defaultCatalogLimits } from '../domain/limits.js';
import { tracer } from '../telemetry/instruments.js';
import { deleteEntityHandler, upsertEntityHandler } from './entities.js';
import type { CatalogOperationResult, InsideDecision } from './pipeline.js';

const WRITER_ID = 'workflows';

export interface ReservedEntity {
  readonly blueprint: string;
  readonly identifier: string;
  readonly title: string;
  readonly icon?: string;
  readonly properties?: Record<string, unknown>;
  readonly relations?: Record<string, string | string[]>;
}

interface ReservedEntityParams {
  /** Of the transaction that is open, with its tenant set. */
  readonly client: PoolClient;
  /** Who asked for it. The history of the entity names them behind `system`. */
  readonly ctx: CatalogContext;
}

/** For `emitAuditMutationLog`, once the transaction is committed. */
export interface ReservedEntityResult {
  readonly audit?: CatalogOperationResult<unknown>['audit'];
}

function assertReserved(blueprint: string): void {
  if (!blueprint.startsWith('_')) throw new Error('Only for the entities of a reserved blueprint');
}

function asSystem({ tenantId, actor, principal }: CatalogContext): CatalogContext {
  return {
    tenantId,
    actor: { type: 'system', id: WRITER_ID, onBehalfOf: { type: actor.type, id: actor.id } },
    ...(principal && { principal }),
  };
}

/** The handlers name what they write in the active span, which would be the one of the operation. */
function inSpan(
  name: string,
  write: () => Promise<CatalogOperationResult<unknown>>,
): Promise<ReservedEntityResult> {
  return tracer.startActiveSpan(name, async (span) => {
    try {
      const { audit } = await write();
      return { ...(audit && { audit }) };
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}

/** With `recheck: false` nobody asks. */
const ALREADY_AUTHORIZED: InsideDecision = {
  isPending: false,
  ask: () => Promise.reject(new Error('The operation around was already authorized')),
};

const upsert = upsertEntityHandler({
  limits: defaultCatalogLimits,
  ownership: undefined,
  recheck: false,
});

/** Creates it, or replaces all that it has. */
export async function upsertReservedEntity({
  client,
  ctx,
  entity: { blueprint, identifier, title, icon, properties, relations },
}: ReservedEntityParams & { readonly entity: ReservedEntity }): Promise<ReservedEntityResult> {
  assertReserved(blueprint);
  const input = {
    blueprint,
    identifier,
    title,
    ...(icon !== undefined && { icon }),
    spec: { properties: properties ?? {}, relations: relations ?? {} },
    mode: 'replace',
  } as const;
  return inSpan('catalog.entity.upsert', () =>
    upsert({
      ctx: asSystem(ctx),
      client,
      input,
      authorizedAttributes: undefined,
      decision: ALREADY_AUTHORIZED,
    }),
  );
}

/** Refused, as any deletion, while another entity points to it. */
export async function deleteReservedEntity({
  client,
  ctx,
  authz,
  blueprint,
  identifier,
}: ReservedEntityParams & {
  readonly authz: CerbosClient;
  readonly blueprint: string;
  readonly identifier: string;
}): Promise<ReservedEntityResult> {
  assertReserved(blueprint);
  const remove = deleteEntityHandler({
    authz,
    limits: defaultCatalogLimits,
    ownership: undefined,
    recheck: false,
  });
  return inSpan('catalog.entity.delete', () =>
    remove({
      ctx: asSystem(ctx),
      client,
      input: { blueprint, identifier },
      authorizedAttributes: undefined,
      decision: ALREADY_AUTHORIZED,
    }),
  );
}

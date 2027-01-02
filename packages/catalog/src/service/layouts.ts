/**
 * Page layout operations (047 design D4, D7, D9; tasks 6.3-6.5): one layout
 * for each blueprint, which every user of the tenant sees. A layout is
 * presentation only, so the reserved-blueprint guard does not apply (Q12) and
 * no change event is written (D9).
 */
import { trace } from '@opentelemetry/api';
import { RESOURCE_KINDS, type CerbosClient } from '@tayzu/authz';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import { parseObject } from '../domain/customization-document.js';
import { CatalogError } from '../domain/errors.js';
import { BLUEPRINT_IDENTIFIER_PATTERN, guardIdentifier } from '../domain/identifiers.js';
import {
  assertLayoutIds,
  parseLayout,
  resolveLayout,
  type CatalogLayout,
  type ResolvedLayout,
} from '../domain/layout.js';
import { appendAuditEvent } from '../persistence/audit-events.js';
import {
  selectBlueprintRow,
  type BlueprintRepositoryTx,
  type BlueprintRow,
} from '../persistence/blueprints-repository.js';
import {
  UNIQUE_VIOLATION_SQLSTATE,
  isForeignKeyViolationCode,
  pgErrorInfo,
} from '../persistence/db-errors.js';
import {
  deleteLayoutRow,
  insertLayoutRow,
  selectLayoutRow,
  updateLayoutRow,
} from '../persistence/layouts-repository.js';
import { loadBlueprintDefinition } from './blueprints.js';
import { callerMay } from './caller-may.js';
import { layoutRecord } from './audit-records.js';
import { defineCatalogOperation, type AuthorizationDeclaration } from './pipeline.js';

export interface GetLayoutInput {
  readonly blueprint: string;
}
export type ResetLayoutInput = GetLayoutInput;
export interface SetLayoutInput {
  readonly blueprint: string;
  readonly layout: CatalogLayout;
  /** The version the change is based on; absent for the first layout. */
  readonly expectedVersion?: number;
}

export interface LayoutOutput {
  /** `null` when the blueprint has none, so the UI uses its default. */
  readonly layout: ResolvedLayout | null;
  readonly version: number | null;
  /** Whether the caller may change it. The write is authorized again. */
  readonly canUpdate: boolean;
}

export interface CreateLayoutServiceOptions {
  readonly pool: Pool;
  readonly authz: CerbosClient;
}

export interface LayoutService {
  readonly get: (rawContext: unknown, input: GetLayoutInput) => Promise<LayoutOutput>;
  readonly set: (rawContext: unknown, input: SetLayoutInput) => Promise<LayoutOutput>;
  readonly reset: (rawContext: unknown, input: ResetLayoutInput) => Promise<void>;
}

/** The blueprint of the input; a malformed one becomes `_`, which no blueprint has. */
function blueprintOf(input: GetLayoutInput): string {
  return guardIdentifier(input.blueprint, BLUEPRINT_IDENTIFIER_PATTERN);
}

function layoutCheck(
  action: 'view' | 'update' | 'delete',
  input: GetLayoutInput,
): AuthorizationDeclaration {
  const blueprintId = blueprintOf(input);
  return {
    kind: RESOURCE_KINDS.blueprintLayout,
    action,
    resourceId: blueprintId,
    attributes: { blueprintId },
  };
}

function parseSetInput(input: unknown): { layout: CatalogLayout; expectedVersion: unknown } {
  const { layout, expectedVersion } = parseObject(input, '', [
    'blueprint',
    'layout',
    'expectedVersion',
  ]);
  return { layout: parseLayout(layout), expectedVersion };
}

/** Records the blueprint on the operation's span and loads its row, or fails as not found. */
async function requireBlueprint(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  input: GetLayoutInput,
): Promise<BlueprintRow> {
  const identifier = blueprintOf(input);
  trace.getActiveSpan()?.setAttribute('tayzu.catalog.blueprint.identifier', identifier);
  const row = await selectBlueprintRow(tx, tenantId, identifier);
  if (!row) throw blueprintNotFound();
  return row;
}

function blueprintNotFound(): CatalogError {
  return new CatalogError('CATALOG_NOT_FOUND', 'Blueprint not found');
}

function versionConflict(): CatalogError {
  return new CatalogError('CATALOG_VERSION_CONFLICT', 'Layout was updated by someone else');
}

/** Another first write won, or the blueprint was deleted meanwhile; anything else is unchanged. */
function throwMappedInsertError(error: unknown): never {
  const { code, constraint } = pgErrorInfo(error);
  if (code === UNIQUE_VIOLATION_SQLSTATE && constraint === 'catalog_blueprint_layout_pk') {
    throw versionConflict();
  }
  if (isForeignKeyViolationCode(code) && constraint === 'catalog_blueprint_layout_blueprint_fk') {
    throw blueprintNotFound();
  }
  throw error;
}

export function createLayoutService({ pool, authz }: CreateLayoutServiceOptions): LayoutService {
  const get = defineCatalogOperation<GetLayoutInput, LayoutOutput>({
    name: 'layout.get',
    pool,
    authz,
    authorization: ({ input }) => layoutCheck('view', input),
    handler: async ({ ctx, client, input }) => {
      const tx = drizzle(client);
      const blueprint = await requireBlueprint(tx, ctx.tenantId, input);
      const row = await selectLayoutRow(tx, ctx.tenantId, blueprint.id);
      const layout =
        row === undefined
          ? null
          : resolveLayout(
              row.layout as CatalogLayout,
              await loadBlueprintDefinition(tx, ctx.tenantId, blueprint),
            );
      const canUpdate = await callerMay(authz, ctx, layoutCheck('update', input));
      return { output: { layout, version: row?.version ?? null, canUpdate } };
    },
  });

  const set = defineCatalogOperation<SetLayoutInput, LayoutOutput>({
    name: 'layout.set',
    pool,
    authz,
    authorization: ({ input }) => layoutCheck('update', input),
    validateInput: parseSetInput,
    handler: async ({ ctx, client, input }) => {
      // Pure and already checked by `validateInput`; parsed again for its values.
      const { layout, expectedVersion } = parseSetInput(input);
      const tx = drizzle(client);
      const blueprint = await requireBlueprint(tx, ctx.tenantId, input);

      const current = await selectLayoutRow(tx, ctx.tenantId, blueprint.id, { forUpdate: true });
      // With no layout the only valid version is an absent one, and the reverse.
      if (expectedVersion !== current?.version) throw versionConflict();

      const definition = await loadBlueprintDefinition(tx, ctx.tenantId, blueprint);
      assertLayoutIds(layout, definition);

      const version = (current?.version ?? 0) + 1;
      const row = {
        tenantId: ctx.tenantId,
        blueprintId: blueprint.id,
        layout,
        version,
        now: new Date(),
        actor: ctx.actor,
      };
      if (current) await updateLayoutRow(tx, row);
      else await insertLayoutRow(tx, row).catch(throwMappedInsertError);
      await appendAuditEvent(tx, ctx, {
        action: current ? 'updated' : 'created',
        ...layoutRecord(blueprint.identifier),
        ...(current && { before: current.layout as object }),
        after: layout,
      });

      return {
        // This caller was just allowed to update it.
        output: { layout: resolveLayout(layout, definition), version, canUpdate: true },
        audit: {
          mutation: current ? 'updated' : 'created',
          resourceKind: 'layout',
          blueprintIdentifier: blueprint.identifier,
          resourceIdentifier: blueprint.identifier,
          version,
        },
      };
    },
  });

  const reset = defineCatalogOperation<ResetLayoutInput, undefined>({
    name: 'layout.reset',
    pool,
    authz,
    authorization: ({ input }) => layoutCheck('delete', input),
    handler: async ({ ctx, client, input }) => {
      const tx = drizzle(client);
      const blueprint = await requireBlueprint(tx, ctx.tenantId, input);
      const row = await deleteLayoutRow(tx, ctx.tenantId, blueprint.id);
      if (row === undefined) return { output: undefined };
      const { layout, version } = row;
      await appendAuditEvent(tx, ctx, {
        action: 'deleted',
        ...layoutRecord(blueprint.identifier),
        before: layout as object,
      });
      return {
        output: undefined,
        audit: {
          mutation: 'deleted',
          resourceKind: 'layout',
          blueprintIdentifier: blueprint.identifier,
          resourceIdentifier: blueprint.identifier,
          version,
        },
      };
    },
  });

  return { get, set, reset };
}

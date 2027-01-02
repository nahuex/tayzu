/**
 * Operations of an organization's appearance (047 design D6, D7, D9; tasks
 * 8.2-8.3): the display name, the icon and the banner, one for each tenant.
 */
import { RESOURCE_KINDS, type CerbosClient } from '@tayzu/authz';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import { parseAppearance, type OrganizationAppearance } from '../domain/appearance.js';
import { invalidField, isRecord } from '../domain/customization-document.js';
import { CatalogError } from '../domain/errors.js';
import { appendAuditEvent } from '../persistence/audit-events.js';
import {
  insertAppearanceRow,
  selectAppearanceRow,
  updateAppearanceRow,
  type AppearanceRow,
} from '../persistence/appearance-repository.js';
import { UNIQUE_VIOLATION_SQLSTATE, pgErrorInfo } from '../persistence/db-errors.js';
import { callerMay } from './caller-may.js';
import { defineCatalogOperation, type AuthorizationDeclaration } from './pipeline.js';

/** The whole appearance: a part that is not sent is removed. */
export interface SetAppearanceInput extends OrganizationAppearance {
  /** The version the change is based on; absent for the first appearance. */
  readonly expectedVersion?: number;
}

export interface AppearanceOutput extends OrganizationAppearance {
  /** `null` when the organization has not set one. */
  readonly version: number | null;
  /** Whether the caller may change it. The write is authorized again. */
  readonly canUpdate: boolean;
}

export interface CreateAppearanceServiceOptions {
  readonly pool: Pool;
  readonly authz: CerbosClient;
}

export interface AppearanceService {
  readonly get: (rawContext: unknown) => Promise<AppearanceOutput>;
  readonly set: (rawContext: unknown, input: SetAppearanceInput) => Promise<AppearanceOutput>;
}

/** The resource id in Cerbos and in the audit event: a literal, never text of the tenant (D7). */
const APPEARANCE_RESOURCE_ID = 'appearance';

function appearanceCheck(action: 'view' | 'update'): AuthorizationDeclaration {
  return {
    kind: RESOURCE_KINDS.organizationAppearance,
    action,
    resourceId: APPEARANCE_RESOURCE_ID,
  };
}

function parseSetInput(input: unknown): {
  appearance: OrganizationAppearance;
  expectedVersion: unknown;
} {
  if (!isRecord(input)) invalidField('', 'Value must be an object');
  // The rest keeps every other own key, `__proto__` included, for the parser to refuse.
  const { expectedVersion, ...document } = input;
  return { appearance: parseAppearance(document), expectedVersion };
}

function appearanceFromRow(row: AppearanceRow): OrganizationAppearance {
  return {
    ...(row.display_name !== null && { displayName: row.display_name }),
    ...(row.icon !== null && { icon: row.icon }),
    ...(row.banner !== null && { banner: row.banner }),
  };
}

function versionConflict(): CatalogError {
  return new CatalogError('CATALOG_VERSION_CONFLICT', 'Appearance was updated by someone else');
}

/** Another first write won; anything else is unchanged. */
function throwMappedInsertError(error: unknown): never {
  const { code, constraint } = pgErrorInfo(error);
  if (code === UNIQUE_VIOLATION_SQLSTATE && constraint === 'catalog_organization_appearance_pkey') {
    throw versionConflict();
  }
  throw error;
}

export function createAppearanceService({
  pool,
  authz,
}: CreateAppearanceServiceOptions): AppearanceService {
  const get = defineCatalogOperation<undefined, AppearanceOutput>({
    name: 'appearance.get',
    pool,
    authz,
    authorization: () => appearanceCheck('view'),
    handler: async ({ ctx, client }) => {
      const row = await selectAppearanceRow(drizzle(client), ctx.tenantId);
      const canUpdate = await callerMay(authz, ctx, appearanceCheck('update'));
      return {
        output: { ...(row && appearanceFromRow(row)), version: row?.version ?? null, canUpdate },
      };
    },
  });

  const set = defineCatalogOperation<SetAppearanceInput, AppearanceOutput>({
    name: 'appearance.set',
    pool,
    authz,
    authorization: () => appearanceCheck('update'),
    validateInput: parseSetInput,
    handler: async ({ ctx, client, input }) => {
      // Pure and already checked by `validateInput`; parsed again for its values.
      const { appearance, expectedVersion } = parseSetInput(input);
      const tx = drizzle(client);

      const current = await selectAppearanceRow(tx, ctx.tenantId, { forUpdate: true });
      // With no appearance the only valid version is an absent one, and the reverse.
      if (expectedVersion !== current?.version) throw versionConflict();

      const version = (current?.version ?? 0) + 1;
      const row = {
        tenantId: ctx.tenantId,
        appearance,
        version,
        now: new Date(),
        actor: ctx.actor,
      };
      if (current) await updateAppearanceRow(tx, row);
      else await insertAppearanceRow(tx, row).catch(throwMappedInsertError);
      await appendAuditEvent(tx, ctx, {
        action: current ? 'updated' : 'created',
        kind: 'appearance',
        id: APPEARANCE_RESOURCE_ID,
        ...(current && { before: appearanceFromRow(current) }),
        after: appearance,
      });

      return {
        // This caller was just allowed to update it.
        output: { ...appearance, version, canUpdate: true },
        audit: {
          mutation: current ? 'updated' : 'created',
          resourceKind: 'appearance',
          resourceIdentifier: APPEARANCE_RESOURCE_ID,
          version,
        },
      };
    },
  });

  return { get: (rawContext) => get(rawContext, undefined), set };
}

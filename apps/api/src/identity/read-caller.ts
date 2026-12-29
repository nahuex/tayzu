/**
 * Somebody of the organization as their sign-in would tell Cerbos about them (014 design D4), for who
 * asks what they can do.
 */
import { MACHINE_PRINCIPAL, readMemberPrincipal } from '@tayzu/auth';
import type { ReadCaller } from '@tayzu/catalog';
import { withTenantTransaction } from '@tayzu/db';
import type { Pool } from 'pg';

import type { AuthRepository } from './auth-repository.js';
import { readAllApiKeys, readApiKeyMetadata } from './credentials.js';

interface UserRow {
  readonly status: string | null;
  readonly accountKind: string | null;
}

function readUser(
  appPool: Pool,
  tenantId: string,
  identifier: string,
): Promise<UserRow | undefined> {
  return withTenantTransaction(appPool, { tenantId }, async (client) => {
    const { rows } = await client.query<UserRow>(
      `select e.spec_properties ->> 'status' as status,
              e.spec_properties ->> 'accountKind' as "accountKind"
         from catalog_entity e
         join catalog_blueprint b on b.tenant_id = e.tenant_id and b.id = e.blueprint_id
        where e.tenant_id = $1 and b.identifier = '_user' and e.identifier = $2`,
      [tenantId, identifier],
    );
    return rows[0];
  });
}

export function createReadCaller({
  appPool,
  authRepository,
}: {
  readonly appPool: Pool;
  readonly authRepository: AuthRepository;
}): ReadCaller {
  return async ({ tenantId }, identifier) => {
    const user = await readUser(appPool, tenantId, identifier);
    if (user === undefined) return undefined;
    const isActive = user.status === 'Active';

    if (user.accountKind === 'service') {
      const keys = await readAllApiKeys(authRepository, tenantId);
      const own = keys.filter(
        ({ enabled, metadata }) => enabled && readApiKeyMetadata(metadata).userId === identifier,
      );
      return { isActive, ids: own.map(({ id }) => id), principal: MACHINE_PRINCIPAL };
    }

    const member = await authRepository.memberByEmail(tenantId, identifier);
    if (member === undefined) return undefined;
    return {
      isActive: isActive && !member.banned,
      ids: [member.userId],
      principal: await readMemberPrincipal(appPool, tenantId, {
        email: identifier,
        memberRole: member.role,
      }),
    };
  };
}

/**
 * The records that the identity operations leave in the audit log (015 design D2, Q13, Q14).
 *
 * People, invitations and credentials live in the `auth` schema, which another role writes, so their
 * change and its record cannot share a transaction. The record is written right after, and when it
 * fails the change stays and telemetry says it (T1). What `tayzu_app` writes itself, a revocation and
 * the request to delete the organization, has its record in the same transaction.
 *
 * A record never has a secret, a token, a link or the identifier that Visma Connect gives.
 */
import { emitIdentityEvent, recordIdentityMetric } from '@tayzu/auth';
import {
  appendAuditEvent,
  type AuditEventAuthor,
  type AuditEventRecord,
} from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';

import type { AuthRepository } from './auth-repository.js';

export type IdentityAuditKind =
  'credential' | 'invitation' | 'organization' | 'second_factor' | 'sso_account';

export type IdentityAuditRecord = AuditEventRecord & { readonly kind: IdentityAuditKind };

export interface IdentityAudit {
  /** In the transaction of the change: without the record there is no change. */
  readonly within: (
    client: PoolClient,
    author: AuditEventAuthor,
    record: IdentityAuditRecord,
  ) => Promise<void>;
  /** After the change, which stays when this fails. Never throws. */
  readonly after: (author: AuditEventAuthor, record: IdentityAuditRecord) => Promise<void>;
  /** The same for a record of a member, whose id it has: the name is their email. */
  readonly afterOfMember: (author: AuditEventAuthor, record: IdentityAuditRecord) => Promise<void>;
}

/** An administrator, or whoever did it to their own account. */
export const personOf = (tenantId: string, id: string): AuditEventAuthor => ({
  tenantId,
  actor: { type: 'user', id },
});

const within: IdentityAudit['within'] = async (client, author, record) => {
  await appendAuditEvent(drizzle(client), author, record);
};

export function createIdentityAudit(
  appPool: Pool,
  authRepository: Pick<AuthRepository, 'userInTenant'>,
): IdentityAudit {
  const write = async (
    author: AuditEventAuthor,
    record: IdentityAuditRecord,
    nameOf?: () => Promise<string | undefined>,
  ): Promise<void> => {
    const { tenantId } = author;
    try {
      const name = (await nameOf?.()) ?? record.name;
      await withTenantTransaction(appPool, { tenantId }, (client) =>
        within(client, author, { ...record, ...(name !== undefined && { name }) }),
      );
    } catch {
      // No text of the error: it can have an email.
      const attributes = { 'tayzu.tenant.id': tenantId, 'tayzu.audit.kind': record.kind };
      emitIdentityEvent({ name: 'catalog.audit.write_failed', severity: 'ERROR', attributes });
      recordIdentityMetric('tayzu.audit.write_failures', 1, attributes);
    }
  };
  return {
    within,
    after: (author, record) => write(author, record),
    afterOfMember: (author, record) =>
      write(
        author,
        record,
        async () => (await authRepository.userInTenant(author.tenantId, record.id))?.email,
      ),
  };
}

interface Invitation {
  readonly id: string;
  readonly email?: string;
}

const PENDING = { state: 'pending' } as const;
const LINKED_ACCOUNT = { provider: 'visma-connect' } as const;

export const invitationCreated = (
  { id, email }: Invitation,
  role: string,
): IdentityAuditRecord => ({
  action: 'created',
  kind: 'invitation',
  id,
  ...(email !== undefined && { name: email }),
  after: { ...PENDING, role },
});

/** What happened to one that was waiting. */
export const invitationUpdated = (
  { id, email }: Invitation,
  after: Readonly<Record<string, string | boolean>>,
): IdentityAuditRecord => ({
  action: 'updated',
  kind: 'invitation',
  id,
  ...(email !== undefined && { name: email }),
  before: PENDING,
  after,
});

export const accountLinked = (userId: string): IdentityAuditRecord => ({
  action: 'created',
  kind: 'sso_account',
  id: userId,
  after: LINKED_ACCOUNT,
});

export const accountUnlinked = (userId: string): IdentityAuditRecord => ({
  action: 'deleted',
  kind: 'sso_account',
  id: userId,
  before: LINKED_ACCOUNT,
});

export const secondFactorReset = (userId: string, reason: string): IdentityAuditRecord => ({
  action: 'updated',
  kind: 'second_factor',
  id: userId,
  after: { state: 'reset', reason },
});

export const credentialCreated = (credential: {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly serviceAccount?: string | undefined;
}): IdentityAuditRecord => ({
  action: 'created',
  kind: 'credential',
  id: credential.id,
  name: credential.name,
  after: {
    state: 'active',
    kind: credential.kind,
    ...(credential.serviceAccount !== undefined && { serviceAccount: credential.serviceAccount }),
  },
});

/** The old one: the new one is in `replacedBy`, and has no record of its own. */
export const credentialRotated = (
  id: string,
  name: string,
  wasRevoked: boolean,
  replacedBy: string,
): IdentityAuditRecord => ({
  action: 'updated',
  kind: 'credential',
  id,
  name,
  before: { state: wasRevoked ? 'revoked' : 'active' },
  after: { state: 'rotated', replacedBy },
});

export const credentialRevoked = (id: string, name: string): IdentityAuditRecord => ({
  action: 'updated',
  kind: 'credential',
  id,
  name,
  before: { state: 'active' },
  after: { state: 'revoked' },
});

export const deletionRequested = (tenantId: string, purgeAfter: string): IdentityAuditRecord => ({
  action: 'updated',
  kind: 'organization',
  id: tenantId,
  after: { state: 'deletion_requested', purgeAfter },
});

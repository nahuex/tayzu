/**
 * What `../audit-log.int.test.ts` and `../audit-history.int.test.ts` share (015 design D3 to D5): the
 * service, and rows that are written as the owner, so that a test decides who, when and what.
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';

import { nextSeq } from '../../persistence/change-events.js';
import { createAuditLogService } from '../audit-log.js';
import { authz } from './authz-test-helpers.js';

export type Json = Record<string, unknown>;
export interface Author {
  readonly type: string;
  readonly id: string;
}
type NamedAuthor = Author & { readonly name: string | null };

export interface AuditItem {
  readonly id: string;
  readonly occurredAt: string;
  readonly actor: NamedAuthor;
  readonly onBehalfOf?: NamedAuthor | undefined;
  readonly action: string;
  readonly kind: string;
  readonly resource: { readonly id: string; readonly name: unknown };
  readonly blueprint: string | null;
  readonly changedFields: readonly string[];
  readonly before: object | null;
  readonly after: object | null;
}
export interface AuditPage {
  readonly items: readonly AuditItem[];
  readonly cursor?: string;
  readonly searchedUntil?: string;
}

type Options = Omit<Parameters<typeof createAuditLogService>[0], 'authz'>;

/** The real service. An input can be one that its types refuse. */
export function auditLogOf(options: Options) {
  const service = createAuditLogService({ authz, ...options });
  return {
    list: (by: unknown, input: object = {}): Promise<AuditPage> => service.list(by, input),
    ofEntity: (by: unknown, input: object): Promise<AuditPage> =>
      service.ofEntity(by, input as Parameters<typeof service.ofEntity>[1]),
  };
}

/** Names as the host gives them. `asked` has every id that it was asked for. */
export function namesOf(known: Readonly<Record<string, string>>) {
  const asked: string[] = [];
  const readNames = (_ctx: unknown, ids: readonly string[]) => {
    asked.push(...ids);
    return Promise.resolve(new Map(Object.entries(known).filter(([id]) => ids.includes(id))));
  };
  return { asked, readNames };
}

export const MIB = 1024 * 1024;
export const DAY = 86_400_000;
export const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY);

/** As the limit counts it. */
export const bytesOf = (items: readonly AuditItem[]): number =>
  items
    .flatMap(({ before, after }) => [before, after])
    .reduce((sum, value) => sum + (value ? Buffer.byteLength(JSON.stringify(value)) : 0), 0);

interface Common {
  readonly at?: Date;
  readonly by?: Author;
  readonly behalfOf?: Author;
  readonly action?: string;
  readonly kind?: string;
  readonly id?: string;
}
export interface Change extends Common {
  readonly blueprint?: string;
  readonly snapshot?: Json;
  readonly cause?: Json;
  readonly trace?: string;
}
export interface AuditRecord extends Common {
  readonly blueprint?: string | null;
  readonly name?: string | null;
  readonly changed?: readonly string[];
  readonly before?: Json | null;
  readonly after?: Json | null;
  readonly trace?: string;
}

const ANA: Author = { type: 'user', id: 'ana' };
const entityValues = { title: 'The api', spec: { properties: {}, relations: {} }, status: null };

/** Writes rows of this tenant, in this order. Each gives its `seq`, which is the id of the item. */
export function rowsOf(on: Pool | PoolClient, tenantId: string) {
  return {
    /** Of `catalog_change_event`. */
    change: async ({
      at = new Date(),
      by = ANA,
      behalfOf,
      action = 'updated',
      kind = 'entity',
      blueprint = 'service',
      id = 'api',
      snapshot = entityValues,
      cause,
      trace,
    }: Change = {}): Promise<string> => {
      const seq = String(await nextSeq(drizzle(on), tenantId));
      await on.query(
        `insert into catalog_change_event
           (tenant_id, seq, occurred_at, actor_type, actor_id, on_behalf_of_type, on_behalf_of_id,
            action, resource_kind, blueprint_identifier, resource_identifier, version,
            changed_fields, snapshot, trace_id, cause)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 987654, '{title,icon,spec}', $12, $13, $14)`,
        [
          tenantId,
          seq,
          at,
          by.type,
          by.id,
          behalfOf?.type ?? null,
          behalfOf?.id ?? null,
          action,
          kind,
          blueprint,
          id,
          JSON.stringify(snapshot),
          trace ?? null,
          cause ? JSON.stringify(cause) : null,
        ],
      );
      return seq;
    },
    /** Of `audit_event`. */
    record: async ({
      at = new Date(),
      by = ANA,
      behalfOf,
      action = 'updated',
      kind = 'layout',
      id = 'service',
      name = null,
      blueprint = null,
      changed = ['table'],
      before = null,
      after = null,
      trace,
    }: AuditRecord = {}): Promise<string> => {
      const seq = String(await nextSeq(drizzle(on), tenantId));
      await on.query(
        `insert into audit_event
           (tenant_id, seq, occurred_at, actor_type, actor_id, on_behalf_of_type, on_behalf_of_id,
            action, resource_kind, resource_id, resource_name, blueprint_identifier,
            changed_fields, before, after, trace_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          tenantId,
          seq,
          at,
          by.type,
          by.id,
          behalfOf?.type ?? null,
          behalfOf?.id ?? null,
          action,
          kind,
          id,
          name,
          blueprint,
          changed,
          before && JSON.stringify(before),
          after && JSON.stringify(after),
          trace ?? null,
        ],
      );
      return seq;
    },
  };
}

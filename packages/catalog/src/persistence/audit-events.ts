/**
 * The record of a change of what is no blueprint and no entity (015 design D1 to D3). It is a row
 * of `audit_event`, in the transaction of the change, with a `seq` of the counter of
 * `catalog_change_event`.
 *
 * That counter is one row per tenant, so this is the last write of the transaction. What `before`
 * and `after` hold is of the caller, which MUST leave out every secret.
 */
import { trace } from '@opentelemetry/api';
import { sql } from 'drizzle-orm';

import { areCanonicallyEqual } from '../domain/canonical.js';
import type { Principal } from '../domain/context.js';
import { type ChangeEventTransaction, nextSeq } from './change-events.js';

/** A larger value is not stored, and the names of what changed are. */
const MAX_VALUE_BYTES = 256 * 1024;

export interface AuditEventAuthor {
  readonly tenantId: string;
  readonly actor: Principal & { onBehalfOf?: Principal };
}

export interface AuditEventRecord {
  readonly action: 'created' | 'updated' | 'deleted';
  readonly kind: string;
  readonly id: string;
  readonly name?: string;
  readonly blueprint?: string;
  readonly before?: object;
  readonly after?: object;
}

function changedFieldsOf(before: object | undefined, after: object | undefined): string[] {
  const [old, current] = [
    new Map(Object.entries(before ?? {})),
    new Map(Object.entries(after ?? {})),
  ];
  return [...new Set([...old.keys(), ...current.keys()])]
    .filter(
      (key) =>
        !old.has(key) || !current.has(key) || !areCanonicallyEqual(old.get(key), current.get(key)),
    )
    .sort();
}

/** Returns its `seq`, or nothing for an update that changes nothing, which has no record. */
export async function appendAuditEvent(
  tx: ChangeEventTransaction,
  { tenantId, actor }: AuditEventAuthor,
  { action, kind, id, name, blueprint, before, after }: AuditEventRecord,
): Promise<bigint | undefined> {
  const changedFields = changedFieldsOf(before, after);
  if (action === 'updated' && changedFields.length === 0) return undefined;

  const values = [before, after].map((value) =>
    value === undefined ? null : JSON.stringify(value),
  );
  const fits = values.every((value) => Buffer.byteLength(value ?? '') <= MAX_VALUE_BYTES);
  const [stored, next] = fits ? values : [];
  const seq = await nextSeq(tx, tenantId);
  await tx.execute(sql`
    insert into audit_event
      (tenant_id, seq, occurred_at, actor_type, actor_id, on_behalf_of_type, on_behalf_of_id,
       action, resource_kind, resource_id, resource_name, blueprint_identifier, changed_fields,
       before, after, trace_id)
    values
      (${tenantId}, ${seq}, ${new Date()}, ${actor.type}, ${actor.id},
       ${actor.onBehalfOf?.type ?? null}, ${actor.onBehalfOf?.id ?? null},
       ${action}, ${kind}, ${id}, ${name ?? null}, ${blueprint ?? null},
       ${sql.param(changedFields)}::text[], ${stored ?? null}::jsonb, ${next ?? null}::jsonb,
       ${trace.getActiveSpan()?.spanContext().traceId ?? null})
  `);
  return seq;
}

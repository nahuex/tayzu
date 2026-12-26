/** The rows of `integration_entity`: what an integration wrote, and when it was last seen. */
import { ENTITY_IDENTIFIER_PATTERN } from '@tayzu/catalog';
import { readEntityIds, type CatalogContext } from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';

import type { EntityRef } from './write-entity.js';

export type Pool = Parameters<typeof withTenantTransaction>[0];

export interface EntityRecordOptions {
  readonly pool: Pool;
  /** Of the integration: its actor is the author of what it created. */
  readonly context: CatalogContext;
}

/** Entities of the source, each one once. */
export class SeenEntities {
  readonly byBlueprint = new Map<string, Map<string, boolean | undefined>>();

  /** `own` is whether the integration is its author, when that is known. */
  add({ blueprint, identifier }: EntityRef, own?: boolean): void {
    // No entity has it, and the database may refuse the text.
    if (!ENTITY_IDENTIFIER_PATTERN.test(identifier)) return;
    const seen = this.byBlueprint.get(blueprint) ?? new Map<string, boolean | undefined>();
    seen.set(identifier, own ?? seen.get(identifier));
    this.byBlueprint.set(blueprint, seen);
  }
}

export interface EntityRecord {
  save(seen: SeenEntities): Promise<void>;
  /** What the integration created in `blueprints` and was not seen since `openRecord`, the last blueprint first. */
  readMissing(blueprints: readonly string[]): Promise<EntityRef[]>;
  countCreated(): Promise<number>;
}

export async function openRecord({ pool, context }: EntityRecordOptions): Promise<EntityRecord> {
  const { tenantId, actor } = context;
  // As text: a `Date` loses the microseconds, and what was seen just before would count as seen now.
  const { rows } = await withTenantTransaction(pool, context, (client) =>
    client.query<{ now: string }>('select clock_timestamp()::text as now'),
  );
  const openedAt = rows[0]?.now;

  return {
    async save({ byBlueprint }) {
      if (byBlueprint.size === 0) return;
      await withTenantTransaction(pool, context, async (client) => {
        const known = new Map<string, boolean>();
        const unknown: string[] = [];
        for (const [blueprint, seen] of byBlueprint) {
          const identifiers = [...seen.keys()];
          const ids = await readEntityIds(client, { tenantId, blueprint, identifiers });
          for (const [identifier, id] of ids) {
            const own = seen.get(identifier);
            if (own === undefined) unknown.push(id);
            else known.set(id, own);
          }
        }
        // `greatest`: if the clock goes back, what was seen must not look missing. The lock skips
        // an entity that somebody is deleting, which would break the foreign key.
        if (known.size > 0) {
          await client.query(
            `insert into integration_entity
               (tenant_id, integration_id, entity_id, created, last_seen_at)
             select e.tenant_id, $2, e.id, s.own, greatest(clock_timestamp(), $5::timestamptz)
               from unnest($3::uuid[], $4::boolean[]) as s (id, own)
               join catalog_entity e on e.tenant_id = $1 and e.id = s.id
                for key share of e
             on conflict (tenant_id, integration_id, entity_id)
             do update set created = excluded.created, last_seen_at = excluded.last_seen_at`,
            [tenantId, actor.id, [...known.keys()], [...known.values()], openedAt],
          );
        }
        if (unknown.length > 0) {
          await client.query(
            `update integration_entity
                set last_seen_at = greatest(clock_timestamp(), $4::timestamptz)
              where tenant_id = $1 and integration_id = $2 and entity_id = any($3::uuid[])`,
            [tenantId, actor.id, unknown, openedAt],
          );
        }
      });
    },

    readMissing: (blueprints) =>
      withTenantTransaction(pool, context, async (client) => {
        const missing = await client.query<{ blueprint: string; identifier: string }>(
          `select b.identifier as blueprint, e.identifier
             from integration_entity w
             join catalog_entity e on e.tenant_id = w.tenant_id and e.id = w.entity_id
             join catalog_blueprint b on b.tenant_id = e.tenant_id and b.id = e.blueprint_id
            where w.tenant_id = $1 and w.integration_id = $2 and w.created
              and w.last_seen_at < $3::timestamptz
              and b.identifier = any($4::text[])
              and e.created_by_type = $5 and e.created_by_id = $6
            order by array_position($4::text[], b.identifier) desc, e.identifier`,
          [tenantId, actor.id, openedAt, blueprints, actor.type, actor.id],
        );
        return missing.rows;
      }),

    countCreated: () =>
      withTenantTransaction(pool, context, async (client) => {
        const created = await client.query<{ count: number }>(
          `select count(*)::int as count from integration_entity
            where tenant_id = $1 and integration_id = $2 and created`,
          [tenantId, actor.id],
        );
        return created.rows[0]?.count ?? 0;
      }),
  };
}

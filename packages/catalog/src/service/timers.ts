/**
 * The timers of the entities (060 design D2, D3): a write keeps them, and a turn of the worker writes one
 * change for each one that ended. It answers nobody, so it asks Cerbos nothing.
 */
import { withTenantTransaction } from '@tayzu/db';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import type { ParsedPropertySchema } from '../domain/blueprint-definition.js';
import { isTimer } from '../domain/property-schema.js';
import { appendChangeEvent } from '../persistence/change-events.js';
import { LOCK_NOT_AVAILABLE_SQLSTATE, pgErrorInfo } from '../persistence/db-errors.js';
import { giveWay } from '../persistence/rule-results-repository.js';
import {
  type EndedTimer,
  hasEndedTimers,
  holdNextChange,
  lockEntitiesWithEnded,
  saveTimers,
  takeEndedTimers,
  type TimerToKeep,
} from '../persistence/timers-repository.js';
import { countEnded, countTooOld, observeTimers } from '../telemetry/timers.js';
import { buildEntityOutput, buildEntitySnapshot, loadRelationBags } from './entity-page.js';

/** One that was over for longer when it was written starts nothing, as an old change (006 D5). */
const TOO_OLD_MS = 24 * 3_600_000;
const TIMERS_AT_ONCE = 200;
/** Nobody did it: time did. Who set the timer is in the change. */
const ACTOR = { type: 'system', id: 'timers' } as const;

type Properties = Readonly<Record<string, unknown>>;

const timeOf = (value: unknown): number | undefined =>
  typeof value === 'string' ? new Date(value).getTime() : undefined;

export const timersOf = ({ properties }: ParsedPropertySchema): string[] =>
  Object.keys(properties).filter((name) => isTimer(properties[name]));

/** In the write of an entity. The same date again does nothing. */
export async function keepTimers(
  tx: NodePgDatabase,
  entity: { readonly tenantId: string; readonly entityId: string },
  write: {
    readonly schema: ParsedPropertySchema;
    readonly before?: unknown;
    readonly after: Properties;
    readonly setSeq: bigint;
    readonly now: Date;
  },
): Promise<void> {
  const { schema, after, setSeq, now } = write;
  const before = (write.before ?? {}) as Properties;
  const changed = timersOf(schema).filter((name) => timeOf(before[name]) !== timeOf(after[name]));
  if (changed.length === 0) return;
  const kept: TimerToKeep[] = changed.flatMap((property) => {
    const time = timeOf(after[property]);
    if (time === undefined) return [];
    return [{ property, endsAt: time < now.getTime() - TOO_OLD_MS ? null : new Date(time) }];
  });
  const gone = changed.filter((name) => after[name] === undefined);
  await saveTimers(tx, entity, { kept, gone, setSeq });
  countTooOld(kept.filter(({ endsAt }) => endsAt === null).length);
}

export interface TimersOptions {
  /** As `tayzu_app`. */
  readonly pool: Pool;
  readonly now?: () => Date;
  /** Of one step. */
  readonly limits?: { readonly timers?: number };
}

export interface TimersStep {
  /** `lost`: somebody was writing. The next turn takes them. */
  readonly outcome: 'ended' | 'idle' | 'lost';
  readonly ended: number;
}

export interface Timers {
  /** One step. There can be more until it is `idle`. */
  end(tenantId: string): Promise<TimersStep>;
}

export function createTimers({
  pool,
  now = () => new Date(),
  limits: { timers: limit = TIMERS_AT_ONCE } = {},
}: TimersOptions): Timers {
  async function endSome(tx: NodePgDatabase, tenantId: string, at: Date): Promise<EndedTimer[]> {
    await giveWay(tx);
    // First the place, and then only what nobody has: nobody waits for this turn while it waits.
    await holdNextChange(tx, tenantId);
    const entities = await lockEntitiesWithEnded(tx, tenantId, at, limit);
    const byId = new Map(entities.map((entity) => [entity.id, entity]));
    const ended = await takeEndedTimers(tx, tenantId, [...byId.keys()], at, limit);
    const bags = await loadRelationBags(tx, tenantId, entities);
    for (const timer of ended) {
      const entity = byId.get(timer.entity_id);
      const relations = bags.get(timer.entity_id);
      if (entity === undefined || relations === undefined) continue;
      const output = buildEntityOutput(entity.blueprint, entity, relations);
      await appendChangeEvent(tx, {
        tenantId,
        actor: ACTOR,
        action: 'timer_expired',
        resourceKind: 'entity',
        blueprintIdentifier: entity.blueprint,
        resourceIdentifier: entity.identifier,
        version: entity.version,
        changedFields: [],
        snapshot: {
          ...buildEntitySnapshot(output),
          timer: {
            property: timer.property,
            endsAt: new Date(timer.ends_at).toISOString(),
            setSeq: timer.set_seq,
          },
        },
        occurredAt: at,
      });
    }
    return ended;
  }

  return {
    async end(tenantId) {
      const at = now();
      const context = { tenantId };
      const isAny = await withTenantTransaction(pool, context, (client) =>
        hasEndedTimers(drizzle(client), tenantId, at),
      );
      if (!isAny) return { outcome: 'idle', ended: 0 };
      return observeTimers(tenantId, async () => {
        let ended: readonly EndedTimer[];
        try {
          ended = await withTenantTransaction(pool, context, (client) =>
            endSome(drizzle(client), tenantId, at),
          );
        } catch (error) {
          if (pgErrorInfo(error).code !== LOCK_NOT_AVAILABLE_SQLSTATE) throw error;
          return { outcome: 'lost', ended: 0 };
        }
        for (const { ends_at: end, set_at: set } of ended) {
          const since = Math.max(new Date(end).getTime(), new Date(set ?? end).getTime());
          countEnded(at.getTime() - since);
        }
        // Somebody has the rest of them.
        return { outcome: ended.length > 0 ? 'ended' : 'lost', ended: ended.length };
      });
    },
  };
}

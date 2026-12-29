/**
 * Writes one change for each reminder and each date of a rule that came (057 design D3). It answers nobody, so
 * it asks Cerbos nothing.
 */
import { withTenantTransaction } from '@tayzu/db';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import { hasDeadline, nextNotice, type RuleWithDeadline } from '../domain/rule-deadline.js';
import { LOCK_NOT_AVAILABLE_SQLSTATE, pgErrorInfo } from '../persistence/db-errors.js';
import {
  type DueNotice,
  hasDueNotices,
  holdDeadlines,
  saveNotices,
  selectDueNotices,
} from '../persistence/rule-deadlines-repository.js';
import {
  appendResultEvents,
  giveWay,
  keepRows,
  selectDefinitions,
} from '../persistence/rule-results-repository.js';
import { countNotice, observeDeadlines } from '../telemetry/rule-deadlines.js';
import { unique } from './rule-evaluation.js';

const DAY_MS = 86_400_000;
const NOTICES_AT_ONCE = 25;
/** One whose scorecard changed is for later: the loop looks at it before. */
const LATER_MS = 60_000;

export interface RuleNoticesOptions {
  /** As `tayzu_app`. */
  readonly pool: Pool;
  readonly now?: () => Date;
}

export interface NoticesStep {
  /** `lost`: somebody was writing. The next turn takes them. */
  readonly outcome: 'told' | 'idle' | 'lost';
  readonly told: number;
}

export interface RuleNotices {
  /** One step. There can be more until it is `idle`. Without `isTold`, nobody is told, now or later. */
  tell(tenantId: string, options: { readonly isTold: boolean }): Promise<NoticesStep>;
}

interface Told {
  readonly notice: 'reminder' | 'due';
  readonly lateMs: number;
}

interface Taken {
  /** With those that were left for later. */
  readonly count: number;
  readonly told: readonly Told[];
}

export function createRuleNotices({
  pool,
  now = () => new Date(),
}: RuleNoticesOptions): RuleNotices {
  async function tellSome(
    tx: NodePgDatabase,
    tenantId: string,
    isTold: boolean,
    at: Date,
  ): Promise<Taken> {
    await giveWay(tx);
    if (!(await holdDeadlines(tx, tenantId))) return { count: 0, told: [] };
    const due = await selectDueNotices(tx, tenantId, at, NOTICES_AT_ONCE);
    const idsOf = (key: 'scorecard_id' | 'entity_id') => unique(due.map((row) => row[key]));
    const scorecards = await keepRows(tx, 'catalog_scorecard', tenantId, idsOf('scorecard_id'));
    const entities = await keepRows(tx, 'catalog_entity', tenantId, idsOf('entity_id'));
    const definitions = await selectDefinitions(tx, tenantId, [...scorecards]);
    const found = due
      .filter((row) => scorecards.has(row.scorecard_id) && entities.has(row.entity_id))
      .map((row) => {
        const rules = definitions.get(row.scorecard_id)?.rules ?? [];
        const rule = rules.filter(hasDeadline).find(({ identifier }) => identifier === row.rule);
        return { row, rule: row.is_current ? rule : undefined };
      });
    await saveNotices(
      tx,
      tenantId,
      found.map(({ row, rule }) => ({
        scorecardId: row.scorecard_id,
        entityId: row.entity_id,
        rule: row.rule,
        ...nextOf(row, rule, at),
      })),
    );
    if (!isTold) return { count: due.length, told: [] };
    const told = found.flatMap(({ row, rule }) => (rule === undefined ? [] : [{ row, rule }]));
    await appendResultEvents(
      tx,
      tenantId,
      told.map(({ row, rule }) => eventOf(row, rule, at)),
      at,
      'timer_expired',
    );
    return {
      count: due.length,
      told: told.map(({ row }) => ({
        notice: isPast(row, at) ? 'due' : 'reminder',
        lateMs: at.getTime() - new Date(row.notice_at).getTime(),
      })),
    };
  }

  return {
    async tell(tenantId, { isTold }) {
      const at = now();
      const isAny = await withTenantTransaction(pool, { tenantId }, (client) =>
        hasDueNotices(drizzle(client), tenantId, at),
      );
      if (!isAny) return { outcome: 'idle', told: 0 };
      return observeDeadlines(
        tenantId,
        'catalog.rule_deadlines.turn',
        async (): Promise<NoticesStep> => {
          let taken: Taken;
          try {
            taken = await withTenantTransaction(pool, { tenantId }, (client) =>
              tellSome(drizzle(client), tenantId, isTold, at),
            );
          } catch (error) {
            if (pgErrorInfo(error).code !== LOCK_NOT_AVAILABLE_SQLSTATE) throw error;
            return { outcome: 'lost', told: 0 };
          }
          for (const one of taken.told) countNotice(one);
          return { outcome: taken.count > 0 ? 'told' : 'idle', told: taken.told.length };
        },
        ({ told }) => told,
      );
    },
  };
}

const isPast = ({ due_at }: DueNotice, at: Date): boolean => new Date(due_at) <= at;

/** When the next one is. Without its rule, the loop did not look at it yet. */
function nextOf(row: DueNotice, rule: RuleWithDeadline | undefined, at: Date) {
  const before = row.told_due_at === null ? null : new Date(row.told_due_at);
  if (rule === undefined) {
    return { noticeAt: new Date(at.getTime() + LATER_MS), toldDueAt: before };
  }
  const dueAt = new Date(row.due_at);
  const toldDueAt = isPast(row, at) ? dueAt : before;
  const { remindDays } = rule.deadline;
  return { noticeAt: nextNotice({ dueAt, remindDays, toldDueAt }, at), toldDueAt };
}

function eventOf(row: DueNotice, rule: RuleWithDeadline, at: Date) {
  const { blueprint, scorecard, entity } = row;
  const dueAt = new Date(row.due_at);
  const property = isPast(row, at) ? 'due_date' : 'reminder_date';
  return {
    identifier: `${scorecard}:${rule.identifier}:${entity}`,
    snapshot: {
      title: rule.title,
      blueprint,
      entity,
      scorecard,
      rule: rule.identifier,
      level: rule.level,
      before: null,
      after: {
        result: 'Not passed',
        result_last_change: new Date(row.since).toISOString(),
        due_date: dueAt.toISOString(),
        days_left: Math.max(0, Math.ceil((dueAt.getTime() - at.getTime()) / DAY_MS)),
      },
      causes: row.causes,
      ...(row.more_causes && { moreCauses: true }),
      timer: { property },
    },
  };
}

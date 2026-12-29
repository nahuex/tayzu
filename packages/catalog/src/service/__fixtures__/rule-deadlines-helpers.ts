/**
 * What `../rule-deadlines.int.test.ts` needs over `rule-results-helpers.ts` (057 design D1, D2, D4):
 * rules with a deadline, the dates that are stored, and exceptions. No operation writes an exception
 * yet, so the owner of the tables does.
 */
import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { createRuleDeadlines } from '../rule-deadlines.js';
import {
  HAS_LANGUAGE,
  HAS_OWNER,
  HOUR,
  openResultsWorld,
  type ResultsTenant,
} from './rule-results-helpers.js';
import { scorecardOf } from './scorecard-helpers.js';
import { groupService } from './scorecard-group-helpers.js';

type Json = Record<string, unknown>;

export interface DeadlineStep {
  readonly outcome: 'moved' | 'lost' | 'idle';
  readonly entities: number;
}
export interface RuleDeadlines {
  refresh(tenantId: string): Promise<DeadlineStep>;
}
export interface DeadlineLimits {
  readonly entities?: number;
}
const create: (options: {
  readonly pool: Pool;
  readonly now?: () => Date;
  readonly limits?: DeadlineLimits;
}) => RuleDeadlines = createRuleDeadlines;

/** A row of `catalog_rule_deadline`, without its key. */
export interface StoredDeadline {
  readonly basis: string;
  readonly since: Date;
  readonly due_at: Date;
  readonly notice_at: Date | null;
  readonly told_due_at: Date | null;
  readonly causes: readonly string[];
  readonly more_causes: boolean;
}

export const DAY = 24 * HOUR;
export const daysAfter = (from: Date, days: number): Date => new Date(from.getTime() + days * DAY);

/** The rule with this time to repair it. */
export const within = (rule: Json, days: number, remindDays?: readonly number[]): Json => ({
  ...rule,
  deadline: { days, ...(remindDays === undefined ? {} : { remindDays }) },
});

export const OWNER_IN_30 = within(HAS_OWNER, 30, [7, 1]);
/** `has-owner` has 30 days, with two reminders, and `has-language` has no deadline. */
export const WITH_DEADLINE = scorecardOf('production', [OWNER_IN_30, HAS_LANGUAGE]);

export async function openDeadlinesWorld() {
  const world = await openResultsWorld();
  const { app, owner } = world;
  const groups = groupService({ pool: app });

  function extended(tenant: ResultsTenant) {
    const { tenantId, clock } = tenant;

    const deadlinesWith = (limits?: DeadlineLimits, pool: Pool = app): RuleDeadlines =>
      create({ pool, now: () => clock.now, ...(limits === undefined ? {} : { limits }) });

    /** Steps until there is nothing to do. Gives the others. */
    async function settle(deadlines: RuleDeadlines = deadlinesWith()): Promise<DeadlineStep[]> {
      const steps: DeadlineStep[] = [];
      while (steps.length < 300) {
        const step = await deadlines.refresh(tenantId);
        if (step.outcome === 'idle') return steps;
        steps.push(step);
      }
      throw new Error('it is never idle');
    }

    /** What is stored, by `scorecard/rule:entity`. */
    async function dates(): Promise<Record<string, StoredDeadline>> {
      const { rows } = await owner.query<StoredDeadline & { name: string }>(
        `select s.identifier || '/' || d.rule || ':' || e.identifier as name,
                d.basis, d.since, d.due_at, d.notice_at, d.told_due_at, d.causes, d.more_causes
           from catalog_rule_deadline d
           join catalog_scorecard s on s.tenant_id = d.tenant_id and s.id = d.scorecard_id
           join catalog_entity e on e.tenant_id = d.tenant_id and e.id = d.entity_id
          where d.tenant_id = $1
          order by 1`,
        [tenantId],
      );
      return Object.fromEntries(rows.map(({ name, ...row }) => [name, row]));
    }

    async function dateOf(name: string): Promise<StoredDeadline> {
      const row = (await dates())[name];
      if (row === undefined) throw new Error(`${name} has no date`);
      return row;
    }

    return {
      ...tenant,
      deadlinesWith,
      settle,
      dates,
      dateOf,
      names: async (): Promise<string[]> => Object.keys(await dates()),
      step: (pool: Pool = app) => deadlinesWith(undefined, pool).refresh(tenantId),

      /** As the turn of the notices leaves it: this end was told, and there are no more. */
      tell: async (rule: string): Promise<void> => {
        await owner.query(
          `update catalog_rule_deadline set told_due_at = due_at, notice_at = null
            where tenant_id = $1 and rule = $2`,
          [tenantId, rule],
        );
      },
      /** An exception for a rule of `production` that has a date. Gives its id. */
      except: async (
        entity: string,
        rule: string,
        until: Date,
        state: 'waiting' | 'approved',
      ): Promise<string> => {
        const id = randomUUID();
        const { rowCount } = await owner.query(
          `insert into catalog_rule_exception
             (tenant_id, id, scorecard_id, entity_id, rule, basis, reason, until, state,
              asked_at, asked_by_type, asked_by_id, decided_at, decided_by_type, decided_by_id)
           select d.tenant_id, $4, d.scorecard_id, d.entity_id, d.rule, d.basis, 'It is hard', $5,
                  $6, $7, 'user', 'ana', $8, $9, $10
             from catalog_rule_deadline d
             join catalog_scorecard s on s.tenant_id = d.tenant_id and s.id = d.scorecard_id
             join catalog_entity e on e.tenant_id = d.tenant_id and e.id = d.entity_id
            where d.tenant_id = $1 and e.identifier = $2 and d.rule = $3
              and s.identifier = 'production'`,
          [
            tenantId,
            entity,
            rule,
            id,
            until,
            state,
            clock.now,
            ...(state === 'approved' ? [clock.now, 'user', 'eva'] : [null, null, null]),
          ],
        );
        if (rowCount !== 1) throw new Error(`${rule}:${entity} has no date to except`);
        return id;
      },
      stateOf: async (exception: string): Promise<string | undefined> => {
        const { rows } = await owner.query<{ state: string }>(
          'select state from catalog_rule_exception where tenant_id = $1 and id = $2',
          [tenantId, exception],
        );
        return rows[0]?.state;
      },
      place: async () => {
        const { rows } = await owner.query<{ last_seq: string; next_at: Date }>(
          'select last_seq, next_at from catalog_rule_deadline_cursor where tenant_id = $1',
          [tenantId],
        );
        return rows[0];
      },
      /** The rows of the three tables of the loop. */
      sizes: async () => {
        const { rows } = await owner.query<{ dates: number; walks: number; cursors: number }>(
          `select
             (select count(*)::int from catalog_rule_deadline where tenant_id = $1) as dates,
             (select count(*)::int from catalog_rule_deadline_walk where tenant_id = $1) as walks,
             (select count(*)::int from catalog_rule_deadline_cursor where tenant_id = $1) as cursors`,
          [tenantId],
        );
        return rows[0];
      },
    };
  }

  return {
    ...world,
    groups,
    tenant: async (
      services: Readonly<Record<string, Json>> = {},
      cards: readonly Json[] = [WITH_DEADLINE],
    ) => extended(await world.tenant(services, cards)),
    /** A tenant whose dates are stored. */
    settled: async (
      services: Readonly<Record<string, Json>> = {},
      cards: readonly Json[] = [WITH_DEADLINE],
    ) => {
      const tenant = extended(await world.tenant(services, cards));
      await tenant.settle();
      return tenant;
    },
  };
}

export type DeadlinesWorld = Awaited<ReturnType<typeof openDeadlinesWorld>>;
export type DeadlinesTenant = Awaited<ReturnType<DeadlinesWorld['tenant']>>;

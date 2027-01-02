/**
 * What the `../rule-results*.int.test.ts` files share (013 design D2, D3): a tenant that changes
 * through the real services, a clock that the test moves, and pools that act inside a step.
 */
import { runMigrations, withTenantTransaction } from '@tayzu/db';
import type { Pool, PoolClient } from 'pg';

import type { CatalogContext } from '../../domain/context.js';
import { createBlueprintService } from '../blueprints.js';
import { createEntityService } from '../entities.js';
import { closeRuleResults, createRuleResults, openRuleResults } from '../rule-results.js';
import { bootstrapSystemBlueprints } from '../system-blueprints.js';
import { authz } from './authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  randomTenantId,
} from './blueprint-test-helpers.js';
import { callerOf, observedPool } from './entities-query-helpers.js';
import { condition, ruleOf, scorecardOf, scorecardService } from './scorecard-helpers.js';

type Json = Record<string, unknown>;

export interface RefreshStep {
  readonly outcome: 'moved' | 'lost' | 'idle';
  readonly reason?: 'change' | 'time' | 'first';
  readonly entities: number;
  readonly changed: number;
}
export interface RuleResults {
  refresh(tenantId: string): Promise<RefreshStep>;
}
export interface Limits {
  readonly entities?: number;
  readonly events?: number;
}
interface Implementation {
  readonly create: (options: {
    readonly pool: Pool;
    readonly now?: () => Date;
    readonly limits?: Limits;
  }) => RuleResults;
  readonly open: (
    client: PoolClient,
    tenantId: string,
    at: { readonly lastSeq: string; readonly now: Date },
  ) => Promise<void>;
  readonly close: (client: PoolClient, tenantId: string) => Promise<boolean>;
}
const implementation: Implementation = {
  create: createRuleResults,
  open: openRuleResults,
  close: closeRuleResults,
};

export interface Snapshot {
  readonly title: string;
  readonly entity: string;
  readonly scorecard: string;
  readonly rule: string;
  readonly before: { readonly result: string; readonly result_last_change: string | null };
  readonly after: { readonly result: string; readonly result_last_change: string | null };
  readonly causes: readonly string[];
  readonly moreCauses?: boolean;
}
export type ResultEvent = {
  readonly seq: string;
  readonly occurred_at: Date;
  readonly snapshot: Snapshot;
} & Json;

export const START = new Date('2026-03-10T12:00:00.000Z');
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

const title = { en: 'Title' };
const text = { type: 'string', title };
/** The properties of `service`. */
export const PROPERTIES: Json = {
  owner: text,
  language: text,
  tier: text,
  note: text,
  replicas: { type: 'number', title },
  deployedAt: { ...text, format: 'date-time' },
};

export const HAS_OWNER = ruleOf('has-owner', 'Silver', condition('owner', 'isNotEmpty'));
export const HAS_LANGUAGE = ruleOf('has-language', 'Gold', condition('language', 'isNotEmpty'));
/** From one month before now. */
export const RECENT = ruleOf(
  'recent-deploy',
  'Silver',
  condition('deployedAt', 'between', { preset: 'lastMonth' }),
);
/** Passes both rules of `PRODUCTION`. */
export const GOOD = { owner: 'ana', language: 'go', tier: 'critical' };
export const NO_OWNER = { language: 'go', tier: 'critical' };
export const PRODUCTION = scorecardOf('production', [HAS_OWNER, HAS_LANGUAGE]);

const BEGINS = /^\s*(begin|start transaction)\b/i;

export async function openResultsWorld() {
  const app = connect(databaseUrl()).$client;
  const owner = connectAsOwner(databaseUrl()).$client;
  await runMigrations(owner);
  const blueprints = createBlueprintService({ pool: app, authz });
  const entities = createEntityService({ pool: app, authz });
  const scorecards = scorecardService({ pool: app });

  /** The real pool, that calls `act` once before statement `number` of the first transaction. */
  function actingAt(number: number, act: () => Promise<unknown>) {
    const state = { hasActed: false };
    let statements = 0;
    let begins = 0;
    const { pool } = observedPool(app, {
      statement: async ({ text: sent }) => {
        if (begins >= 2) return;
        if (BEGINS.test(sent)) begins += 1;
        statements += 1;
        if (statements !== number) return;
        state.hasActed = true;
        await act();
      },
    });
    return { pool, state };
  }

  /** The real pool, that calls `act` between the reading and the saving of a step. */
  function actingBetween(act: () => Promise<unknown>) {
    const state = { hasActed: false };
    let begins = 0;
    const { pool } = observedPool(app, {
      statement: async ({ text: sent }) => {
        if (!BEGINS.test(sent)) return;
        begins += 1;
        if (begins !== 2) return;
        state.hasActed = true;
        await act();
      },
    });
    return { pool, state };
  }

  /** A new tenant with the blueprint `service`, these services and these scorecards. */
  async function tenant(
    services: Readonly<Record<string, Json>> = {},
    cards: readonly Json[] = [PRODUCTION],
  ) {
    const tenantId = randomTenantId();
    const admin = callerOf(tenantId);
    const clock = { now: START };
    const service = (properties: Json) => ({
      identifier: 'service',
      title,
      schema: { properties },
      statusSchema: { properties: { health: text } },
    });
    await bootstrapSystemBlueprints({ pool: app, authz }, tenantId);
    await blueprints.create(admin, service(PROPERTIES));

    async function lastSeq(): Promise<string> {
      const { rows } = await owner.query<{ last_seq: string }>(
        'select last_seq from catalog_tenant_sequence where tenant_id = $1',
        [tenantId],
      );
      return rows[0]?.last_seq ?? '0';
    }

    /** The number of the last change of a service. */
    async function seqOf(entity: string): Promise<string> {
      const { rows } = await owner.query<{ seq: string }>(
        `select seq from catalog_change_event
          where tenant_id = $1 and resource_kind = 'entity' and blueprint_identifier = 'service'
            and resource_identifier = $2
          order by seq desc limit 1`,
        [tenantId, entity],
      );
      const [row] = rows;
      if (row === undefined) throw new Error(`${entity} has no change`);
      return row.seq;
    }

    /** Writes a service with these properties and no other. Gives the number of the change. */
    async function put(
      entity: string,
      properties: Json,
      by: CatalogContext = admin,
    ): Promise<string> {
      await entities.upsert(by, {
        blueprint: 'service',
        identifier: entity,
        title: entity,
        spec: { properties },
        mode: 'replace',
      });
      return seqOf(entity);
    }

    for (const [entity, properties] of Object.entries(services)) await put(entity, properties);
    for (const card of cards) await scorecards.create(admin, card);

    const resultsWith = (limits?: Limits, pool: Pool = app): RuleResults =>
      implementation.create({
        pool,
        now: () => clock.now,
        ...(limits === undefined ? {} : { limits }),
      });

    /** Steps until there is nothing to do. Gives the others. */
    async function drain(results: RuleResults = resultsWith()): Promise<RefreshStep[]> {
      const steps: RefreshStep[] = [];
      while (steps.length < 300) {
        const step = await results.refresh(tenantId);
        if (step.outcome === 'idle') return steps;
        steps.push(step);
      }
      throw new Error('it is never idle');
    }

    const open = async (): Promise<void> => {
      const at = { lastSeq: await lastSeq(), now: clock.now };
      await withTenantTransaction(app, { tenantId }, (client) =>
        implementation.open(client, tenantId, at),
      );
    };

    async function events(): Promise<ResultEvent[]> {
      const { rows } = await owner.query<ResultEvent>(
        `select * from catalog_change_event
          where tenant_id = $1 and resource_kind = 'rule_result' order by seq`,
        [tenantId],
      );
      return rows;
    }

    return {
      tenantId,
      admin,
      clock,
      put,
      seqOf,
      lastSeq,
      resultsWith,
      drain,
      open,
      events,

      as: (type: CatalogContext['actor']['type'], id: string) => callerOf(tenantId, { type, id }),
      advance: (milliseconds: number): void => {
        clock.now = new Date(clock.now.getTime() + milliseconds);
      },
      /** As after the first trigger was published and everything was stored. */
      start: async (): Promise<void> => {
        await open();
        await drain();
      },
      close: () =>
        withTenantTransaction(app, { tenantId }, (client) =>
          implementation.close(client, tenantId),
        ),

      remove: (entity: string) =>
        entities.delete(admin, { blueprint: 'service', identifier: entity }),
      removeCard: (scorecard: string) =>
        scorecards.delete(admin, { blueprint: 'service', scorecard }),
      /**
       * Changes a scorecard, which is no change of the catalog, and lets an hour go by: when the
       * next turn for it is stays open.
       */
      edit: async (scorecard: string, overrides: Json): Promise<void> => {
        const card = await scorecards.get(admin, { blueprint: 'service', scorecard });
        const { identifier, title: own, filter, levels, rules, version } = card;
        const definition = {
          identifier,
          title: own,
          levels,
          rules,
          ...(filter === undefined ? {} : { filter }),
          ...overrides,
        };
        await scorecards.update(admin, {
          blueprint: 'service',
          scorecard,
          expectedVersion: version,
          ...definition,
        });
        clock.now = new Date(clock.now.getTime() + HOUR);
      },
      setProperties: (properties: Json) => blueprints.update(admin, service(properties)),

      /** `rule:entity before > after` of each event, in order. */
      changes: async (): Promise<string[]> =>
        (await events()).map(({ snapshot: { rule, entity, before, after } }) =>
          [`${rule}:${entity}`, before.result, '>', after.result].join(' '),
        ),
      /** The causes of each event, by `rule:entity`. Two events of the same one are an error. */
      causes: async (): Promise<Record<string, readonly string[]>> => {
        const byName: Record<string, readonly string[]> = {};
        for (const { snapshot } of await events()) {
          const name = `${snapshot.rule}:${snapshot.entity}`;
          if (name in byName) throw new Error(`${name} has two events`);
          byName[name] = snapshot.causes;
        }
        return byName;
      },
      /** What is stored, by `scorecard/entity`. */
      stored: async (): Promise<Record<string, { failed: Json; level: number }>> => {
        const { rows } = await owner.query<{ name: string; failed: Json; level: number }>(
          `select s.identifier || '/' || e.identifier as name, r.failed, r.level
             from catalog_rule_result r
             join catalog_scorecard s on s.tenant_id = r.tenant_id and s.id = r.scorecard_id
             join catalog_entity e on e.tenant_id = r.tenant_id and e.id = r.entity_id
            where r.tenant_id = $1`,
          [tenantId],
        );
        return Object.fromEntries(rows.map(({ name, failed, level }) => [name, { failed, level }]));
      },
      /** The entities whose result is of the current basis of the scorecard. */
      reached: async (): Promise<string[]> => {
        const { rows } = await owner.query<{ identifier: string }>(
          `select e.identifier from catalog_rule_result r
             join catalog_rule_result_walk w on w.tenant_id = r.tenant_id
              and w.scorecard_id = r.scorecard_id and w.basis = r.basis
             join catalog_entity e on e.tenant_id = r.tenant_id and e.id = r.entity_id
            where r.tenant_id = $1 order by 1`,
          [tenantId],
        );
        return rows.map(({ identifier }) => identifier);
      },
      /** When the next pass for dates of each scorecard is. */
      nextPasses: async (): Promise<Record<string, Date | null>> => {
        const { rows } = await owner.query<{ identifier: string; next_at: Date | null }>(
          `select s.identifier, w.next_at from catalog_rule_result_walk w
             join catalog_scorecard s on s.tenant_id = w.tenant_id and s.id = w.scorecard_id
            where w.tenant_id = $1`,
          [tenantId],
        );
        return Object.fromEntries(
          rows.map(({ identifier, next_at: nextAt }) => [identifier, nextAt]),
        );
      },
      cursor: async () => {
        const { rows } = await owner.query<{ last_seq: string; next_at: Date }>(
          'select last_seq, next_at from catalog_rule_result_cursor where tenant_id = $1',
          [tenantId],
        );
        return rows[0];
      },
      /** The rows of the three tables. */
      counts: async () => {
        const { rows } = await owner.query<{ results: number; walks: number; cursors: number }>(
          `select
             (select count(*)::int from catalog_rule_result where tenant_id = $1) as results,
             (select count(*)::int from catalog_rule_result_walk where tenant_id = $1) as walks,
             (select count(*)::int from catalog_rule_result_cursor where tenant_id = $1) as cursors`,
          [tenantId],
        );
        return rows[0];
      },
      /** Every number of the catalog, in order. */
      seqs: async (): Promise<number[]> => {
        const { rows } = await owner.query<{ seq: string }>(
          `select seq from catalog_change_event where tenant_id = $1
            union all select seq from audit_event where tenant_id = $1 order by seq`,
          [tenantId],
        );
        return rows.map(({ seq }) => Number(seq));
      },
    };
  }

  return {
    app,
    owner,
    entities,
    scorecards,
    actingAt,
    actingBetween,
    tenant,
    end: async (): Promise<void> => {
      await endQuietly(app);
      await endQuietly(owner);
    },
  };
}

export type ResultsWorld = Awaited<ReturnType<typeof openResultsWorld>>;
export type ResultsTenant = Awaited<ReturnType<ResultsWorld['tenant']>>;

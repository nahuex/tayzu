/**
 * What `../rule-exceptions.int.test.ts`, `../rule-exception-effects.int.test.ts` and
 * `../rule-deadline-reads.int.test.ts` share (057 design D4 to D6). The services read the real clock, so
 * the rules are broken in the past, by a loop with the clock of then.
 */
import type { Pool } from 'pg';

import type { CatalogContext } from '../../domain/context.js';
import { createBlueprintService } from '../blueprints.js';
import { createRuleDeadlineService } from '../rule-deadline-reads.js';
import { createRuleExceptionService } from '../rule-exceptions.js';
import { authz } from './authz-test-helpers.js';
import type { FakePlan } from './entities-query-helpers.js';
import { daysAfter, openDeadlinesWorld, WITH_DEADLINE } from './rule-deadlines-helpers.js';
import { NO_OWNER, PROPERTIES } from './rule-results-helpers.js';

type Json = Record<string, unknown>;
type Principal = NonNullable<CatalogContext['principal']>;
type Actor = CatalogContext['actor'];

export const ADMIN: Principal = { roles: ['admin'] };
export const MEMBER: Principal = { roles: ['member'] };
export const MODERATOR: Principal = { roles: ['member'], moderatedBlueprints: ['service'] };
export const MODERATOR_OF_ANOTHER: Principal = {
  roles: ['member'],
  moderatedBlueprints: ['system'],
};
/** Sees only the entities of their teams, and there are none. */
export const OUTSIDER: Principal = { roles: ['viewer'] };

/** From the real now. */
export const inDays = (days: number): Date => daysAfter(new Date(), days);
export const inTheFuture = (days: number): string => inDays(days).toISOString();

/** What a caller sees when they list only the entities of this team. */
export const planOfTeam = (team: string): FakePlan => ({
  kind: 'KIND_CONDITIONAL',
  condition: {
    operator: 'in',
    operands: [{ name: 'request.resource.attr.ownerTeam' }, { value: [team] }],
  },
});

export interface StoredException {
  readonly id: string;
  readonly rule: string;
  readonly basis: string;
  readonly reason: string;
  readonly until: Date;
  readonly state: string;
  readonly asked_by_type: string;
  readonly asked_by_id: string;
  readonly asked_for_type: string | null;
  readonly asked_for_id: string | null;
  readonly decided_by_type: string | null;
  readonly decided_by_id: string | null;
  readonly decided_at: Date | null;
}

export interface BrokenOptions {
  /** Since when nothing passes, in days before now. With 30 days for the rule, 40 is late. */
  readonly daysAgo?: number;
  readonly cards?: readonly Json[];
  /** The team of each entity. The others have none. */
  readonly teams?: Readonly<Record<string, string>>;
}

export async function openExceptionsWorld() {
  const world = await openDeadlinesWorld();
  const { app, owner } = world;
  const blueprints = createBlueprintService({ pool: app, authz });
  const exceptions = createRuleExceptionService({ pool: app, authz });
  const deadlines = createRuleDeadlineService({ pool: app, authz });

  /** A tenant with these services, that `loop` saw this many days ago. Its clock is at now. */
  async function broken(
    services: Readonly<Record<string, Json>> = { api: NO_OWNER },
    { daysAgo = 10, cards = [WITH_DEADLINE], teams = {} }: BrokenOptions = {},
  ) {
    const tenant = await world.tenant({}, []);
    const { tenantId, admin } = tenant;
    const title = { en: 'Title' };
    const system = { tenantId, actor: { type: 'system', id: 'seed' }, principal: ADMIN };
    for (const team of new Set(Object.values(teams))) {
      await world.entities.create(system, { blueprint: '_team', identifier: team, title: team });
    }
    await blueprints.update(admin, {
      identifier: 'service',
      title,
      schema: { properties: { ...PROPERTIES, locked: { type: 'boolean', title } } },
      statusSchema: { properties: { health: { type: 'string', title } } },
      relations: { ownerTeam: { title, target: '_team' } },
    });

    /** As `put`, with its team. */
    const write = async (entity: string, properties: Json): Promise<void> => {
      const team = teams[entity];
      await world.entities.upsert(admin, {
        blueprint: 'service',
        identifier: entity,
        title: `The ${entity}`,
        spec: {
          properties,
          ...(team === undefined ? {} : { relations: { ownerTeam: team } }),
        },
        mode: 'replace',
      });
    };
    for (const [entity, properties] of Object.entries(services)) await write(entity, properties);
    for (const card of cards) await world.scorecards.create(admin, card);

    tenant.clock.now = inDays(-daysAgo);
    const since = tenant.clock.now;
    await tenant.settle();
    tenant.clock.now = new Date();

    /** Somebody of the tenant. */
    const person = (
      id: string,
      principal: Principal = MEMBER,
      actor: Partial<Omit<Actor, 'id'>> = {},
    ): CatalogContext => ({ tenantId, actor: { type: 'user', id, ...actor }, principal });

    const request = (overrides: Json = {}) => ({
      blueprint: 'service',
      entity: 'api',
      scorecard: 'production',
      rule: 'has-owner',
      reason: 'We move to another team',
      until: inTheFuture(60),
      ...overrides,
    });

    const own = {
      ...tenant,
      since,
      write,
      person,
      request,
      /** Another change of an entity, with the same results, and the loop sees it. */
      touch: async (entity: string, properties: Json): Promise<void> => {
        await write(entity, { ...properties, note: `at ${String(Date.now())}` });
        await tenant.settle();
      },
      /** Gives the id of the new one. */
      ask: async (by: CatalogContext, overrides: Json = {}): Promise<string> =>
        (await exceptions.ask(by, request(overrides))).id,
      /** Asked by `ana` and approved by `eva`, a moderator. */
      approved: async (overrides: Json = {}): Promise<string> => {
        const { id } = await exceptions.ask(person('ana'), request(overrides));
        await exceptions.approve(person('eva', MODERATOR), { exception: id });
        return id;
      },
      exceptionsStored: async (): Promise<StoredException[]> => {
        const { rows } = await owner.query<StoredException>(
          `select id, rule, basis, reason, until, state, asked_by_type, asked_by_id, asked_for_type,
                  asked_for_id, decided_by_type, decided_by_id, decided_at
             from catalog_rule_exception where tenant_id = $1 order by asked_at, id`,
          [tenantId],
        );
        return rows;
      },
      /** Its time passed one hour ago, and nobody wrote it yet. */
      expire: async (exception: string): Promise<void> => {
        const { rowCount } = await owner.query(
          `update catalog_rule_exception
              set until = now() - interval '1 hour', asked_at = now() - interval '2 days'
            where tenant_id = $1 and id = $2`,
          [tenantId, exception],
        );
        if (rowCount !== 1) throw new Error('there is no such exception');
      },
    };
    return own;
  }

  return { ...world, exceptions, deadlines, broken };
}

export type ExceptionsWorld = Awaited<ReturnType<typeof openExceptionsWorld>>;
export type ExceptionsTenant = Awaited<ReturnType<ExceptionsWorld['broken']>>;

/** Page by page, until there are no more. */
export async function allPages<Item>(
  page: (
    cursor: string | undefined,
  ) => Promise<{ readonly items: readonly Item[]; readonly cursor?: string }>,
): Promise<Item[][]> {
  const pages: Item[][] = [];
  let cursor: string | undefined;
  do {
    const answer = await page(cursor);
    pages.push([...answer.items]);
    cursor = answer.cursor;
  } while (cursor !== undefined && pages.length < 50);
  if (cursor !== undefined) throw new Error('it never ends');
  return pages;
}

/** The plans of the statements that read `table`, as `tayzu_app` in this tenant. */
export async function scansOf(
  pool: Pool,
  tenantId: string,
  statements: readonly { readonly text: string; readonly values: readonly unknown[] }[],
  table: string,
): Promise<string[]> {
  interface Plan {
    readonly 'Node Type': string;
    readonly 'Relation Name'?: string;
    readonly 'Index Name'?: string;
    readonly Plans?: readonly Plan[];
  }
  const nodes = (plan: Plan): Plan[] => [plan, ...(plan.Plans ?? []).flatMap(nodes)];
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
    const scans: string[] = [];
    for (const { text, values } of statements) {
      if (!new RegExp(`^\\s*(select|with)\\b[^]*\\b${table}\\b`, 'i').test(text)) continue;
      const { rows } = await client.query<{ 'QUERY PLAN': readonly { readonly Plan: Plan }[] }>(
        `explain (format json) ${text}`,
        [...values],
      );
      for (const { Plan: plan } of rows[0]?.['QUERY PLAN'] ?? []) {
        for (const node of nodes(plan)) {
          if (node['Relation Name'] === table) scans.push(node['Node Type']);
        }
      }
    }
    return scans;
  } finally {
    await client.query('rollback');
    client.release();
  }
}

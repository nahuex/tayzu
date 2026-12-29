/**
 * What the tests of the triggers share (006 tasks 9.1 to 9.4): the private database of the engine,
 * a catalog that changes through the real services, workflows with published triggers, and pools and
 * jq that the test can stop or break at one point. 013 added the scorecards and what the turns over
 * the results of their rules store, 011 the calculations, and 060 the timers of a service.
 */
import { randomUUID } from 'node:crypto';

import {
  createBlueprintService,
  createEntityService,
  createScorecardService,
} from '@tayzu/catalog';
import { createJqRunner, type JqRunner } from '@tayzu/expressions';

import {
  ADMIN_PRINCIPAL,
  authz,
} from '../../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import { bootstrapSystemBlueprints } from '../../../../catalog/src/service/system-blueprints.js';
import { graph, link, type Json } from '../../definition/__fixtures__/definition.js';
import {
  type EngineDatabase,
  entity,
  gate,
  openEngineDatabase,
  type Pool,
  type RunRow,
  type SeededWorkflow,
} from '../../engine/__fixtures__/engine-world.js';

export const HOUR = 3_600_000;
export const MAX_QUEUED = 1000;
export const ENDLESS = 'last(repeat(1))';
/** What a trigger names for the results of the rules. */
export const RULE_RESULT = '_rule_result';

export type EntityEvent =
  | 'ENTITY_CREATED'
  | 'ENTITY_UPDATED'
  | 'ENTITY_DELETED'
  | 'ANY_ENTITY_CHANGE'
  | 'TIMER_PROPERTY_EXPIRED';

/** A run with what its trigger gave to it. */
export interface TriggeredRun extends RunRow {
  readonly workflow_id: string;
  readonly version: number;
  readonly trigger: string;
  readonly trigger_type: string;
  readonly trigger_output: Json;
  readonly launched_by_type: string | null;
  readonly launched_by_id: string | null;
  readonly chain: number;
  /** A `bigint`, as text. */
  readonly event_seq: string | null;
  readonly scheduled_for: Date | null;
}

export interface StoredWorkflow {
  readonly last_problem: Json | null;
  readonly skipped_events: number;
}

/** A row of `catalog_change_event`, for volume or age. It follows the last one of the tenant. */
export interface ChangeSeed {
  readonly count?: number;
  readonly occurredAt?: Date;
  readonly action?: 'created' | 'updated' | 'status_updated' | 'deleted' | 'timer_expired';
  readonly kind?: 'entity' | 'blueprint' | 'rule_result';
  readonly blueprint?: string;
  readonly identifier?: string;
  /** The same person for all, or another one for each. */
  readonly actor?: 'one' | 'each';
}

interface ChangeOptions {
  readonly blueprint?: string;
  readonly identifier?: string;
  /** The context of who makes the change. */
  readonly by?: unknown;
}

export function onEvent(
  identifier: string,
  {
    type = 'ENTITY_UPDATED',
    blueprint = 'service',
    property,
    condition,
    published,
  }: {
    readonly type?: EntityEvent;
    readonly blueprint?: string;
    /** Whose timer it is about. */
    readonly property?: string;
    /** The expressions, or all of it. */
    readonly condition?: readonly string[] | Json;
    readonly published?: boolean;
  } = {},
): Json {
  const isList = (value: typeof condition): value is readonly string[] => Array.isArray(value);
  return {
    identifier,
    config: {
      type: 'EVENT_TRIGGER',
      event: {
        type,
        blueprintIdentifier: blueprint,
        ...(property !== undefined && { propertyIdentifier: property }),
      },
      ...(condition !== undefined && {
        condition: isList(condition) ? { type: 'JQ', expressions: condition } : condition,
      }),
      ...(published !== undefined && { published }),
    },
  };
}

export function onSchedule(identifier: string, cron: string, published?: boolean): Json {
  const config = { type: 'SCHEDULE_TRIGGER', cron };
  return { identifier, config: published === undefined ? config : { ...config, published } };
}

/** Each trigger leads to `write`, which writes the service `api`. */
export function startedBy(...triggers: readonly Json[]): Json {
  return graph(
    [...triggers, entity('write')],
    triggers.map(({ identifier }) => link(identifier as string, 'write')),
  );
}

interface Statement {
  readonly text: string;
  readonly values: readonly unknown[];
  /** Its transaction already created a run. */
  readonly hasStarted: boolean;
}

const STARTS = /\binsert\s+into\s+"?workflow_run\b/i;
const isCommit = ({ text, hasStarted }: Statement): boolean =>
  hasStarted && /^\s*commit/i.test(text);

/** `pool`, whose connections pass each statement through `around`. */
function watchedPool(
  pool: Pool,
  around: (statement: Statement, run: () => Promise<unknown>) => Promise<unknown>,
): Pool {
  const bound = (target: object, property: string | symbol): unknown => {
    const value: unknown = Reflect.get(target, property, target);
    return typeof value === 'function' ? (value.bind(target) as unknown) : value;
  };
  return new Proxy(pool, {
    get(target, property) {
      if (property !== 'connect') return bound(target, property);
      return async () => {
        const client = await target.connect();
        const send = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
        let hasStarted = false;
        const query = async (...args: unknown[]): Promise<unknown> => {
          const [first, second] = args;
          const config = first as string | { readonly text: string; readonly values?: unknown[] };
          const text = typeof config === 'string' ? config : config.text;
          const values = typeof config === 'string' ? second : (config.values ?? second);
          if (/^\s*begin/i.test(text)) hasStarted = false;
          const statement = { text, values: (values ?? []) as unknown[], hasStarted };
          const result = await around(statement, () => send(...args));
          hasStarted ||= STARTS.test(text);
          return result;
        };
        return new Proxy(client, {
          get: (one, name) => (name === 'query' ? query : bound(one, name)),
        });
      };
    },
  });
}

/** Where a worker dies: its connection ends there, and the database undoes what is not saved. */
export type Death = 'after a run' | 'at the commit' | 'after the commit';
export const DEATHS: readonly Death[] = ['after a run', 'at the commit', 'after the commit'];
export const DIED = 'the worker died';

/** For the triggers of a test that is not about the calculations. */
export const NO_CALCULATIONS = {
  refresh: () => Promise.resolve({ outcome: 'idle', entities: 0, failed: 0 } as const),
};

/** A pool that dies once. */
export function dyingPool(pool: Pool, at: Death): Pool {
  let isDead = false;
  const die = (): never => {
    isDead = true;
    throw new Error(DIED);
  };
  return watchedPool(pool, async (statement, run) => {
    if (isDead) return run();
    if (at === 'after a run' && statement.hasStarted) die();
    if (at === 'at the commit' && isCommit(statement)) die();
    const result = await run();
    if (at === 'after the commit' && isCommit(statement)) die();
    return result;
  });
}

/** A pool that waits before it saves, until the test opens it. */
export function heldPool(pool: Pool) {
  const held = gate();
  return {
    reached: held.reached,
    open: held.open,
    pool: watchedPool(pool, async (statement, run) => {
      if (isCommit(statement)) await held.pass();
      return run();
    }),
  };
}

/** A pool that fails for one tenant. */
export function failingPool(pool: Pool, tenantId: string, error: Error): Pool {
  return watchedPool(pool, (statement, run) =>
    statement.values.includes(tenantId) ? Promise.reject(error) : run(),
  );
}

/** A pool whose transactions take `ms` to begin. */
export function slowPool(pool: Pool, ms: number): Pool {
  return watchedPool(pool, async ({ text }, run) => {
    if (/^\s*begin/i.test(text)) await new Promise((resolve) => setTimeout(resolve, ms));
    return run();
  });
}

/** A pool that keeps the text of what is asked in its transactions. */
export function recordingPool(pool: Pool) {
  const statements: string[] = [];
  return {
    statements,
    pool: watchedPool(pool, ({ text }, run) => {
      statements.push(text);
      return run();
    }),
  };
}

/** The real jq, that waits before its first evaluation until the test opens it. */
export function heldJq() {
  const held = gate();
  const jqFactory = (): JqRunner => {
    const jq = createJqRunner();
    return {
      compile: (programs, options) => jq.compile(programs, options),
      evaluate: async (input) => {
        await held.pass();
        return jq.evaluate(input);
      },
      close: () => jq.close(),
    };
  };
  return { reached: held.reached, open: held.open, jqFactory };
}

/** The real jq, that keeps the programs it evaluates. */
export function recordingJq() {
  const programs: string[] = [];
  const jqFactory = (): JqRunner => {
    const jq = createJqRunner();
    return {
      compile: (all, options) => jq.compile(all, options),
      evaluate: (input) => {
        programs.push(input.program);
        return jq.evaluate(input);
      },
      close: () => jq.close(),
    };
  };
  return { programs, jqFactory };
}

/** What an organization has of the results of its rules (013 design D7). */
export interface StoredResults {
  /** Its place. Undefined when it has none. */
  readonly place: string | undefined;
  readonly walks: number;
  readonly results: number;
}

/** A row of `catalog_change_event` about the result of a rule. */
export interface ResultEvent {
  readonly seq: string;
  readonly resource_identifier: string;
}

export async function openTriggerWorld() {
  const db: EngineDatabase = await openEngineDatabase();
  const { app, owner } = db;
  const blueprints = createBlueprintService({ pool: app, authz });
  const entities = createEntityService({ pool: app, authz });
  const scorecards = createScorecardService({ pool: app, authz });

  const admin = (tenantId: string, id = 'admin-1') => ({
    tenantId,
    actor: { type: 'user', id } as const,
    principal: ADMIN_PRINCIPAL,
  });

  async function lastSeq(tenantId: string): Promise<string> {
    const { rows } = await owner.query<{ last_seq: string }>(
      'select last_seq from catalog_tenant_sequence where tenant_id = $1',
      [tenantId],
    );
    return rows[0]?.last_seq ?? '0';
  }

  /** The service `api`, or another, with this `tier`. */
  async function change(
    tenantId: string,
    properties: Json = {},
    { blueprint = 'service', identifier = 'api', by = admin(tenantId) }: ChangeOptions = {},
  ): Promise<void> {
    const spec = { properties };
    await entities.upsert(by, { blueprint, identifier, title: 'Api', spec, mode: 'merge' });
  }

  return {
    db,
    authz,
    blueprints,
    entities,
    scorecards,
    admin,
    lastSeq,
    change,

    /** With the blueprints `service` and `release`, and the service `api` of the tier `gold`. */
    async tenant(): Promise<string> {
      const tenantId = `t-${randomUUID()}`;
      await bootstrapSystemBlueprints({ pool: app, authz }, tenantId);
      const text = (title: string) => ({ type: 'string', title: { en: title } }) as const;
      for (const identifier of ['service', 'release']) {
        await blueprints.create(admin(tenantId), {
          identifier,
          title: { en: identifier },
          schema: {
            properties: {
              tier: text('Tier'),
              language: text('Language'),
              owner: text('Owner'),
              deployedAt: { ...text('Deployed at'), format: 'date-time' },
              expiresAt: { ...text('Expires at'), format: 'timer' },
              reviewAt: { ...text('Review at'), format: 'timer' },
            },
            required: [],
          },
          statusSchema: { properties: { health: text('Health') }, required: [] },
          relations: { dependsOn: { title: { en: 'Depends on' }, target: 'service', many: true } },
        });
      }
      await change(tenantId, { tier: 'gold', language: 'go' });
      return tenantId;
    },

    /**
     * A workflow with these triggers, that see what comes after now, or after `afterSeq`. A schedule
     * is due at `nextAt`.
     */
    async publish(
      tenantId: string,
      triggers: readonly Json[],
      {
        identifier = 'graph',
        afterSeq,
        nextAt,
      }: {
        readonly identifier?: string;
        readonly afterSeq?: string;
        readonly nextAt?: Date;
      } = {},
    ): Promise<SeededWorkflow> {
      const definition = { ...startedBy(...triggers), identifier };
      const target = await db.workflow({ tenantId, identifier, definition });
      await owner.query(
        `insert into workflow_trigger (tenant_id, workflow_id, identifier, type, published,
           blueprint_identifier, after_seq, next_at)
         select $1, $2, node->>'identifier',
                case config->>'type' when 'EVENT_TRIGGER' then 'event' else 'schedule' end,
                coalesce((config->>'published')::boolean, true),
                config->'event'->>'blueprintIdentifier',
                case config->>'type' when 'EVENT_TRIGGER' then $4::bigint end,
                case config->>'type' when 'SCHEDULE_TRIGGER' then $5::timestamptz end
           from jsonb_array_elements($3::jsonb) as node, lateral (select node->'config' as config) c`,
        [
          tenantId,
          target.workflowId,
          JSON.stringify(triggers),
          afterSeq ?? (await lastSeq(tenantId)),
          nextAt ?? null,
        ],
      );
      return target;
    },

    async seedChanges(
      tenantId: string,
      {
        count = 1,
        occurredAt = new Date(),
        action = 'updated',
        kind = 'entity',
        blueprint = 'service',
        identifier = 'api',
        actor = 'one',
      }: ChangeSeed = {},
    ): Promise<void> {
      const snapshot = {
        title: 'Api',
        spec: { properties: { tier: 'seeded' }, relations: {} },
        status: null,
      };
      await owner.query(
        `with last as (
           insert into catalog_tenant_sequence (tenant_id, last_seq) values ($1, $2::integer)
           on conflict (tenant_id)
             do update set last_seq = catalog_tenant_sequence.last_seq + $2::integer
           returning last_seq
         )
         insert into catalog_change_event (tenant_id, seq, occurred_at, actor_type, actor_id,
           action, resource_kind, blueprint_identifier, resource_identifier, version,
           changed_fields, snapshot)
         select $1, last_seq - $2::integer + place, $3, 'user',
                case $9 when 'each' then 'u-seed-' || place else 'u-seed' end, $4, $5, $6, $7, 1, '{}',
                $8::jsonb
           from last, generate_series(1, $2::integer) as place`,
        [
          tenantId,
          count,
          occurredAt,
          action,
          kind,
          blueprint,
          identifier,
          JSON.stringify(snapshot),
          actor,
        ],
      );
    },

    /** Services with a tier and no owner, as if they had always been there: with no change. */
    async seedServices(tenantId: string, count: number): Promise<void> {
      await owner.query(
        `insert into catalog_entity (id, tenant_id, blueprint_id, identifier, title,
           spec_properties, generation, version, created_at, created_by_type, created_by_id,
           updated_at, updated_by_type, updated_by_id)
         select gen_random_uuid(), $1, b.id, 'seeded-' || place, 'Seeded', '{"tier": "gold"}',
                1, 1, now(), 'user', 'u-seed', now(), 'user', 'u-seed'
           from catalog_blueprint b, generate_series(1, $2::integer) as place
          where b.tenant_id = $1 and b.identifier = 'service'`,
        [tenantId, count],
      );
    },

    /** A result of each scorecard for each service that has none. */
    async seedResults(tenantId: string): Promise<void> {
      await owner.query(
        `insert into catalog_rule_result (tenant_id, scorecard_id, entity_id, failed, level, basis)
         select $1, s.id, e.id, '{}', 0, 'seeded'
           from catalog_scorecard s
           join catalog_entity e on e.tenant_id = $1 and e.blueprint_id = s.blueprint_id
          where s.tenant_id = $1
         on conflict do nothing`,
        [tenantId],
      );
    },

    async storedResults(tenantId: string): Promise<StoredResults> {
      const { rows } = await owner.query<{ place: string | null; walks: number; results: number }>(
        `select (select last_seq from catalog_rule_result_cursor where tenant_id = $1) as place,
           (select count(*)::int from catalog_rule_result_walk where tenant_id = $1) as walks,
           (select count(*)::int from catalog_rule_result where tenant_id = $1) as results`,
        [tenantId],
      );
      const [row] = rows;
      if (row === undefined) throw new Error('nothing was counted');
      return { ...row, place: row.place ?? undefined };
    },

    /** The changes of the results of its rules, the oldest first. */
    async resultEvents(tenantId: string): Promise<readonly ResultEvent[]> {
      const { rows } = await owner.query<ResultEvent>(
        `select seq, resource_identifier from catalog_change_event
          where tenant_id = $1 and resource_kind = 'rule_result' order by seq`,
        [tenantId],
      );
      return rows;
    },

    /** No organization has a place, so none has a turn for its results. */
    async forgetResults(): Promise<void> {
      for (const table of ['result', 'result_walk', 'result_cursor']) {
        await owner.query(`delete from catalog_rule_${table}`);
      }
    },

    /** The blueprint `measured`, whose `size` is this expression, and these entities of it. */
    async calculation(
      tenantId: string,
      expression = '.title',
      identifiers: readonly string[] = ['one'],
    ): Promise<void> {
      await blueprints.create(admin(tenantId), {
        identifier: 'measured',
        title: { en: 'Measured' },
        schema: { properties: {}, required: [] },
        calculationProperties: {
          size: { title: 'Size', type: 'string', calculation: expression },
        },
      });
      for (const identifier of identifiers) {
        await change(tenantId, {}, { blueprint: 'measured', identifier });
      }
    },

    /** What a reader gets as the `size` of an entity of `measured`. */
    async sizeOf(tenantId: string, identifier = 'one'): Promise<unknown> {
      const { items } = await entities.computed(admin(tenantId), {
        blueprint: 'measured',
        identifiers: [identifier],
        properties: ['size'],
      });
      return items[0]?.values['size'];
    },

    /** No organization has a place, so none has a turn for its calculations. */
    async forgetCalculations(): Promise<void> {
      await owner.query('delete from catalog_entity_calculation');
      await owner.query('delete from catalog_calculation_cursor');
    },

    /** No organization has a turn for its timers. */
    async forgetTimers(): Promise<void> {
      await owner.query('delete from catalog_timer');
    },

    /** When each change of the catalog happened, by its number. */
    async timesOfChanges(tenantId: string): Promise<ReadonlyMap<string, string>> {
      const { rows } = await owner.query<{ seq: string; occurred_at: Date }>(
        'select seq, occurred_at from catalog_change_event where tenant_id = $1',
        [tenantId],
      );
      return new Map(rows.map(({ seq, occurred_at }) => [seq, occurred_at.toISOString()]));
    },

    /** The runs that a trigger started, in the order of what started them. */
    async runsOf(tenantId: string): Promise<readonly TriggeredRun[]> {
      const { rows } = await owner.query<TriggeredRun>(
        `select * from workflow_run where tenant_id = $1 and trigger_type <> 'manual'
          order by event_seq, scheduled_for, trigger, id`,
        [tenantId],
      );
      return rows;
    },

    /** Undefined before the first turn. */
    async cursorOf(tenantId: string): Promise<string | undefined> {
      const { rows } = await owner.query<{ last_seq: string }>(
        'select last_seq from workflow_event_cursor where tenant_id = $1',
        [tenantId],
      );
      return rows[0]?.last_seq;
    },

    async nextAtOf({ workflowId }: SeededWorkflow): Promise<readonly (Date | null)[]> {
      const { rows } = await owner.query<{ next_at: Date | null }>(
        'select next_at from workflow_trigger where workflow_id = $1 order by identifier',
        [workflowId],
      );
      return rows.map(({ next_at }) => next_at);
    },

    async workflowRow({ workflowId }: SeededWorkflow): Promise<StoredWorkflow> {
      const { rows } = await owner.query<StoredWorkflow>(
        'select last_problem, skipped_events from workflow where id = $1',
        [workflowId],
      );
      const [row] = rows;
      if (row === undefined) throw new Error('the workflow does not exist');
      return row;
    },

    /** Runs by hand that wait, of another workflow of the tenant. */
    async fillQueue(tenantId: string, count = MAX_QUEUED): Promise<void> {
      const target = await db.workflow({ tenantId, identifier: 'filler' });
      await db.runs(target, count, { createdAt: new Date() });
    },

    async emptyQueue(tenantId: string): Promise<void> {
      await owner.query(
        `delete from workflow_run
          where tenant_id = $1 and state = 'queued' and trigger_type = 'manual'`,
        [tenantId],
      );
    },

    /** How many wait, by hand or not. */
    async queued(tenantId: string): Promise<number> {
      const { rows } = await owner.query<{ count: number }>(
        `select count(*)::int as count from workflow_run
          where tenant_id = $1 and state = 'queued'`,
        [tenantId],
      );
      return rows[0]?.count ?? 0;
    },

    /** A connection of this database waits for another one. */
    async isBlocked(): Promise<boolean> {
      const { rows } = await owner.query(
        `select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`,
      );
      return rows.length > 0;
    },

    close: () => db.close(),
  };
}

export type TriggerWorld = Awaited<ReturnType<typeof openTriggerWorld>>;

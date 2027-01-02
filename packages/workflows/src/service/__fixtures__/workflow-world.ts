/**
 * Tenants, people and rows for the operations of the workflows (006 tasks 4.1 to 4.6): the real
 * database as `tayzu_app`, the real Cerbos and the real jq. The seeds are written by the owner role.
 *
 * Import this file first: it registers the telemetry before the instruments of the pipeline exist.
 */
import { registration } from '../../../../catalog/src/service/__fixtures__/registered-harness.js';
import { randomUUID } from 'node:crypto';

import { createBlueprintService } from '@tayzu/catalog';
import { runMigrations } from '@tayzu/db';
import { createJqRunner, type JqRunner } from '@tayzu/expressions';
import { expect } from 'vitest';

import { authz as realAuthz } from '../../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  randomTenantId,
} from '../../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import {
  finishedLogRecords,
  onlySpan,
} from '../../../../catalog/src/service/__fixtures__/telemetry-assertions.js';
import { bootstrapSystemBlueprints } from '../../../../catalog/src/service/system-blueprints.js';
import {
  condition,
  link,
  MARKER,
  webhook,
  type Json,
} from '../../definition/__fixtures__/definition.js';
import { createFormRunners } from '../form-runners.js';
import { createWorkflowService } from '../workflows.js';

type Pool = ReturnType<typeof connect>['$client'];
type ServiceOptions = Parameters<typeof createWorkflowService>[0];
type Row = Readonly<Record<string, unknown>>;

export interface Caller {
  readonly tenantId: string;
  readonly actor: { readonly type: 'user' | 'agent'; readonly id: string };
  readonly principal: {
    readonly roles: readonly string[];
    readonly teams: readonly string[];
    readonly userIdentifier?: string;
  };
}

export interface LaunchTrigger {
  readonly identifier: string;
  readonly inputs: readonly { readonly identifier: string; readonly sort: unknown }[];
}

export interface WorkflowSummary {
  readonly identifier: string;
  readonly title: string;
  readonly description: string | null;
  readonly icon: string | null;
  readonly triggers: readonly LaunchTrigger[];
  readonly management: unknown;
}

export interface WorkflowDetail {
  readonly identifier: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly definition: unknown;
  readonly forms: readonly LaunchTrigger[];
}

export interface Run {
  readonly id: string;
  readonly createdAt: string;
  readonly launchedBy: unknown;
}

export interface Page<Item> {
  readonly items: readonly Item[];
  readonly cursor?: string;
}

export interface FormAnswer {
  readonly fields: readonly {
    readonly identifier: string;
    readonly visible: boolean;
    readonly disabled: boolean;
    readonly readOnly: boolean;
    readonly default?: unknown;
    /** Null: not a list of entities. `none`: nothing can be chosen. */
    readonly list: 'all' | 'filtered' | 'none' | null;
    readonly filter: unknown;
    readonly failed: boolean;
    /** Null for who may not update the workflow. */
    readonly failedOptions: readonly string[] | null;
  }[];
  readonly rules: readonly {
    readonly page: number | null;
    readonly message: string;
    readonly state: 'met' | 'not_met' | 'failed';
  }[];
}

/** Method signatures with `unknown` inputs, because the tests also send malformed ones. */
export interface Workflows {
  list(context: unknown, input: unknown): Promise<Page<WorkflowSummary>>;
  get(context: unknown, input: unknown): Promise<WorkflowDetail>;
  create(context: unknown, input: unknown): Promise<WorkflowDetail>;
  update(context: unknown, input: unknown): Promise<WorkflowDetail>;
  delete(context: unknown, input: unknown): Promise<unknown>;
  getForm(context: unknown, input: unknown): Promise<FormAnswer>;
  run(context: unknown, input: unknown): Promise<Run>;
  listRuns(context: unknown, input: unknown): Promise<Page<Run>>;
  getRun(context: unknown, input: unknown): Promise<Run & { readonly nodes: readonly Json[] }>;
  cancelRun(context: unknown, input: unknown): Promise<Run>;
  retryRun(context: unknown, input: unknown): Promise<Run>;
  listRunLogs(context: unknown, input: unknown): Promise<LogPage>;
  listEntityRuns(
    context: unknown,
    input: unknown,
  ): Promise<{ readonly items: readonly EntityRun[] }>;
}

export interface LogLine {
  readonly node: string;
  readonly attempt: number;
  readonly at: string;
  readonly level: string;
  readonly source: string;
  readonly message: string;
}

export interface LogPage {
  readonly items: readonly LogLine[];
  readonly cursor: string | null;
  readonly hasMore: boolean;
}

export interface EntityRun {
  readonly workflowTitle: string;
  readonly changedAt: string;
  readonly run: { readonly id: string; readonly state: string } | null;
}

interface Changed {
  readonly createdAt: string;
  readonly createdBy: unknown;
  readonly updatedAt: string;
  readonly updatedBy: unknown;
}

export interface SecretItem extends Changed {
  readonly name: string;
}

export interface SecretList {
  readonly items: readonly SecretItem[];
  readonly signingKey: Changed | null;
  readonly available: boolean;
}

/** The operations of the secrets, also with `unknown` inputs. */
export interface WorkflowSecrets {
  list(context: unknown, input: unknown): Promise<SecretList>;
  set(context: unknown, input: unknown): Promise<SecretItem>;
  delete(context: unknown, input: unknown): Promise<unknown>;
  rotateSigningKey(context: unknown, input: unknown): Promise<{ readonly key: string }>;
}

/** A row of `workflow_secret`. */
export interface SecretRow {
  readonly tenant_id: string;
  readonly kind: 'secret' | 'signing_key';
  readonly name: string;
  readonly key_id: string;
  readonly wrapped_key: Buffer;
  readonly nonce: Buffer;
  readonly ciphertext: Buffer;
  readonly created_by_id: string;
  readonly updated_by_id: string;
}

export interface RunSeed {
  readonly count?: number;
  readonly state?: string;
  readonly ageSeconds?: number;
  readonly version?: number;
  readonly trigger?: string;
  readonly triggerType?: 'manual' | 'event' | 'schedule' | 'workflow' | 'run';
  readonly launchedBy?: { readonly type: string; readonly id: string };
  readonly reason?: string;
  readonly failedNode?: string;
}

interface CerbosRequest {
  readonly resources?: readonly {
    readonly resource: { readonly kind: string; readonly id: string; readonly attr?: Json };
    readonly actions: readonly string[];
  }[];
}

export const WORKFLOW = 'deploy-service';
/** The one person of `openTenant`. */
export const ANA = 'ana@example.com';
export const NOTHING_STORED = {
  workflows: [],
  versions: [],
  triggers: [],
  runs: [],
  nodes: [],
  entities: [],
};

/** Inputs with every reference, and one default. */
export const USER_INPUTS: Json = {
  properties: {
    replicas: { type: 'integer', title: { en: 'Replicas' }, minimum: 1, default: 2 },
    reviewers: { type: 'array', items: { type: 'string', format: 'user' } },
    team: { type: 'string', format: 'team', title: 'Team', description: 'Who is told' },
    service: { type: 'string', format: 'entity', blueprint: 'service', title: 'Service' },
  },
  required: ['service'],
  order: ['service', 'replicas'],
};

/** A manual trigger that goes to the condition of `definitionOf`. */
export function manual(identifier: string, config: Json = {}): Json {
  return { identifier, config: { type: 'SELF_SERVE_TRIGGER', ...config } };
}

/**
 * A manual trigger, a condition and two actions, with an event and a schedule. All that it names
 * exists in `openTenant`. The address has `MARKER`, which only an administrator may see.
 */
export function definitionOf(form: Json = {}, ...others: readonly Json[]): Json {
  const triggers = [
    {
      identifier: 'changed',
      config: {
        type: 'EVENT_TRIGGER',
        event: { type: 'ENTITY_UPDATED', blueprintIdentifier: 'service' },
      },
    },
    { identifier: 'nightly', config: { type: 'SCHEDULE_TRIGGER', cron: '0 8 * * *' } },
    ...others,
  ];
  return {
    identifier: WORKFLOW,
    title: 'Deploy a service',
    description: 'Deploys and records it',
    icon: 'Rocket',
    ownerTeam: 'platform',
    nodes: [
      manual('form', { userInputs: USER_INPUTS, permissions: { teams: ['payments'] }, ...form }),
      condition('check', 'yes'),
      webhook('deploy', {
        url: `https://deploy.example.com/${MARKER}`,
        headers: { Authorization: 'Bearer {{ .secrets.DEPLOY }}' },
      }),
      {
        identifier: 'record',
        config: {
          type: 'UPSERT_ENTITY',
          blueprintIdentifier: 'service',
          mapping: { identifier: '{{ .outputs.trigger.service }}' },
        },
      },
      ...triggers,
    ],
    connections: [
      link('form', 'check'),
      link('check', 'deploy', { sourceOutletIdentifier: 'yes' }),
      link('deploy', 'record'),
      ...triggers.map(({ identifier }) => link(identifier as string, 'check')),
    ],
  };
}

/** A trigger with no inputs and a webhook. It names nothing that must exist. */
export function simple(identifier: string, form: Json = {}): Json {
  return {
    identifier,
    title: `Title of ${identifier}`,
    nodes: [manual('form', form), webhook('hook')],
    connections: [link('form', 'hook')],
  };
}

/** All a caller can see of an answer, as plain data to compare. */
export async function answer(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  return promise.then(
    () => ({ code: 'ok' }),
    (error: unknown) => {
      const { name, code, message, details, issues } = error as Record<string, unknown>;
      return { name, code, message, details, issues };
    },
  );
}

export async function codeOf(promise: Promise<unknown>): Promise<unknown> {
  return (await answer(promise))['code'];
}

/** The codes of operations that run at the same time, in order. */
export async function codesOf(promises: readonly Promise<unknown>[]): Promise<unknown[]> {
  return (await Promise.all(promises.map(codeOf))).sort();
}

export function person(
  tenantId: string,
  {
    role = 'admin',
    type = 'user',
    teams = [],
    userIdentifier,
  }: {
    readonly role?: 'admin' | 'member';
    readonly type?: 'user' | 'agent';
    readonly teams?: readonly string[];
    readonly userIdentifier?: string;
  } = {},
): Caller {
  return {
    tenantId,
    actor: { type, id: `u-${randomUUID()}` },
    principal: { roles: [role], teams, ...(userIdentifier !== undefined && { userIdentifier }) },
  };
}

/** Follows the cursors to the end. */
export async function allPages<Item>(
  next: (cursor: { readonly cursor?: string }) => Promise<Page<Item>>,
): Promise<(readonly Item[])[]> {
  const pages: (readonly Item[])[] = [];
  let cursor: string | undefined;
  do {
    const page = await next(cursor === undefined ? {} : { cursor });
    pages.push(page.items);
    ({ cursor } = page);
  } while (cursor !== undefined && pages.length < 20);
  return pages;
}

/** Where the connection of a save breaks. */
export type Break = 'after the entity' | 'at the triggers' | 'at the commit';

/** A pool whose connections break once at `at.current`, and say in `hits` that they did. */
function breakingPool() {
  const pool = connect(databaseUrl()).$client;
  const state = { at: undefined as Break | undefined, hits: 0 };
  pool.on('connect', (client) => {
    const query = client.query.bind(client) as (...args: unknown[]) => unknown;
    let entityWritten = false;
    let triggersWritten = false;
    const breaks = (text: string): boolean => {
      if (/^\s*rollback/i.test(text)) return false;
      if (state.at === 'after the entity') return entityWritten;
      const isTrigger = /insert into "?workflow_trigger/i.test(text);
      if (state.at === 'at the triggers') return isTrigger;
      return state.at === 'at the commit' && triggersWritten && /^\s*commit/i.test(text);
    };
    const broken = (...args: unknown[]): unknown => {
      const [first] = args;
      const text = typeof first === 'string' ? first : ((first as { text?: string }).text ?? '');
      if (breaks(text)) {
        state.at = undefined;
        state.hits += 1;
        return Promise.reject(new Error('the connection broke'));
      }
      if (/^\s*begin/i.test(text)) entityWritten = triggersWritten = false;
      entityWritten ||= /insert into "?catalog_change_event/i.test(text);
      triggersWritten ||= /insert into "?workflow_trigger/i.test(text);
      return query(...args);
    };
    client.query = broken as typeof client.query;
  });
  return { pool, state };
}

export function openWorkflowWorld() {
  if ('error' in registration) {
    throw new Error('the telemetry harness did not register', { cause: registration.error });
  }
  const { harness } = registration;
  const pool = connect(databaseUrl()).$client;
  const ownerDb = connectAsOwner(databaseUrl());
  const owner = ownerDb.$client;
  const breaking = breakingPool();
  const blueprints = createBlueprintService({ pool, authz: realAuthz });
  const jq = createJqRunner();

  /** What the service did outside in the current test. */
  const seen = {
    cerbos: [] as CerbosRequest[],
    /** The connections that were held at each compilation. */
    heldInJq: [] as number[],
    /** The connections that were held each time a form was evaluated. */
    heldInForms: [] as number[],
  };

  const authz = new Proxy(realAuthz, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => {
        seen.cerbos.push(args[0] as CerbosRequest);
        return method.apply(target, args);
      };
    },
  });

  const watchedJq: JqRunner = {
    compile: (programs, options) => {
      seen.heldInJq.push(pool.totalCount - pool.idleCount);
      return jq.compile(programs, options);
    },
    evaluate: () => Promise.reject(new Error('the API never runs an expression over data')),
    close: () => jq.close(),
  };

  const forms = createFormRunners({
    create: (tenantId) => {
      const runner = createJqRunner(tenantId);
      return {
        compile: (...args) => runner.compile(...args),
        evaluate: (input) => {
          seen.heldInForms.push(pool.totalCount - pool.idleCount);
          return runner.evaluate(input);
        },
        close: () => runner.close(),
      };
    },
  });

  const service = (options: Partial<ServiceOptions> = {}): Workflows =>
    createWorkflowService({
      pool,
      authz,
      blueprints: createBlueprintService({ pool, authz }),
      jq: watchedJq,
      forms,
      ...options,
    });

  async function rows(text: string, values: readonly unknown[]): Promise<Row[]> {
    return (await owner.query<Row>(text, [...values])).rows;
  }

  async function addBlueprint(tenantId: string, identifier: string, relations: Json = {}) {
    await blueprints.create(person(tenantId), {
      identifier,
      title: { en: identifier },
      schema: { properties: {}, required: [] },
      relations,
    } as Parameters<typeof blueprints.create>[1]);
  }

  async function seedEntities(tenantId: string, blueprint: string, identifiers: readonly string[]) {
    await rows(
      `insert into catalog_entity (id, tenant_id, blueprint_id, identifier, title,
         spec_properties, generation, version, created_at, created_by_type, created_by_id,
         updated_at, updated_by_type, updated_by_id)
       select gen_random_uuid(), $1, b.id, name, name, '{}', 1, 1, now(), 'system', 'seed', now(),
              'system', 'seed'
         from catalog_blueprint b, unnest($3::text[]) as name
        where b.tenant_id = $1 and b.identifier = $2`,
      [tenantId, blueprint, identifiers],
    );
  }

  return {
    pool,
    authz,
    seen,
    forms,
    blueprints,
    service,
    workflows: service(),
    addBlueprint,
    seedEntities,
    newTenant: randomTenantId,
    prepare: () => runMigrations(owner),

    /** With all that `definitionOf` names, and entities for its inputs. */
    async openTenant(): Promise<{ readonly admin: Caller; readonly tenantId: string }> {
      const tenantId = randomTenantId();
      await bootstrapSystemBlueprints({ pool, authz: realAuthz }, tenantId);
      await addBlueprint(tenantId, 'service');
      await seedEntities(tenantId, '_team', ['platform', 'payments']);
      await seedEntities(tenantId, '_user', [ANA]);
      await seedEntities(tenantId, 'service', ['api', 'web']);
      await rows(
        `insert into workflow_secret (tenant_id, kind, name, key_id, wrapped_key, nonce, ciphertext,
           created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
         values ($1, 'secret', 'DEPLOY', 'k', '', '', '', now(), 'user', 'u-seed', now(), 'user',
           'u-seed')`,
        [tenantId],
      );
      return { admin: person(tenantId), tenantId };
    },

    /** Their rows and nothing else: no entity, and nothing that they name. */
    async seedWorkflows(tenantId: string, ...definitions: readonly Json[]): Promise<void> {
      await rows(
        `with given as materialized (
           select gen_random_uuid() as id, value as definition from jsonb_array_elements($2::jsonb)
         ), workflows as (
           insert into workflow (id, tenant_id, identifier, title, version, created_at,
             created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
           select id, $1, definition->>'identifier', definition->>'title', 1, now(), 'user',
                  'u-seed', now(), 'user', 'u-seed' from given
         ), versions as (
           insert into workflow_version (tenant_id, workflow_id, version, definition, created_at,
             created_by_type, created_by_id)
           select $1, id, 1, definition, now(), 'user', 'u-seed' from given
         ), nodes as (
           select id, node->>'identifier' as identifier, node->'config' as config,
                  node->'config'->>'type' as type
             from given, jsonb_array_elements(definition->'nodes') as node
         )
         insert into workflow_trigger (tenant_id, workflow_id, identifier, type, published,
           blueprint_identifier, after_seq, next_at)
         select $1, id, identifier,
                case type when 'SELF_SERVE_TRIGGER' then 'manual' when 'EVENT_TRIGGER' then 'event'
                  else 'schedule' end,
                coalesce((config->>'published')::boolean, true),
                config->'event'->>'blueprintIdentifier',
                case type when 'EVENT_TRIGGER' then 0 end,
                case type when 'SCHEDULE_TRIGGER' then now() + interval '1 day' end
           from nodes where type like '%_TRIGGER'`,
        [tenantId, JSON.stringify(definitions)],
      );
    },

    /** `count` secrets that nobody can open: `seeded-1` and so on. */
    async seedSecrets(tenantId: string, count: number): Promise<void> {
      await rows(
        `insert into workflow_secret (tenant_id, kind, name, key_id, wrapped_key, nonce, ciphertext,
           created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
         select $1, 'secret', 'seeded-' || place, 'k', '', '', '', now(), 'user', 'u-seed', now(),
                'user', 'u-seed' from generate_series(1, $2::integer) as place`,
        [tenantId, count],
      );
    },

    /** What is stored of the secrets and the signing key of a tenant. */
    secretRows: async (tenantId: string) =>
      (await rows(
        `select * from workflow_secret where tenant_id = $1 order by kind, name collate "C"`,
        [tenantId],
      )) as unknown as readonly SecretRow[],

    /** Returns their ids. */
    async seedRuns(
      tenantId: string,
      workflow: string,
      seed: RunSeed = {},
    ): Promise<readonly string[]> {
      const stored = await rows(
        `insert into workflow_run (id, tenant_id, workflow_id, version, trigger, trigger_type, state,
           trigger_output, launched_by_type, launched_by_id, reason, failed_node, created_at,
           started_at, finished_at)
         select gen_random_uuid(), $1, w.id, $4, $5, $6, $7::text, '{"replicas": 3}', $8, $9, $10,
                $11, at, case when $7::text <> 'queued' then at end,
                case when $7::text in ('succeeded', 'failed') then at end
           from workflow w, generate_series(1, $3::integer),
                (select now() - $12::double precision * interval '1 second' as at) as moment
          where w.tenant_id = $1 and w.identifier = $2
         returning id`,
        [
          tenantId,
          workflow,
          seed.count ?? 1,
          seed.version ?? 1,
          seed.trigger ?? 'form',
          seed.triggerType ?? 'manual',
          seed.state ?? 'succeeded',
          seed.launchedBy?.type ?? null,
          seed.launchedBy?.id ?? null,
          seed.reason ?? null,
          seed.failedNode ?? null,
          seed.ageSeconds ?? 3600,
        ],
      );
      return stored.map(({ id }) => id as string);
    },

    /** One node of a run, that started `ageSeconds` ago. */
    async seedNode(
      tenantId: string,
      run: string | undefined,
      node: string,
      seed: { readonly ageSeconds: number; readonly state?: string; readonly columns?: Json },
    ): Promise<void> {
      const { output, outlet, request, report, reason } = seed.columns ?? {};
      const json = (value: unknown) => (value === undefined ? null : JSON.stringify(value));
      await rows(
        `insert into workflow_node_run (id, tenant_id, run_id, node, state, output, outlet, request,
           report, reason, started_at)
         values (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9,
           now() - $10::double precision * interval '1 second')`,
        [
          tenantId,
          run,
          node,
          seed.state ?? 'succeeded',
          json(output),
          outlet ?? null,
          json(request),
          json(report),
          reason ?? null,
          seed.ageSeconds,
        ],
      );
    },

    /** All that the tenant has of its workflows. */
    async stored(tenantId: string) {
      const of = (table: string, order: string) =>
        rows(`select * from ${table} where tenant_id = $1 order by ${order}`, [tenantId]);
      const [workflows, versions, triggers, runs, nodes, entities] = await Promise.all([
        of('workflow', 'identifier'),
        of('workflow_version', 'workflow_id, version'),
        of('workflow_trigger', 'workflow_id, identifier'),
        of('workflow_run', 'created_at, id'),
        of('workflow_node_run', 'started_at, id'),
        rows(
          `select e.*, (
             select t.identifier from catalog_entity_relation r
               join catalog_relation_definition d on d.id = r.relation_definition_id
               join catalog_entity t on t.id = r.target_entity_id
              where r.source_entity_id = e.id and d.identifier = 'ownerTeam'
           ) as owner_team
           from catalog_entity e join catalog_blueprint b on b.id = e.blueprint_id
           where e.tenant_id = $1 and b.identifier = '_workflow' order by e.identifier`,
          [tenantId],
        ),
      ]);
      return { workflows, versions, triggers, runs, nodes, entities };
    },

    /** Who wrote the entity of a workflow, from the first. */
    history: (tenantId: string, workflow: string) =>
      rows(
        `select action, actor_type, actor_id, on_behalf_of_type, on_behalf_of_id
           from catalog_change_event
          where tenant_id = $1 and blueprint_identifier = '_workflow' and resource_kind = 'entity'
            and resource_identifier = $2 order by seq`,
        [tenantId, workflow],
      ),

    /** The number of the last change of the catalog, without the records of `audit_event`. */
    async lastChangeSeq(tenantId: string): Promise<unknown> {
      const text = 'select max(seq) as seq from catalog_change_event where tenant_id = $1';
      return (await rows(text, [tenantId]))[0]?.['seq'];
    },

    /** Runs `save` with a connection that breaks. It must fail, and the break must happen. */
    async broken(at: Break, save: (from: Workflows) => Promise<unknown>): Promise<void> {
      Object.assign(breaking.state, { at, hits: 0 });
      const code = await codeOf(save(service({ pool: breaking.pool })));
      expect({ code: code === 'ok' ? code : 'failed', hits: breaking.state.hits }).toEqual({
        code: 'failed',
        hits: 1,
      });
    },

    /** Every check of an action in Cerbos since the last reset. */
    checks: (kind: string, action: string) =>
      seen.cerbos
        .flatMap(({ resources = [] }) => resources)
        .filter(({ resource, actions }) => resource.kind === kind && actions.includes(action))
        .map(({ resource }) => ({ id: resource.id, attr: resource.attr })),

    /** The security events of the workflows, and the entities whose writes were announced. */
    async events() {
      await harness.forceFlush();
      const security = harness.logExporter
        .getFinishedLogRecords()
        .filter(({ eventName }) => eventName?.startsWith('catalog.security.workflow'))
        .map(({ eventName, severityNumber, attributes, instrumentationScope }) => ({
          name: eventName,
          level: severityNumber,
          scope: instrumentationScope.name,
          attributes,
        }));
      const written = finishedLogRecords(harness.logExporter, 'catalog.audit.mutation')
        .filter(({ attributes }) => attributes['tayzu.catalog.resource.kind'] === 'entity')
        .map(({ attributes }) => attributes['tayzu.catalog.resource.identifier']);
      return { security, written };
    },

    /** The `traceparent` of the only span with this name. */
    async traceParentOf(name: string): Promise<string> {
      await harness.forceFlush();
      const { traceId, spanId } = onlySpan(harness.spanExporter, name).spanContext();
      return `00-${traceId}-${spanId}-01`;
    },

    /** Everything that the spans, the metrics and the logs of the test have, as text. */
    async telemetry(): Promise<string> {
      await harness.forceFlush();
      const spans = harness.spanExporter
        .getFinishedSpans()
        .map(({ name, attributes, events, status }) => ({ name, attributes, events, status }));
      const logs = harness.logExporter
        .getFinishedLogRecords()
        .map(({ eventName, body, attributes }) => ({ eventName, body, attributes }));
      const metrics = harness.metricExporter
        .getMetrics()
        .flatMap(({ scopeMetrics }) => scopeMetrics.flatMap((scope) => scope.metrics))
        .map(({ descriptor, dataPoints }) => [
          descriptor.name,
          dataPoints.map(({ attributes }) => attributes),
        ]);
      return JSON.stringify([spans, logs, metrics]);
    },

    async reset(): Promise<void> {
      seen.cerbos.length = 0;
      seen.heldInJq.length = 0;
      seen.heldInForms.length = 0;
      await harness.reset();
    },

    async close(): Promise<void> {
      await jq.close();
      await forms.close();
      await harness.shutdown();
      for (const one of [pool, breaking.pool, owner] satisfies Pool[]) await endQuietly(one);
    },
  };
}

export type WorkflowWorld = ReturnType<typeof openWorkflowWorld>;

/** One security event of the contract, by `caller`, with nothing else in it. */
export function securityEvent(
  name:
    | 'changed'
    | 'deleted'
    | 'launched'
    | 'run_cancelled'
    | 'run_retried'
    | 'secret_set'
    | 'secret_deleted'
    | 'signing_key_rotated',
  { tenantId, actor }: Caller,
  others: Json = {},
): unknown {
  return {
    name: `catalog.security.workflow_${name}`,
    level: 9,
    scope: '@tayzu/workflows',
    attributes: {
      'tayzu.tenant.id': tenantId,
      'tayzu.actor.type': actor.type,
      'tayzu.actor.id': actor.id,
      ...others,
    },
  };
}

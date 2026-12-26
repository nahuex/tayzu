/**
 * Tenants, administrators and a stub of GitHub for the operations of the integrations (004 tasks 7.1
 * to 7.6): the real database as `tayzu_app`, the real Cerbos and the real mapping.
 *
 * A context has `sessionId` beside `actor`: like the rest of it, it comes from the host and never
 * from the input (design D2). Import this file first: it registers the telemetry before the
 * instruments of the pipeline exist.
 */
import { registration } from '../../../../catalog/src/service/__fixtures__/registered-harness.js';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';

import { createBlueprintService, type BlueprintService } from '@tayzu/catalog';
import { runMigrations } from '@tayzu/db';
import { expect } from 'vitest';

import { authz as realAuthz } from '../../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  randomTenantId,
} from '../../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import { finishedLogRecords } from '../../../../catalog/src/service/__fixtures__/telemetry-assertions.js';
import {
  startGithubStub,
  type StubInstallation,
  type StubPersonaName,
} from '../../__fixtures__/github-stub.js';
import { configOf } from '../../adapters/github/__fixtures__/harness.js';
import { createGithubConnection } from '../../adapters/github/connection.js';
import { GITHUB_DEFAULTS } from '../../adapters/github/defaults.js';
import { createEvaluator, type Evaluator } from '../../mapping/evaluator.js';
import { createIntegrationService } from '../integrations.js';
import { deriveStateKey } from '../state.js';

export type Pool = ReturnType<typeof connect>['$client'];
type ServiceOptions = Parameters<typeof createIntegrationService>[0];

export interface Caller {
  readonly tenantId: string;
  readonly actor: { readonly type: 'user' | 'agent'; readonly id: string };
  readonly principal: { readonly roles: readonly string[] };
  readonly sessionId?: string;
}

export interface Run {
  readonly id: string;
  readonly type: string;
  readonly state: string;
  readonly acceptDeletions: boolean;
  readonly counts: unknown;
  readonly problems: unknown;
  readonly reason: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

/** `lastRun` is the newest one, or null. A queued one that is old means that no worker takes it. */
export interface Integration {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly accountName: string;
  readonly state: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastRun: Run | null;
}
/** Only `get` and the two writes have the mapping, as it was saved. */
export interface IntegrationWithMapping extends Integration {
  readonly mapping: unknown;
}

export interface Back {
  readonly state: string;
  readonly code: string;
  readonly installationId: string;
}

/** Method signatures with `unknown` inputs, because the tests also send malformed ones. */
export interface Integrations {
  list(
    context: unknown,
    input: unknown,
  ): Promise<{
    readonly items: readonly Integration[];
    readonly sources: readonly { readonly kind: string; readonly available: boolean }[];
  }>;
  get(context: unknown, input: unknown): Promise<IntegrationWithMapping>;
  startConnection(context: unknown, input: unknown): Promise<{ readonly url: string }>;
  finishConnection(context: unknown, input: unknown): Promise<IntegrationWithMapping>;
  updateMapping(context: unknown, input: unknown): Promise<IntegrationWithMapping>;
  sync(context: unknown, input: unknown): Promise<Run>;
  acceptDeletions(context: unknown, input: unknown): Promise<Run>;
  listRuns(
    context: unknown,
    input: unknown,
  ): Promise<{ readonly items: readonly Run[]; readonly cursor?: string }>;
  disconnect(context: unknown, input: unknown): Promise<unknown>;
}

export interface RunSeed {
  readonly state?: string;
  readonly ageSeconds?: number;
  readonly requestedBy?: string;
  readonly acceptDeletions?: boolean;
  readonly leaseId?: string;
  readonly counts?: unknown;
  readonly problems?: unknown;
}

type Row = Readonly<Record<string, unknown>>;

/** Connections that somebody holds now. */
const busy = (pool: Pool): number => pool.totalCount - pool.idleCount;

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

export function person(tenantId: string, role: 'admin' | 'member' = 'admin'): Caller {
  return {
    tenantId,
    actor: { type: 'user', id: `u-${randomUUID()}` },
    principal: { roles: [role] },
    sessionId: `s-${randomUUID()}`,
  };
}

export async function openIntegrationWorld() {
  if ('error' in registration) {
    throw new Error('the telemetry harness did not register', { cause: registration.error });
  }
  const { harness } = registration;
  const pool = connect(databaseUrl()).$client;
  const owner = connectAsOwner(databaseUrl()).$client;
  const blueprints = createBlueprintService({ pool, authz: realAuthz });
  const evaluator = createEvaluator();
  const stub = await startGithubStub({ callbackUrl: 'https://tayzu.example/callback' });
  const stateKey = deriveStateKey(randomBytes(32).toString('hex'));

  /** What happened outside the service in the current test. */
  const seen = {
    /** The tokens of people that GitHub gave. */
    userTokens: [] as string[],
    /** The connections held during each request to GitHub, and during each check of a mapping. */
    heldInGithub: [] as number[],
    heldInChecks: [] as number[],
    /** The resource ids of the checks of an integration in Cerbos. */
    cerbosIds: [] as string[],
  };

  const authz = new Proxy(realAuthz, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      if (property !== 'checkResources') return method.bind(target);
      return (request: { resources: { resource: { kind: string; id: string } }[] }) => {
        for (const { resource } of request.resources) {
          if (resource.kind === 'integration') seen.cerbosIds.push(resource.id);
        }
        return method.call(target, request);
      };
    },
  });

  const watchedEvaluator: Evaluator = {
    check: (mapping, signal) => {
      seen.heldInChecks.push(busy(pool));
      return evaluator.check(mapping, signal);
    },
    evaluate: () => Promise.reject(new Error('the API never runs a mapping over data')),
    close: () => evaluator.close(),
  };

  const connection = createGithubConnection({
    config: configOf(stub),
    baseUrls: { api: stub.url, web: stub.url },
    fetch: async (input, init) => {
      seen.heldInGithub.push(busy(pool));
      const response = await fetch(input, init);
      const token = /"access_token":"([^"]+)"/.exec(await response.clone().text())?.[1];
      if (token !== undefined) seen.userTokens.push(token);
      return response;
    },
  });
  const github = { objectKinds: ['repository', 'pull-request', 'team'], defaults: GITHUB_DEFAULTS };

  const service = (options: Partial<ServiceOptions> = {}): Integrations =>
    createIntegrationService({
      pool,
      authz,
      blueprints,
      evaluator: watchedEvaluator,
      stateKey,
      sources: { github: { ...github, connection } },
      ...options,
    });
  const integrations = service();

  /** An organization of GitHub with its owner and a member. */
  function organization(): StubInstallation {
    const added = stub.addOrganization(`account-${randomUUID().slice(0, 13)}`);
    // The ids of the stub start again in each run, and an installation is unique in the database.
    added.id = randomInt(10 ** 12, 10 ** 14);
    for (const [name, role] of [
      ['owner', 'admin'],
      ['member', 'member'],
    ] as const) {
      const one = stub.world.personas[name];
      one.installationIds = [added.id];
      one.memberships[added.account.login] = { state: 'active', role };
    }
    return added;
  }

  /** `caller` starts, and `persona` installs the App in the browser. */
  async function authorize(
    caller: Caller,
    installation: StubInstallation,
    persona: StubPersonaName = 'owner',
    from = integrations,
  ): Promise<Back> {
    const { url } = await from.startConnection(caller, {});
    stub.setBrowser({ persona, installationId: installation.id });
    const response = await fetch(url, { redirect: 'manual' });
    const back = new URL(response.headers.get('location') ?? '').searchParams;
    return {
      state: back.get('state') ?? '',
      code: back.get('code') ?? '',
      installationId: back.get('installation_id') ?? '',
    };
  }

  async function rows(text: string, values: unknown[]): Promise<Row[]> {
    return (await owner.query<Row>(text, values)).rows;
  }

  return {
    harness,
    stub,
    pool,
    owner,
    blueprints,
    evaluator,
    integrations,
    service,
    seen,
    /** GitHub without the variables of the App. */
    withoutGithub: service({ sources: { github: { ...github, connection: null } } }),
    organization,
    authorize,

    async connect(
      caller: Caller,
      installation: StubInstallation,
      persona?: StubPersonaName,
    ): Promise<IntegrationWithMapping> {
      const back = await authorize(caller, installation, persona);
      return integrations.finishConnection(caller, back);
    },

    /** A connected integration, with no blueprint and no run. Returns its id. */
    async seedIntegration(
      tenantId: string,
      { mapping = GITHUB_DEFAULTS.mapping }: { readonly mapping?: unknown } = {},
    ): Promise<string> {
      const id = randomUUID();
      await owner.query(
        `insert into integration (id, tenant_id, kind, title, external_id, account_name, mapping,
           state, version, created_at, created_by_type, created_by_id, updated_at, updated_by_type,
           updated_by_id)
         values ($1, $2, 'github', 'GitHub', $3, 'seeded-account', $4, 'active', 1, now(), 'user',
           'u-seed', now(), 'user', 'u-seed')`,
        [id, tenantId, `installation-${id}`, JSON.stringify(mapping)],
      );
      return id;
    },

    async seedRun(tenantId: string, integration: string, seed: RunSeed = {}): Promise<string> {
      const id = randomUUID();
      const state = seed.state ?? 'succeeded';
      const leaseId = seed.leaseId ?? (state === 'running' ? randomUUID() : null);
      await owner.query(
        `insert into integration_run (id, tenant_id, integration_id, type, state, accept_deletions,
           lease_id, lease_until, requested_by_type, requested_by_id, created_at, started_at,
           finished_at, counts, problems)
         select $1, $2, $3, 'full', $4::text, $5, $6::uuid,
                case when $6::uuid is not null then now() + interval '2 minutes' end, 'user', $7,
                at, case when $4::text <> 'queued' then at end,
                case when $4::text not in ('queued', 'running') then at end, $9, $10
           from (select now() - $8::double precision * interval '1 second' as at) as moment`,
        [
          id,
          tenantId,
          integration,
          state,
          seed.acceptDeletions ?? false,
          leaseId,
          seed.requestedBy ?? 'u-seed',
          seed.ageSeconds ?? 3600,
          JSON.stringify(seed.counts ?? {}),
          JSON.stringify(seed.problems ?? []),
        ],
      );
      return id;
    },

    storedIntegrations: (tenantId: string) =>
      rows('select * from integration where tenant_id = $1 order by id', [tenantId]),
    storedRuns: (tenantId: string) =>
      rows('select * from integration_run where tenant_id = $1 order by created_at, id', [
        tenantId,
      ]),

    /** The records of an event of the contract, with who did it in which tenant. */
    async events(name: string) {
      await harness.forceFlush();
      return finishedLogRecords(harness.logExporter, `catalog.security.integration_${name}`).map(
        ({ severityNumber, attributes }) => ({
          level: severityNumber,
          tenant: attributes['tayzu.tenant.id'],
          actorType: attributes['tayzu.actor.type'],
          actor: attributes['tayzu.actor.id'],
        }),
      );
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

    async spanNames(): Promise<string[]> {
      await harness.forceFlush();
      return harness.spanExporter.getFinishedSpans().map(({ name }) => name);
    },

    async reset(): Promise<void> {
      for (const list of Object.values(seen)) list.length = 0;
      await harness.reset();
      stub.clearRequests();
    },

    prepare: () => runMigrations(owner),
    newTenant: randomTenantId,

    async close(): Promise<void> {
      await evaluator.close();
      await stub.close();
      await harness.shutdown();
      await endQuietly(pool);
      await endQuietly(owner);
    },
  };
}

export type IntegrationWorld = Awaited<ReturnType<typeof openIntegrationWorld>>;

/** A service of blueprints that does `before` each creation, and then the real one. */
export function withBlueprintCreation(
  blueprints: BlueprintService,
  before: (identifier: string) => Promise<void>,
): BlueprintService {
  return {
    ...blueprints,
    create: async (context, input) => {
      await before(input.identifier);
      return blueprints.create(context, input);
    },
  };
}

/** One event of the contract, by `caller`. */
export function expectOneEvent(
  events: Awaited<ReturnType<IntegrationWorld['events']>>,
  caller: Caller,
  level: 'INFO' | 'WARN',
): void {
  const { tenantId, actor } = caller;
  expect(events).toEqual([
    {
      level: { INFO: 9, WARN: 13 }[level],
      tenant: tenantId,
      actorType: actor.type,
      actor: actor.id,
    },
  ]);
}

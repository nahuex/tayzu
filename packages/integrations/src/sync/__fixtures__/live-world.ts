/**
 * Tenants, their integrations and the queue, for the tests of the live events and of the worker (004
 * tasks 8.2 to 8.5 and 9.1): a private database with its real roles, Cerbos, the mapping, and the
 * adapter of GitHub against the stub.
 */
import { randomUUID } from 'node:crypto';

import { createBlueprintService, createEntityService, type BlueprintService } from '@tayzu/catalog';

import {
  ADMIN_PRINCIPAL,
  authz,
} from '../../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import { randomTenantId } from '../../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import { bootstrapSystemBlueprints } from '../../../../catalog/src/service/system-blueprints.js';
import {
  startGithubStub,
  type StubEvent,
  type StubInstallation,
} from '../../__fixtures__/github-stub.js';
import { credentialsOf } from '../../adapters/github/__fixtures__/harness.js';
import { createGithubAdapter } from '../../adapters/github/adapter.js';
import { createGithubClient, type GithubClientOptions } from '../../adapters/github/client.js';
import { GITHUB_DEFAULTS } from '../../adapters/github/defaults.js';
import { readGithubEvent } from '../../adapters/github/events.js';
import type { ObjectPage, ObjectRef, SourceAdapter } from '../../adapters/types.js';
import { mappingInput, type ResourceParts } from '../../mapping/__fixtures__/mapping.js';
import { createEvaluator } from '../../mapping/evaluator.js';
import { parseMapping } from '../../mapping/parse.js';
import {
  openQueueDatabase,
  type IntegrationState,
} from '../../queue/__fixtures__/queue-database.js';

/** The blueprints of the default mapping. */
export const REPOSITORY = 'githubRepository';
export const PULL_REQUEST = 'githubPullRequest';
export const TEAM = 'githubTeam';

/** Two organizations can have a repository with this identifier: it has no owner. */
export const REPOSITORY_BY_NAME = {
  kind: 'repository',
  identifier: '.name',
  title: '.name',
  blueprint: `"${REPOSITORY}"`,
  properties: { description: '.description' },
} satisfies ResourceParts;
export const PULL_BY_NUMBER = {
  kind: 'pull-request',
  identifier: '"\\(.repository.name)-\\(.number)"',
  title: '.title',
  blueprint: `"${PULL_REQUEST}"`,
  properties: { state: '.state' },
} satisfies ResourceParts;

/** A place where the code under test waits until the test opens it, or until its signal ends. */
export interface Gate {
  /** Resolves when somebody waits here. */
  readonly reached: Promise<void>;
  readonly pass: (signal?: AbortSignal) => Promise<void>;
  readonly open: () => void;
}

export function gate(): Gate {
  let open = () => {};
  let arrive = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  return {
    reached,
    open,
    pass: (signal) =>
      new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          reject(signal?.reason as Error);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
        void opened.then(resolve);
        arrive();
      }),
  };
}

export interface PageRead {
  readonly externalId: string;
  readonly kind: string;
}

/** The adapter of GitHub, with what it was asked for and with places to act or to fail. */
export interface WatchedSource {
  readonly adapter: SourceAdapter;
  /** The objects that were read alone, in order. */
  readonly read: ObjectRef[];
  /** The pages of lists that were read, in order. */
  readonly pages: PageRead[];
  /** Before an object is read alone. */
  onRead: ((ref: ObjectRef, signal: AbortSignal) => unknown) | undefined;
  /** After a page was read and before the sync has it. It can give other objects. */
  onPage:
    ((page: PageRead & Pick<ObjectPage, 'objects'>, signal: AbortSignal) => unknown) | undefined;
}

function watch(adapter: SourceAdapter): WatchedSource {
  const watched: WatchedSource = {
    read: [],
    pages: [],
    onRead: undefined,
    onPage: undefined,
    adapter: {
      ...adapter,
      readOne: async (installation, ref, options) => {
        watched.read.push(ref);
        await watched.onRead?.(ref, options.signal);
        return adapter.readOne(installation, ref, options);
      },
      readAll: async function* (installation, kind, options) {
        for await (const page of adapter.readAll(installation, kind, options)) {
          const at = { externalId: installation.externalId, kind };
          watched.pages.push(at);
          const objects = await watched.onPage?.({ ...at, objects: page.objects }, options.signal);
          yield Array.isArray(objects) ? { ...page, objects } : page;
        }
      },
    },
  };
  return watched;
}

export interface ConnectOptions {
  readonly state?: IntegrationState;
  /** The default one of GitHub when absent. */
  readonly mapping?: unknown;
}

interface IntegrationRow {
  readonly state: IntegrationState;
  readonly version: number;
  readonly mapping: unknown;
}

interface ChangeEvent {
  readonly action: string;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly resource_identifier: string;
}

type BlueprintInput = Parameters<BlueprintService['create']>[1];

export type LiveWorld = Awaited<ReturnType<typeof openLiveWorld>>;
export type LiveTenant = Awaited<ReturnType<LiveWorld['newTenant']>>;
export type LiveIntegration = Awaited<ReturnType<LiveTenant['connect']>>;

export async function openLiveWorld() {
  const db = await openQueueDatabase();
  const stub = await startGithubStub();
  const entities = createEntityService({ pool: db.app, authz });
  const blueprints = createBlueprintService({ pool: db.app, authz });
  const evaluator = createEvaluator();
  let sequence = 0;

  /** Another one for each test, so nobody else reads with it. */
  const newSource = (options: Pick<GithubClientOptions, 'now' | 'sleep'> = {}): WatchedSource =>
    watch(
      createGithubAdapter({
        client: createGithubClient({
          config: credentialsOf(stub),
          baseUrls: { api: stub.url, web: stub.url },
          sleep: () => Promise.resolve(),
          ...options,
        }),
      }),
    );

  /** Stores an event as the webhook does. Returns its id. */
  async function receive(
    event: StubEvent,
    { at = new Date() }: { readonly at?: Date } = {},
  ): Promise<string> {
    const kept = readGithubEvent(event.event, JSON.parse(event.body));
    if (kept === null) throw new Error('the webhook does not keep this event');
    const id = randomUUID();
    await db.app.query(
      `insert into integration_event (id, delivery_id, kind, external_id, type, action, object,
         received_at, not_before)
       values ($1, $2, 'github', $3, $4, $5, $6, $7, $7)`,
      [id, randomUUID(), kept.externalId, kept.type, kept.action, JSON.stringify(kept.object), at],
    );
    return id;
  }

  async function connectGithub(
    tenantId: string,
    installation: StubInstallation,
    { state = 'active', mapping = GITHUB_DEFAULTS.mapping }: ConnectOptions,
  ) {
    const integrationId = randomUUID();
    const externalId = String(installation.id);
    const accountName = installation.account.login;
    await db.owner.query(
      `insert into integration (id, tenant_id, kind, title, external_id, account_name, mapping,
         state, version, created_at, created_by_type, created_by_id, updated_at, updated_by_type,
         updated_by_id)
       values ($1, $2, 'github', 'GitHub', $3, $4, $5, $6, 1, now(), 'user', 'admin-1', now(),
         'user', 'admin-1')`,
      [integrationId, tenantId, externalId, accountName, JSON.stringify(mapping), state],
    );
    const target = { tenantId, integrationId, externalId };

    async function row(): Promise<IntegrationRow> {
      const { rows } = await db.owner.query<IntegrationRow>(
        'select state, version, mapping from integration where id = $1',
        [integrationId],
      );
      const [found] = rows;
      if (found === undefined) throw new Error('the integration does not exist');
      return found;
    }

    return {
      ...target,
      installation,
      account: installation.account,
      actor: { type: 'integration', id: integrationId },
      row,

      /** As the worker loads it. */
      async load() {
        const stored = await row();
        return {
          id: integrationId,
          tenantId,
          externalId,
          accountName,
          state: stored.state,
          mapping: parseMapping(stored.mapping, { kinds: ['repository', 'pull-request', 'team'] }),
        };
      },

      /** An administrator saves another mapping. */
      async remap(...resources: readonly ResourceParts[]): Promise<void> {
        await db.owner.query(
          'update integration set mapping = $2, version = version + 1 where id = $1',
          [integrationId, JSON.stringify(mappingInput(...resources))],
        );
      },

      runs: () => db.runsOf(target),
      /** A full sync that waits. Returns its id. */
      async queueRun({ acceptDeletions = false } = {}): Promise<string> {
        const id = await db.run(target, { createdAt: new Date() });
        await db.owner.query('update integration_run set accept_deletions = $2 where id = $1', [
          id,
          acceptDeletions,
        ]);
        return id;
      },
    };
  }

  async function newTenant() {
    const tenantId = randomTenantId();
    const admin = {
      tenantId,
      actor: { type: 'user', id: 'admin-1' },
      principal: ADMIN_PRINCIPAL,
    };
    await bootstrapSystemBlueprints({ pool: db.app, authz }, tenantId);
    for (const blueprint of GITHUB_DEFAULTS.blueprints) {
      await blueprints.create(admin, blueprint as unknown as BlueprintInput);
    }

    return {
      tenantId,

      /** A new organization of GitHub, with an integration of this tenant. */
      connect(options: ConnectOptions = {}) {
        sequence += 1;
        const installation = stub.addOrganization(`harbor-${String(sequence)}-example`);
        return connectGithub(tenantId, installation, options);
      },

      find: (blueprint: string, identifier: string) =>
        entities.get(admin, { blueprint, identifier }).catch((error: unknown) => {
          if ((error as { code?: unknown }).code === 'CATALOG_NOT_FOUND') return undefined;
          throw error;
        }),

      async identifiers(blueprint: string): Promise<string[]> {
        const { items } = await entities.list(admin, { blueprint, pageSize: 100 });
        return items.map(({ identifier }) => identifier).sort();
      },

      /** The history of its entities, oldest first. */
      async events(): Promise<ChangeEvent[]> {
        const { rows } = await db.owner.query<ChangeEvent>(
          `select action, actor_type, actor_id, resource_identifier from catalog_change_event
            where tenant_id = $1 and resource_kind = 'entity' order by seq`,
          [tenantId],
        );
        return rows;
      },
    };
  }

  return {
    db,
    stub,
    entities,
    evaluator,
    newSource,
    newTenant,
    receive,
    async close() {
      await evaluator.close();
      await stub.close();
      await db.close();
    },
  };
}

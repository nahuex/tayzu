/**
 * Tenants with their catalog and their integrations, for the tests of the full sync (004 design
 * D5, D8): the real database and Cerbos, the real mapping, and a source in memory.
 */
import { randomUUID } from 'node:crypto';

import {
  createBlueprintService,
  createEntityService,
  type BlueprintService,
  type EntityService,
} from '@tayzu/catalog';
import { runMigrations } from '@tayzu/db';

import {
  ADMIN_PRINCIPAL,
  authz,
} from '../../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  randomTenantId,
} from '../../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import { bootstrapSystemBlueprints } from '../../../../catalog/src/service/system-blueprints.js';
import { KINDS, mappingInput, type ResourceParts } from '../../mapping/__fixtures__/mapping.js';
import { createEvaluator, type Evaluator } from '../../mapping/evaluator.js';
import { parseMapping } from '../../mapping/parse.js';
import { runFullSync, type RunReport } from '../full-sync.js';
import { MemorySource } from './memory-source.js';

export const TEAM = 'platform';

/** The resources of most tests: a repository is a `service`, and a pull request points at one. */
export const REPOSITORIES = {
  kind: 'repository',
  blueprint: '"service"',
  title: '.title',
  properties: { stars: '.stars | tonumber', language: '.language', tags: '.tags' },
} satisfies ResourceParts;
export const PULL_REQUESTS = {
  kind: 'pull-request',
  blueprint: '"pull_request"',
  title: '.title',
  relations: { service: '.repository' },
} satisfies ResourceParts;

export function repository(name: string, parts: Record<string, unknown> = {}) {
  return { name, title: name, stars: 1, language: 'go', tags: ['core'], ...parts };
}

export function repositories(count: number) {
  return Array.from({ length: count }, (_, index) => repository(`repo-${String(index)}`));
}

export function pullRequest(name: string, repositoryName: string | null) {
  return { name, title: name, repository: repositoryName };
}

export interface EntityParts {
  readonly title?: string;
  readonly icon?: string;
  readonly properties?: Record<string, unknown>;
  readonly relations?: Record<string, unknown>;
}

interface ChangeEvent {
  readonly action: string;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly resource_identifier: string;
}

export interface SyncOptions {
  readonly acceptDeletions?: boolean;
  readonly mayContinue?: () => boolean;
  /** It goes back to the queue when the source says when to come back. */
  readonly mayWait?: boolean;
  /** True when its time is over. */
  readonly deadline?: () => boolean;
  /** Of what waits for a target, in the whole run. The default of the sync when absent. */
  readonly maxWaitingBytes?: number;
  readonly signal?: AbortSignal;
  readonly entities?: EntityService;
  readonly evaluator?: Evaluator;
}

const NO_COUNTS = { created: 0, updated: 0, unchanged: 0, deleted: 0, failed: 0 };

/** The counts of a kind, with a zero for each one that is not in `expected`. */
export function counts(expected: Partial<typeof NO_COUNTS>) {
  return { ...NO_COUNTS, ...expected };
}

export function countsOf(report: RunReport, kind: string) {
  const found = report.counts[kind];
  if (!found) return NO_COUNTS;
  const { created, updated, unchanged, deleted, failed } = found;
  return { created, updated, unchanged, deleted, failed };
}

function title(en: string) {
  return { title: { en } };
}

type BlueprintInput = Parameters<BlueprintService['create']>[1];

const BLUEPRINTS: readonly Omit<BlueprintInput, 'title'>[] = [
  {
    identifier: 'service',
    schema: {
      properties: {
        stars: { type: 'number', ...title('Stars') },
        language: { type: 'string', ...title('Language') },
        tags: { type: 'array', ...title('Tags'), items: { type: 'string' } },
        notes: { type: 'string', ...title('Notes') },
        locked: { type: 'boolean', ...title('Locked') },
      },
      required: [],
    },
    relations: {
      ownerTeam: { ...title('Owner team'), target: '_team' },
      dependsOn: { ...title('Depends on'), target: 'service' },
    },
  },
  {
    identifier: 'pull_request',
    schema: { properties: {}, required: [] },
    relations: { service: { ...title('Service'), target: 'service' } },
  },
  {
    identifier: 'deployment',
    schema: { properties: {}, required: [] },
    relations: { service: { ...title('Service'), target: 'service' } },
  },
  {
    identifier: 'half',
    schema: { properties: {}, required: [] },
    relations: { other: { ...title('Other half'), target: 'half', required: true } },
  },
];

export function openSyncWorld() {
  const pool = connect(databaseUrl()).$client;
  const owner = connectAsOwner(databaseUrl()).$client;
  // As the worker has it (056 design D2).
  const entities = createEntityService({ pool, authz, deadlockIsConflict: true });
  const blueprints = createBlueprintService({ pool, authz });
  const evaluator = createEvaluator();

  /** An integration of `tenantId`, with a source of its own. */
  async function connectSource(tenantId: string, resources: readonly ResourceParts[]) {
    const id = randomUUID();
    const externalId = `installation-${randomUUID()}`;
    await owner.query(
      `insert into integration (id, tenant_id, kind, title, external_id, account_name, mapping,
         state, version, created_at, created_by_type, created_by_id, updated_at, updated_by_type,
         updated_by_id)
       values ($1, $2, 'github', 'GitHub', $3, 'acme', $4, 'active', 1, now(), 'user', 'admin-1',
         now(), 'user', 'admin-1')`,
      [id, tenantId, externalId, JSON.stringify(mappingInput(...resources))],
    );
    const parse = (parts: readonly ResourceParts[]) =>
      parseMapping(mappingInput(...parts), { kinds: KINDS });
    let mapping = parse(resources);
    const source = new MemorySource(KINDS);

    return {
      id,
      actor: { type: 'integration', id },
      source,

      sync(options: SyncOptions = {}): Promise<RunReport> {
        source.startRun();
        const { mayContinue = () => true } = options;
        return runFullSync({
          integration: { id, tenantId, externalId, accountName: 'acme', mapping },
          adapter: source.adapter,
          evaluator: options.evaluator ?? evaluator,
          entities: options.entities ?? entities,
          pool,
          acceptDeletions: options.acceptDeletions ?? false,
          mayContinue: () => Promise.resolve(mayContinue()),
          mayWait: options.mayWait ?? false,
          deadline: options.deadline ?? (() => false),
          ...(options.maxWaitingBytes !== undefined && {
            maxWaitingBytes: options.maxWaitingBytes,
          }),
          signal: options.signal ?? new AbortController().signal,
        });
      },

      /** An administrator changes its mapping. */
      remap(...parts: readonly ResourceParts[]): void {
        mapping = parse(parts);
      },

      /** Whether it says that it created the entity, or `undefined` when it never wrote it. */
      async saysItCreated(blueprint: string, identifier: string): Promise<boolean | undefined> {
        const { rows } = await owner.query<{ created: boolean }>(
          `select w.created
             from integration_entity w
             join catalog_entity e on e.tenant_id = w.tenant_id and e.id = w.entity_id
             join catalog_blueprint b on b.tenant_id = e.tenant_id and b.id = e.blueprint_id
            where w.tenant_id = $1 and w.integration_id = $2
              and b.identifier = $3 and e.identifier = $4`,
          [tenantId, id, blueprint, identifier],
        );
        return rows[0]?.created;
      },

      /** What a live event leaves when it writes every entity again (design D6). */
      async seeEverythingNow(): Promise<void> {
        await owner.query(
          'update integration_entity set last_seen_at = clock_timestamp() where integration_id = $1',
          [id],
        );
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
    await bootstrapSystemBlueprints({ pool, authz }, tenantId);
    await entities.create(
      { ...admin, actor: { type: 'system', id: 'seed' } },
      { blueprint: '_team', identifier: TEAM, title: TEAM },
    );
    for (const blueprint of BLUEPRINTS) {
      await blueprints.create(admin, { ...title(blueprint.identifier), ...blueprint });
    }

    const find = (blueprint: string, identifier: string) =>
      entities.get(admin, { blueprint, identifier }).catch((error: unknown) => {
        if ((error as { code?: unknown }).code === 'CATALOG_NOT_FOUND') return undefined;
        throw error;
      });

    return {
      tenantId,
      person: admin.actor,
      find,
      connect: (...resources: readonly ResourceParts[]) => connectSource(tenantId, resources),

      /** A person creates the entity, or changes only `parts` of it. */
      async edit(blueprint: string, identifier: string, parts: EntityParts = {}) {
        const current = await find(blueprint, identifier);
        const icon = parts.icon ?? current?.icon;
        return entities.upsert(admin, {
          blueprint,
          identifier,
          title: parts.title ?? current?.title ?? identifier,
          ...(icon !== undefined && { icon }),
          spec: { properties: parts.properties, relations: parts.relations },
          mode: 'merge',
        });
      },

      remove: (blueprint: string, identifier: string) =>
        entities.delete(admin, { blueprint, identifier }),

      async identifiers(blueprint: string): Promise<string[]> {
        const { items } = await entities.list(admin, { blueprint, pageSize: 100 });
        return items.map(({ identifier }) => identifier).sort();
      },

      /** The history of its entities, oldest first. */
      async events(): Promise<ChangeEvent[]> {
        const { rows } = await owner.query<ChangeEvent>(
          `select action, actor_type, actor_id, resource_identifier from catalog_change_event
            where tenant_id = $1 and resource_kind = 'entity' order by seq`,
          [tenantId],
        );
        return rows;
      },
    };
  }

  return {
    pool,
    entities,
    evaluator,
    newTenant,
    prepare: () => runMigrations(owner),
    async close() {
      await evaluator.close();
      await endQuietly(pool);
      await endQuietly(owner);
    },
  };
}

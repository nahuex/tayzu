/**
 * A private, migrated database for one test file of the queue (004 tasks 4.1 to 4.4).
 *
 * The worker takes work across all tenants, so in the shared database a `takeRun` could
 * take, fail or clean the rows of another test file, and a random tenant would not help.
 * The harness reads `DATABASE_URL` when a pool is first asked for, so a fresh copy of it,
 * with that variable pointing at the new database, gives its usual pools and roles there.
 */
import { randomUUID } from 'node:crypto';

import { vi } from 'vitest';

import type * as Harness from '../../../../db/src/harness.js';

export type Pool = Harness.TestDatabase['pool'];

const MINUTE = 60_000;
export const minutes = (count: number): number => count * MINUTE;
export const hours = (count: number): number => count * 60 * MINUTE;
export const days = (count: number): number => count * 24 * 60 * MINUTE;
export const after = (from: Date, ms: number): Date => new Date(from.getTime() + ms);
export const before = (from: Date, ms: number): Date => new Date(from.getTime() - ms);

/** A clock that only moves when the test moves it. */
export interface Clock {
  at: Date;
  readonly now: () => Date;
}

export function clockAt(at: Date): Clock {
  const clock: Clock = { at, now: () => clock.at };
  return clock;
}

export interface SeededIntegration {
  readonly tenantId: string;
  readonly integrationId: string;
  readonly externalId: string;
}

export type IntegrationState = 'active' | 'suspended' | 'needs_attention';

export interface RunSeed {
  readonly state?: 'queued' | 'running' | 'succeeded' | 'with_problems' | 'failed' | 'aborted';
  readonly createdAt: Date;
  /** `createdAt` when absent. */
  readonly notBefore?: Date;
  readonly finishedAt?: Date;
}

export interface RunRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly integration_id: string;
  readonly type: string;
  readonly state: string;
  readonly accept_deletions: boolean;
  readonly attempts: number;
  readonly lease_id: string | null;
  readonly lease_until: Date | null;
  readonly not_before: Date;
  readonly requested_by_type: string;
  readonly requested_by_id: string;
  readonly created_at: Date;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
  readonly counts: unknown;
  readonly problems: unknown;
  readonly reason: string | null;
}

export interface EventRow {
  readonly id: string;
  readonly attempts: number;
  readonly not_before: Date;
  readonly processed_at: Date | null;
}

export interface QueueDatabase {
  /** Two pools as `tayzu_integrations`: the workers of two processes. */
  readonly workers: readonly [Pool, Pool];
  /** As `tayzu_app`, under row-level security. */
  readonly app: Pool;
  /** Past row-level security: it seeds and reads back. */
  readonly owner: Pool;
  /** Another pool as `tayzu_integrations`, with a name in `pg_stat_activity`. */
  workerPoolNamed(applicationName: string): Promise<Pool>;
  /** Leaves no integration, run, event or deletion marker. */
  empty(): Promise<void>;
  integration(options?: {
    readonly tenantId?: string;
    readonly state?: IntegrationState;
  }): Promise<SeededIntegration>;
  deleteIntegration(target: SeededIntegration): Promise<void>;
  setIntegrationState(target: SeededIntegration, state: IntegrationState): Promise<void>;
  /** The marker of an organization that is being deleted, or whose deletion was cancelled. */
  deletionMarker(tenantId: string, state: 'pending' | 'cancelled'): Promise<void>;
  /** Returns the id of the run. */
  run(target: SeededIntegration, seed: RunSeed): Promise<string>;
  runRow(id: string): Promise<RunRow | undefined>;
  runsOf(target: SeededIntegration): Promise<RunRow[]>;
  /** Returns the id of the event. */
  event(
    externalId: string,
    seed: { readonly receivedAt: Date; readonly processedAt?: Date },
  ): Promise<string>;
  eventRow(id: string): Promise<EventRow | undefined>;
  close(): Promise<void>;
}

/** A copy of the harness with no pool yet, whose pools go to `url`. */
async function harnessOn<T>(url: string, use: (harness: typeof Harness) => Promise<T>): Promise<T> {
  const previous = process.env.DATABASE_URL;
  vi.resetModules();
  process.env.DATABASE_URL = url;
  try {
    return await use(await import('../../../../db/src/harness.js'));
  } finally {
    process.env.DATABASE_URL = previous;
  }
}

function urlOf(base: string, database: string, applicationName?: string): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  url.searchParams.delete('database');
  url.searchParams.delete('dbname');
  if (applicationName !== undefined) url.searchParams.set('application_name', applicationName);
  return url.href;
}

/** A test ends connections on purpose, and so does dropping the database. */
function ignoreLostConnections(pool: Pool): void {
  pool.on('error', () => {
    // Expected. A query on that connection still fails in its test.
  });
}

export async function openQueueDatabase(): Promise<QueueDatabase> {
  const base = process.env.DATABASE_URL;
  if (base === undefined || base.trim() === '') throw new Error('DATABASE_URL is not set.');

  // Only letters, digits and underscores: `create database` takes no bind parameter.
  const name = `tayzu_queue_${randomUUID().replaceAll('-', '')}`;
  const admin = await harnessOn(base, (harness) => harness.getOwnerPool());
  await admin.query(`create database ${name}`);

  const extra: Pool[] = [];
  const workerPoolNamed = async (applicationName: string): Promise<Pool> => {
    const { pool } = await harnessOn(urlOf(base, name, applicationName), (harness) =>
      harness.getIntegrationsTestDatabase(),
    );
    ignoreLostConnections(pool);
    extra.push(pool);
    return pool;
  };

  const { first, app, owner } = await harnessOn(urlOf(base, name), async (harness) => ({
    first: (await harness.getIntegrationsTestDatabase()).pool,
    app: (await harness.getTestDatabase()).pool,
    owner: await harness.getOwnerPool(),
  }));
  for (const pool of [first, app, owner]) ignoreLostConnections(pool);
  const second = await workerPoolNamed('queue-second-worker');

  return {
    workers: [first, second],
    app,
    owner,
    workerPoolNamed,

    async empty() {
      await owner.query('delete from integration_event');
      await owner.query('delete from integration');
      await owner.query('delete from tenant_deletion_marker');
    },

    async integration({ tenantId = `t-${randomUUID()}`, state = 'active' } = {}) {
      const integrationId = randomUUID();
      const externalId = `installation-${randomUUID()}`;
      await owner.query(
        `insert into integration (id, tenant_id, kind, title, external_id, account_name, mapping,
           state, version, created_at, created_by_type, created_by_id, updated_at, updated_by_type,
           updated_by_id)
         values ($1, $2, 'github', 'GitHub', $3, 'acme', '{}', $4, 1, now(), 'user', 'u-1', now(),
           'user', 'u-1')`,
        [integrationId, tenantId, externalId, state],
      );
      return { tenantId, integrationId, externalId };
    },

    async deleteIntegration({ integrationId }) {
      await owner.query('delete from integration where id = $1', [integrationId]);
    },

    async setIntegrationState({ integrationId }, state) {
      await owner.query('update integration set state = $2 where id = $1', [integrationId, state]);
    },

    async deletionMarker(tenantId, state) {
      await owner.query(
        `insert into tenant_deletion_marker (tenant_id, purge_after, requested_by, state)
         values ($1, now() + interval '8 days', 'u-1', $2)`,
        [tenantId, state],
      );
    },

    async run({ tenantId, integrationId }, seed) {
      const id = randomUUID();
      await owner.query(
        `insert into integration_run (id, tenant_id, integration_id, type, state, not_before,
           requested_by_type, requested_by_id, created_at, finished_at)
         values ($1, $2, $3, 'full', $4, $5, 'user', 'u-1', $6, $7)`,
        [
          id,
          tenantId,
          integrationId,
          seed.state ?? 'queued',
          seed.notBefore ?? seed.createdAt,
          seed.createdAt,
          seed.finishedAt ?? null,
        ],
      );
      return id;
    },

    async runRow(id) {
      const { rows } = await owner.query<RunRow>('select * from integration_run where id = $1', [
        id,
      ]);
      return rows[0];
    },

    async runsOf({ integrationId }) {
      const { rows } = await owner.query<RunRow>(
        'select * from integration_run where integration_id = $1 order by created_at',
        [integrationId],
      );
      return rows;
    },

    async event(externalId, { receivedAt, processedAt }) {
      const id = randomUUID();
      await owner.query(
        `insert into integration_event (id, delivery_id, kind, external_id, type, action, object,
           received_at, not_before, processed_at)
         values ($1, $2, 'github', $3, 'pull_request', 'opened', '{"number":7}', $4, $4, $5)`,
        [id, randomUUID(), externalId, receivedAt, processedAt ?? null],
      );
      return id;
    },

    async eventRow(id) {
      const { rows } = await owner.query<EventRow>(
        'select id, attempts, not_before, processed_at from integration_event where id = $1',
        [id],
      );
      return rows[0];
    },

    async close() {
      // First, so a connection that a failed test kept does not leave the database behind.
      await admin.query(`drop database if exists ${name} with (force)`);
      await Promise.all([first, app, owner, ...extra].map((pool) => pool.end()));
      await admin.end();
    },
  };
}

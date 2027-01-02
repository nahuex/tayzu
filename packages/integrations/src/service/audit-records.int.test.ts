/**
 * Task 2.3 of 015-platform-admin-audit-log (design D1, D2, D3; spec `audit-log`, "Each change of the
 * configuration leaves a record"): what the operations of the integrations add to `audit_event`.
 *
 * > **A change that fails**: WHEN a change is refused, or its transaction fails THEN there is no
 * > record
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  codeOf,
  openIntegrationWorld,
  person,
  type Caller,
  type Integrations,
  type IntegrationWorld,
} from './__fixtures__/integration-world.js';
import { observedPool } from '../../../catalog/src/service/__fixtures__/entities-query-helpers.js';
import { getIntegrationsTestDatabase } from '../../../db/src/harness.js';
import { GITHUB_DEFAULTS } from '../adapters/github/defaults.js';
import { mappingInput } from '../mapping/__fixtures__/mapping.js';
import { createQueue } from '../queue/queue.js';

type Json = Record<string, unknown>;

interface AuditRow {
  readonly actor_type: string;
  readonly actor_id: string;
  readonly action: string;
  readonly resource_kind: string;
  readonly resource_id: string;
  readonly resource_name: string | null;
  readonly blueprint_identifier: string | null;
  readonly changed_fields: readonly string[];
  readonly before: Json | null;
  readonly after: Json | null;
}

/** What a row says of the change, without when and who. */
const recordOf = (row: AuditRow) => ({
  action: row.action,
  kind: row.resource_kind,
  id: row.resource_id,
  name: row.resource_name,
  blueprint: row.blueprint_identifier,
  changed: row.changed_fields,
  before: row.before,
  after: row.after,
});

/** The account of `seedIntegration`. */
const ACCOUNT = 'seeded-account';
const MAPPING = mappingInput();
const OTHER_MAPPING = mappingInput({ title: '.full_name' });
const ALL = ['accountName', 'kind', 'mapping', 'title'];
const STOPPED = ['suspended', 'needs_attention'] as const;

let world: IntegrationWorld;

beforeAll(async () => {
  world = await openIntegrationWorld();
  await world.prepare();
}, 60_000);
afterEach(async () => {
  await world.reset();
});
afterAll(async () => {
  await world.close();
}, 60_000);

async function rowsOf({ tenantId }: Caller): Promise<readonly AuditRow[]> {
  const { rows } = await world.owner.query<AuditRow>(
    'select * from audit_event where tenant_id = $1 order by seq',
    [tenantId],
  );
  return rows;
}
const recordsOf = async (by: Caller) => (await rowsOf(by)).map(recordOf);

interface Connected {
  readonly admin: Caller;
  readonly tenantId: string;
  readonly integration: string;
}

/** An administrator with an integration that has `MAPPING`. */
async function connected(): Promise<Connected> {
  const admin = person(world.newTenant());
  const { tenantId } = admin;
  const integration = await world.seedIntegration(tenantId, { mapping: MAPPING });
  return { admin, tenantId, integration };
}

/** The record of another integration of the tenant, to know that the records are written. */
async function withRecord({ admin, tenantId }: Connected): Promise<readonly AuditRow[]> {
  const integration = await world.seedIntegration(tenantId, { mapping: MAPPING });
  await world.integrations.updateMapping(admin, {
    integration,
    mapping: OTHER_MAPPING,
    expectedVersion: 1,
  });
  const rows = await rowsOf(admin);
  expect(rows).toHaveLength(1);
  return rows;
}

const setState = (integration: string, state: string) =>
  world.owner.query('update integration set state = $2 where id = $1', [integration, state]);

const common = (integration: string) => ({
  kind: 'integration',
  id: integration,
  name: ACCOUNT,
  blueprint: null,
});

describe('Each change of an integration (015 task 2.3; design D1, D3)', () => {
  it('it is connected, with nothing of the connection', async () => {
    const admin = person(world.newTenant());
    const installation = world.organization();
    const back = await world.authorize(admin, installation);

    const { id } = await world.integrations.finishConnection(admin, back);

    const accountName = installation.account.login;
    const rows = await rowsOf(admin);
    expect(rows.map(recordOf)).toEqual([
      {
        ...common(id),
        action: 'created',
        name: accountName,
        changed: ALL,
        before: null,
        after: { kind: 'github', title: 'GitHub', accountName, mapping: GITHUB_DEFAULTS.mapping },
      },
    ]);
    expect(rows).toMatchObject([{ actor_type: 'user', actor_id: admin.actor.id }]);
    const text = JSON.stringify(rows);
    expect(world.seen.userTokens).not.toEqual([]);
    for (const hidden of [
      back.code,
      back.state,
      back.installationId,
      String(installation.id),
      ...world.seen.userTokens,
    ]) {
      expect(hidden).not.toBe('');
      expect(text).not.toContain(hidden);
    }
  });

  it('its mapping changes, and the same one again adds nothing', async () => {
    const { admin, integration } = await connected();
    const change = { integration, mapping: OTHER_MAPPING };

    await world.integrations.updateMapping(admin, { ...change, expectedVersion: 1 });
    expect(
      await world.integrations.updateMapping(admin, { ...change, expectedVersion: 2 }),
    ).toMatchObject({ version: 3 });

    expect(await recordsOf(admin)).toEqual([
      {
        ...common(integration),
        action: 'updated',
        changed: ['mapping'],
        before: { mapping: MAPPING },
        after: { mapping: OTHER_MAPPING },
      },
    ]);
  });

  it('its deletions are accepted, in a new run or in the one that waits', async () => {
    const first = await connected();
    const second = await connected();
    await world.integrations.sync(second.admin, { integration: second.integration });
    expect(await rowsOf(second.admin)).toEqual([]);

    for (const { admin, integration } of [first, second]) {
      await world.integrations.acceptDeletions(admin, { integration });

      const rows = await rowsOf(admin);
      expect(rows.map(recordOf)).toMatchObject([
        {
          ...common(integration),
          action: 'updated',
          changed: ['deletionsAccepted'],
          after: { deletionsAccepted: true },
        },
      ]);
      expect(rows[0]?.actor_id).toBe(admin.actor.id);
    }
  });

  it.each(STOPPED)('a sync makes one that is %s active again', async (state) => {
    const { admin, integration } = await connected();
    await setState(integration, state);

    await world.integrations.sync(admin, { integration });
    // It is active now.
    await world.integrations.sync(admin, { integration });

    expect(await recordsOf(admin)).toEqual([
      {
        ...common(integration),
        action: 'updated',
        changed: ['state'],
        before: { state },
        after: { state: 'active' },
      },
    ]);
  });

  it.each(STOPPED)('one that is %s and its deletions have one record', async (state) => {
    const { admin, integration } = await connected();
    await setState(integration, state);

    await world.integrations.acceptDeletions(admin, { integration });

    const records = await recordsOf(admin);
    expect(records).toMatchObject([
      {
        ...common(integration),
        action: 'updated',
        changed: ['deletionsAccepted', 'state'],
        before: { state },
      },
    ]);
    expect(records[0]?.after).toEqual({ state: 'active', deletionsAccepted: true });
  });

  it('with a run under way, one that was suspended is active, and nothing was accepted', async () => {
    const { admin, tenantId, integration } = await connected();
    await world.seedRun(tenantId, integration, { state: 'running', ageSeconds: 10 });
    await setState(integration, 'suspended');

    expect(await world.integrations.acceptDeletions(admin, { integration })).toMatchObject({
      state: 'running',
      acceptDeletions: false,
    });

    const records = await recordsOf(admin);
    expect(records).toMatchObject([{ changed: ['state'], before: { state: 'suspended' } }]);
    expect(records[0]?.after).toMatchObject({ state: 'active' });
    expect(records[0]?.after).not.toMatchObject({ deletionsAccepted: true });
  });

  it('it is disconnected', async () => {
    const { admin, integration } = await connected();

    await world.integrations.disconnect(admin, { integration });

    expect(await recordsOf(admin)).toEqual([
      {
        ...common(integration),
        action: 'deleted',
        changed: ALL,
        before: { kind: 'github', title: 'GitHub', accountName: ACCOUNT, mapping: MAPPING },
        after: null,
      },
    ]);
  });
});

describe('What leaves no record (015 task 2.3; design D2)', () => {
  it('a sync of one that is active', async () => {
    const tenant = await connected();
    const rows = await withRecord(tenant);
    const { admin, integration } = tenant;

    expect(await world.integrations.sync(admin, { integration })).toMatchObject({
      state: 'queued',
    });

    expect(await rowsOf(admin)).toEqual(rows);
  });

  it('accepting the deletions while a run is under way', async () => {
    const tenant = await connected();
    const rows = await withRecord(tenant);
    const { admin, tenantId, integration } = tenant;
    await world.seedRun(tenantId, integration, { state: 'running', ageSeconds: 10 });

    expect(await world.integrations.acceptDeletions(admin, { integration })).toMatchObject({
      state: 'running',
    });

    expect(await rowsOf(admin)).toEqual(rows);
  });

  it.each(['active', 'suspended'])('a sync over its limit of one that is %s', async (state) => {
    const tenant = await connected();
    const rows = await withRecord(tenant);
    const { admin, tenantId, integration } = tenant;
    await world.seedRun(tenantId, integration, { ageSeconds: 20 });
    await setState(integration, state);

    for (const operation of ['sync', 'acceptDeletions'] as const) {
      expect(await codeOf(world.integrations[operation](admin, { integration }))).toBe(
        'CATALOG_LIMIT_EXCEEDED',
      );
    }

    expect(await world.integrations.get(admin, { integration })).toMatchObject({ state });
    expect(await rowsOf(admin)).toEqual(rows);
  });

  it('the state that the worker gives to it', async () => {
    const tenant = await connected();
    const rows = await withRecord(tenant);
    const { admin, tenantId, integration } = tenant;
    const { pool } = await getIntegrationsTestDatabase();
    try {
      const queue = createQueue({ pool });
      for (const state of [...STOPPED, 'active'] as const) {
        await queue.setState({ tenantId, integrationId: integration }, state);
        expect(await world.integrations.get(admin, { integration })).toMatchObject({ state });
      }
    } finally {
      await pool.end();
    }

    expect(await rowsOf(admin)).toEqual(rows);
  });

  it('what is refused: nobody allows it, another version, or it is not valid', async () => {
    const tenant = await connected();
    const rows = await withRecord(tenant);
    const { admin, tenantId, integration } = tenant;
    const member = person(tenantId, 'member');
    const taken = world.organization();
    await world.connect(person(world.newTenant()), taken);
    const change = { integration, mapping: OTHER_MAPPING, expectedVersion: 1 };
    const back = await world.authorize(admin, world.organization());
    const { integrations } = world;

    const calls: readonly [string, () => Promise<unknown>][] = [
      ['AUTH_FORBIDDEN', () => integrations.updateMapping(member, change)],
      ['AUTH_FORBIDDEN', () => integrations.acceptDeletions(member, { integration })],
      ['AUTH_FORBIDDEN', () => integrations.disconnect(member, { integration })],
      [
        'CATALOG_VERSION_CONFLICT',
        () => integrations.updateMapping(admin, { ...change, expectedVersion: 7 }),
      ],
      [
        'CATALOG_VALIDATION_FAILED',
        () => integrations.updateMapping(admin, { ...change, mapping: {} }),
      ],
      [
        'INTEGRATION_CONNECTION_REFUSED',
        () => integrations.finishConnection(admin, { ...back, state: 'another' }),
      ],
      ['INTEGRATION_CONNECTION_REFUSED', () => world.connect(admin, taken)],
      [
        'CATALOG_NOT_FOUND',
        () => integrations.disconnect(person(world.newTenant()), { integration }),
      ],
    ];
    for (const [code, call] of calls) expect(await codeOf(call())).toBe(code);

    expect(await rowsOf(admin)).toEqual(rows);
  });

  const writes: readonly [string, (from: Integrations, tenant: Connected) => Promise<unknown>][] = [
    [
      'a connection',
      async (from, { admin }) =>
        from.finishConnection(admin, await world.authorize(admin, world.organization())),
    ],
    [
      'a mapping',
      (from, { admin, integration }) =>
        from.updateMapping(admin, { integration, mapping: OTHER_MAPPING, expectedVersion: 1 }),
    ],
    [
      'a sync that makes it active',
      async (from, { admin, integration }) => {
        await setState(integration, 'suspended');
        return from.sync(admin, { integration });
      },
    ],
    [
      'deletions that are accepted',
      (from, { admin, integration }) => from.acceptDeletions(admin, { integration }),
    ],
    [
      'an integration that is disconnected',
      (from, { admin, integration }) => from.disconnect(admin, { integration }),
    ],
  ];
  it.each(writes)('%s whose transaction fails at the end', async (_what, write) => {
    const tenant = await connected();
    const isWrite = /\binsert\s+into\b|\bdelete\s+from\b|^\s*update\b/i;
    let last: string | undefined;
    const { pool } = observedPool(world.pool, {
      statement: ({ text }) => {
        if (isWrite.test(text)) last = text;
        if (!/^\s*commit\b/i.test(text) || last === undefined) return undefined;
        return Promise.reject(new Error('the commit fails'));
      },
    });

    await expect(write(world.service({ pool }), tenant)).rejects.toThrow('the commit fails');

    // Its record was the last write, and it went with the rest.
    expect(last).toMatch(/\binsert\s+into\s+"?audit_event\b/i);
    expect(await rowsOf(tenant.admin)).toEqual([]);
  });
});

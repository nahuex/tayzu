/**
 * Task 2.3 of 015-platform-admin-audit-log (design D1, D2, D3; spec `audit-log`, "Each change of the
 * configuration leaves a record"): what the operations of the workflows, of their secrets and of the
 * signing key add to `audit_event`, and that the workflows still see every change of the catalog.
 *
 * > - **A secret**: WHEN an administrator changes the value of a secret of a workflow THEN the record
 * >   has the name of the secret, and no value
 * > - **A token in a webhook**: WHEN an administrator writes a token by hand in a header of a workflow
 * >   THEN the record says that the header changed, and does not have what it says
 * > - **A change that fails**: WHEN a change is refused, or its transaction fails THEN there is no
 * >   record
 */
import { createJqRunner } from '@tayzu/expressions';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  codeOf,
  openWorkflowWorld,
  person,
  simple,
  type Caller,
  type WorkflowSecrets,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import { approval, openAsks, responder, type Asks } from './__fixtures__/asks.js';
import { FLOW, flow, openManagedRuns, type ManagedRuns } from './__fixtures__/managed-runs.js';
import { observedPool } from '../../../catalog/src/service/__fixtures__/entities-query-helpers.js';
import { graph, link, MARKER, trigger, type Json } from '../definition/__fixtures__/definition.js';
import { vaultPair } from '../secrets/__fixtures__/keys.js';
import { readPublicKey, type PublicVaultKey } from '../secrets/vault.js';
import { onEvent, openTriggerWorld, startedBy } from '../triggers/__fixtures__/trigger-world.js';
import { readEvents } from '../triggers/read-events.js';
import { createFormRunners } from './form-runners.js';
import { createWorkflowInputService } from './workflow-inputs.js';
import { createWorkflowSecretService } from './workflow-secrets.js';
import { createWorkflowService } from './workflows.js';

type Pool = WorkflowWorld['pool'];
type Queryable = Pick<Pool, 'query'>;

interface AuditRow {
  readonly seq: string;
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

const NAME = 'deploy-hook';
const SECRET = 'API_KEY';
/** The secret of `openTenant`. */
const USED = 'DEPLOY';
const VALUES = ['a value only for this test', 'another value only for this test'] as const;
const HIDDEN = { hidden: true };
const CHANGED = { hidden: true, changed: true };
const ALL = ['connections', 'identifier', 'nodes', 'title'];

interface Parts {
  readonly title?: string;
  readonly token?: string;
}

/** A webhook with a literal in each part. */
function definitionWith({ title = 'Release', token = 'one' }: Parts = {}): Json {
  const hook = {
    identifier: 'hook',
    config: {
      type: 'WEBHOOK',
      url: `https://hooks.example.com/${MARKER}?key={{ .secrets.${USED} }}`,
      method: 'PUT',
      headers: { Authorization: `Bearer ${MARKER}-${token}` },
      body: { note: MARKER, list: [`{{ "${MARKER}" }}`] },
      links: [`https://ci.example.com/${MARKER}`],
    },
    variables: { link: MARKER },
  };
  return {
    ...graph([trigger('form'), hook], [link('form', 'hook')]),
    identifier: NAME,
    title,
  };
}

/** What a record has of `definitionWith`. */
function recordedWith(title = 'Release', authorization: Json = HIDDEN): Json {
  const definition = definitionWith({ title });
  const [form] = definition['nodes'] as readonly Json[];
  const hook = {
    identifier: 'hook',
    config: {
      type: 'WEBHOOK',
      url: { ...HIDDEN, host: 'hooks.example.com', secrets: [USED] },
      method: 'PUT',
      headers: { Authorization: authorization },
      body: { note: HIDDEN, list: [HIDDEN] },
      links: [HIDDEN],
    },
    variables: { link: HIDDEN },
  };
  return { ...definition, nodes: [form, hook] };
}

const publicKey = readPublicKey(vaultPair().publicKey);
const secretsOf = (pool: Pool, secretsKey: PublicVaultKey | null = publicKey) =>
  createWorkflowSecretService({
    pool,
    authz: world.authz,
    secretsKey,
  }) as unknown as WorkflowSecrets;

let world: WorkflowWorld;
let asks: Asks;
let runs: ManagedRuns;
let secrets: WorkflowSecrets;

beforeAll(async () => {
  world = openWorkflowWorld();
  asks = openAsks();
  runs = openManagedRuns();
  secrets = secretsOf(world.pool);
  await world.prepare();
}, 60_000);
beforeEach(async () => {
  await world.reset();
});
afterAll(async () => {
  await runs.close();
  await asks.close();
  await world.close();
}, 60_000);

/** In the transaction of the tenant, as `tayzu_app`. */
async function rowsOf({ tenantId }: Pick<Caller, 'tenantId'>): Promise<readonly AuditRow[]> {
  const client = await world.pool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
    const { rows } = await client.query<AuditRow>(
      'select * from audit_event where tenant_id = $1 order by seq',
      [tenantId],
    );
    return rows;
  } finally {
    await client.query('rollback');
    client.release();
  }
}
const recordsOf = async (by: Caller) => (await rowsOf(by)).map(recordOf);

const create = (by: Caller, parts: Parts = {}) =>
  world.workflows.create(by, { definition: definitionWith(parts) });
const update = (by: Caller, expectedVersion: number, parts: Parts = {}) =>
  world.workflows.update(by, {
    workflow: NAME,
    definition: definitionWith(parts),
    expectedVersion,
  });
const remove = (by: Caller, workflow = NAME) => world.workflows.delete(by, { workflow });

describe('A workflow (015 task 2.3; design D1, D3)', () => {
  const common = { kind: 'workflow', id: NAME, blueprint: null };

  it('each operation has a record, and its entity has none of its own', async () => {
    const { admin, tenantId } = await world.openTenant();

    await create(admin);
    await update(admin, 1, { title: 'Release it', token: 'two' });
    await remove(admin);

    const rows = await rowsOf(admin);
    expect(rows.map(recordOf)).toEqual([
      {
        ...common,
        action: 'created',
        name: 'Release',
        changed: ALL,
        before: null,
        after: recordedWith(),
      },
      {
        ...common,
        action: 'updated',
        name: 'Release it',
        changed: ['nodes', 'title'],
        before: recordedWith(),
        after: recordedWith('Release it', CHANGED),
      },
      {
        ...common,
        action: 'deleted',
        name: 'Release it',
        changed: ALL,
        before: recordedWith('Release it'),
        after: null,
      },
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ actor_type: 'user', actor_id: admin.actor.id });
    }
    expect(JSON.stringify(rows)).not.toContain(MARKER);
    // The change of the entity is where it was.
    expect(await world.history(tenantId, NAME)).toMatchObject(
      ['created', 'updated', 'deleted'].map((action) => ({
        action,
        actor_id: 'workflows',
        on_behalf_of_id: admin.actor.id,
      })),
    );
  });

  it('A token in a webhook: a change of only what is hidden has a record', async () => {
    const { admin } = await world.openTenant();
    await create(admin);

    await update(admin, 1, { token: 'two' });

    expect((await recordsOf(admin)).slice(1)).toEqual([
      {
        ...common,
        action: 'updated',
        name: 'Release',
        changed: ['nodes'],
        before: recordedWith(),
        after: recordedWith('Release', CHANGED),
      },
    ]);
  });

  it('one that is saved again as it was has none', async () => {
    const { admin } = await world.openTenant();
    await create(admin);
    await update(admin, 1, { token: 'two' });
    const rows = await rowsOf(admin);
    expect(rows).toHaveLength(2);

    expect(await update(admin, 2, { token: 'two' })).toMatchObject({ version: 3 });

    expect(await rowsOf(admin)).toEqual(rows);
  });
});

describe('A secret and the signing key (015 task 2.3; spec "A secret")', () => {
  const [created, set] = [{ value: HIDDEN }, { value: CHANGED }];
  const changed = ['value'];

  it('a secret has its name, and never its value', async () => {
    const admin = person(world.newTenant());

    for (const value of VALUES) await secrets.set(admin, { name: SECRET, value });
    // Nobody can tell that it is the same value.
    await secrets.set(admin, { name: SECRET, value: VALUES[1] });
    await secrets.delete(admin, { name: SECRET });

    const common = {
      kind: 'workflow_secret',
      id: SECRET,
      name: SECRET,
      blueprint: null,
      changed,
    };
    const rows = await rowsOf(admin);
    expect(rows.map(recordOf)).toEqual([
      { ...common, action: 'created', before: null, after: created },
      { ...common, action: 'updated', before: created, after: set },
      { ...common, action: 'updated', before: created, after: set },
      { ...common, action: 'deleted', before: created, after: null },
    ]);
    for (const row of rows) expect(row.actor_id).toBe(admin.actor.id);
    for (const value of VALUES) expect(JSON.stringify(rows)).not.toContain(value);
  });

  it('the signing key is created once, and changes after', async () => {
    const admin = person(world.newTenant());

    const keys: string[] = [];
    for (let count = 0; count < 3; count += 1) {
      keys.push((await secrets.rotateSigningKey(admin, {})).key);
    }

    const common = {
      kind: 'workflow_signing_key',
      id: 'signing_key',
      name: null,
      blueprint: null,
      changed,
    };
    const rows = await rowsOf(admin);
    expect(rows.map(recordOf)).toEqual([
      { ...common, action: 'created', before: null, after: created },
      { ...common, action: 'updated', before: created, after: set },
      { ...common, action: 'updated', before: created, after: set },
    ]);
    for (const key of keys) {
      expect(JSON.stringify(rows)).not.toContain(key.replace(/^whsec_/, ''));
    }
  });
});

describe('What leaves no record (015 task 2.3; spec "A change that fails")', () => {
  it('what is refused: nobody allows it, another version, in use, or it is not valid', async () => {
    const { admin, tenantId } = await world.openTenant();
    await create(admin);
    const caller = {
      ...graph(
        [
          trigger('form'),
          {
            identifier: 'call',
            config: {
              type: 'EXECUTE_WORKFLOW',
              workflowIdentifier: 'called',
              triggerIdentifier: 'start',
            },
          },
        ],
        [link('form', 'call')],
      ),
      identifier: 'caller',
    };
    const called = {
      ...simple('called'),
      nodes: [
        { identifier: 'start', config: { type: 'WORKFLOW_TRIGGER' } },
        ...(simple('called')['nodes'] as Json[]).slice(1),
      ],
      connections: [link('start', 'hook')],
    };
    await world.workflows.create(admin, { definition: called });
    await world.workflows.create(admin, { definition: caller });
    await world.workflows.create(admin, { definition: simple('busy') });
    await world.seedRuns(tenantId, 'busy', { state: 'running' });
    const rows = await rowsOf(admin);
    expect(rows).toHaveLength(4);

    const member = person(tenantId, { role: 'member' });
    const withoutKey = secretsOf(world.pool, null);
    const noSecret = {
      ...simple('other'),
      nodes: [
        trigger('form'),
        {
          identifier: 'hook',
          config: { type: 'WEBHOOK', url: 'https://hooks.example.com/{{ .secrets.MISSING }}' },
        },
      ],
    };
    const secret = { name: SECRET, value: VALUES[0] };
    const calls: readonly [string, () => Promise<unknown>][] = [
      ['AUTH_FORBIDDEN', () => create(member)],
      ['AUTH_FORBIDDEN', () => update(member, 1, { token: 'two' })],
      ['AUTH_FORBIDDEN', () => remove(member)],
      ['AUTH_FORBIDDEN', () => secrets.set(member, secret)],
      ['AUTH_FORBIDDEN', () => secrets.rotateSigningKey(member, {})],
      ['CATALOG_ALREADY_EXISTS', () => create(admin)],
      ['CATALOG_VALIDATION_FAILED', () => world.workflows.create(admin, { definition: noSecret })],
      ['CATALOG_VERSION_CONFLICT', () => update(admin, 7, { token: 'two' })],
      ['WORKFLOW_IN_USE', () => remove(admin, 'busy')],
      ['WORKFLOW_IN_USE', () => remove(admin, 'called')],
      ['WORKFLOW_IN_USE', () => secrets.delete(admin, { name: USED })],
      ['CATALOG_NOT_FOUND', () => remove(admin, 'missing')],
      ['CATALOG_NOT_FOUND', () => secrets.delete(admin, { name: SECRET })],
      ['CATALOG_VALIDATION_FAILED', () => secrets.set(admin, { ...secret, value: 'short' })],
      ['WORKFLOW_NOT_AVAILABLE', () => withoutKey.set(admin, secret)],
      ['WORKFLOW_NOT_AVAILABLE', () => withoutKey.rotateSigningKey(admin, {})],
    ];
    for (const [code, call] of calls) expect(await codeOf(call())).toBe(code);

    expect(await rowsOf(admin)).toEqual(rows);
  });

  const secret = { name: SECRET, value: VALUES[0] };
  const writes: readonly [string, (pool: Pool, admin: Caller) => Promise<unknown>][] = [
    [
      'a new workflow',
      (pool, admin) => world.service({ pool }).create(admin, { definition: simple('other') }),
    ],
    [
      'a workflow that changes',
      (pool, admin) =>
        world.service({ pool }).update(admin, {
          workflow: NAME,
          definition: definitionWith({ token: 'two' }),
          expectedVersion: 1,
        }),
    ],
    [
      'a workflow that is deleted',
      (pool, admin) => world.service({ pool }).delete(admin, { workflow: NAME }),
    ],
    ['a secret', (pool, admin) => secretsOf(pool).set(admin, secret)],
    [
      'a secret that is deleted',
      (pool, admin) => secretsOf(pool).delete(admin, { name: 'seeded-1' }),
    ],
    ['the signing key', (pool, admin) => secretsOf(pool).rotateSigningKey(admin, {})],
  ];
  it.each(writes)('%s whose transaction fails at the end', async (_what, write) => {
    const { admin, tenantId } = await world.openTenant();
    await create(admin);
    await world.seedSecrets(tenantId, 1);
    const rows = await rowsOf(admin);
    const isWrite = /\binsert\s+into\b|\bdelete\s+from\b|^\s*update\b/i;
    let last: string | undefined;
    const { pool } = observedPool(world.pool, {
      statement: ({ text }) => {
        if (isWrite.test(text)) last = text;
        if (!/^\s*commit\b/i.test(text) || last === undefined) return undefined;
        return Promise.reject(new Error('the commit fails'));
      },
    });

    await expect(write(pool, admin)).rejects.toThrow('the commit fails');

    // Its record was the last write, and it went with the rest.
    expect(last).toMatch(/\binsert\s+into\s+"?audit_event\b/i);
    expect(await rowsOf(admin)).toEqual(rows);
  });

  it('a run that is launched, cancelled, tried again or answered', async () => {
    const { admin, tenantId } = await world.openTenant();
    await create(admin);
    const rows = await rowsOf(admin);
    expect(rows).toHaveLength(1);
    await world.seedWorkflows(tenantId, flow(), approval(), simple('create-environment'));
    const inputs = createWorkflowInputService({ pool: world.pool, authz: world.authz });

    const { id } = await world.workflows.run(admin, { workflow: FLOW, trigger: 'form' });
    await world.workflows.cancelRun(admin, { run: id });
    const failed = await runs.run(tenantId, FLOW);
    await runs.node(tenantId, failed, 'hook', { state: 'failed', reason: 'http_status' });
    expect(await world.workflows.retryRun(admin, { run: failed })).toMatchObject({
      state: 'queued',
    });
    const { request } = await asks.wait(tenantId);
    await inputs.respond(responder(tenantId), {
      request,
      button: 'approve',
      inputs: { note: 'Go' },
    });

    expect(await rowsOf(admin)).toEqual(rows);
  });
});

describe('The workflows still see every change (015 task 2.3; design D1)', () => {
  /** Both tables in their one order, without the entities of the workflows. */
  async function orderOf(owner: Queryable, tenantId: string, after: string) {
    const { rows } = await owner.query<{ seq: string; source: string }>(
      `select seq, source from (
         select seq, 'change' as source from catalog_change_event
          where tenant_id = $1 and blueprint_identifier = 'service' and resource_kind = 'entity'
         union all select seq, resource_kind from audit_event where tenant_id = $1
       ) as both_tables where seq > $2::bigint order by seq`,
      [tenantId, after],
    );
    return rows;
  }

  it('with records before, between and after them, each one starts one run', async () => {
    const triggers = await openTriggerWorld();
    const jq = createJqRunner();
    const forms = createFormRunners();
    try {
      const { app, owner } = triggers.db;
      const { authz, blueprints } = triggers;
      const workflows = createWorkflowService({ pool: app, authz, blueprints, jq, forms });
      const own = secretsOf(app);
      const tenantId = await triggers.tenant();
      const admin = triggers.admin(tenantId);
      const definition = startedBy(onEvent('changed'));
      const start = await triggers.lastSeq(tenantId);
      const change = (tier: string) => triggers.change(tenantId, { tier });
      const readAll = async (): Promise<void> => {
        for (let turn = 0; turn < 20; turn += 1) {
          const { outcome } = await readEvents(tenantId, { pool: app, jqFactory: createJqRunner });
          if (outcome === 'idle') return;
        }
        throw new Error('the turns do not end');
      };

      await workflows.create(admin, { definition });
      await own.set(admin, { name: SECRET, value: VALUES[0] });
      await change('one');
      await own.set(admin, { name: SECRET, value: VALUES[1] });
      await workflows.update(admin, {
        workflow: 'graph',
        definition: { ...definition, title: 'Another title' },
        expectedVersion: 1,
      });
      await change('two');
      await own.rotateSigningKey(admin, {});
      await readAll();
      // A turn that has only records to read, and then a change.
      await own.rotateSigningKey(admin, {});
      await readAll();
      await change('three');
      await own.delete(admin, { name: SECRET });
      await change('four');
      await change('five');
      await own.rotateSigningKey(admin, {});
      await readAll();

      const order = await orderOf(owner, tenantId, start);
      expect(order.map(({ source }) => source)).toEqual([
        'workflow',
        'workflow_secret',
        'change',
        'workflow_secret',
        'workflow',
        'change',
        'workflow_signing_key',
        'workflow_signing_key',
        'change',
        'workflow_secret',
        'change',
        'change',
        'workflow_signing_key',
      ]);
      const changes = order.filter(({ source }) => source === 'change').map(({ seq }) => seq);
      const started = (await triggers.runsOf(tenantId)).map((run) => run.event_seq);
      expect(started).toEqual(changes);
      expect(await triggers.cursorOf(tenantId)).toBe(await triggers.lastSeq(tenantId));
    } finally {
      await forms.close();
      await jq.close();
      await triggers.close();
    }
  }, 180_000);
});

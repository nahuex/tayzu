/**
 * Integration tests for task 6.1 of 007-workflow-runs-and-execution (design D5): the filters of the
 * list of the runs, and what the database reads for them. The scenarios are of "Runs are found by
 * what they are" of `specs/workflows/spec.md`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  allPages,
  answer,
  openWorkflowWorld,
  person,
  simple,
  type Caller,
  type Workflows,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import {
  daysAgo,
  FLOW,
  flow,
  openManagedRuns,
  type ManagedRuns,
} from './__fixtures__/managed-runs.js';
import {
  connect,
  databaseUrl,
  endQuietly,
} from '../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import type { Json } from '../definition/__fixtures__/definition.js';

const MANY = 100_000;
const MAX_MS = 1000;

let world: WorkflowWorld;
let managed: ManagedRuns;

beforeAll(async () => {
  world = openWorkflowWorld();
  managed = openManagedRuns();
  await world.prepare();
});
afterAll(async () => {
  await managed.close();
  await world.close();
});

async function newTenant(...others: readonly Json[]): Promise<string> {
  const tenantId = world.newTenant();
  await world.seedWorkflows(tenantId, flow(), ...others);
  return tenantId;
}

const by = ({ actor }: Caller): Json => ({
  launched_by_type: actor.type,
  launched_by_id: actor.id,
});
const list = async (caller: Caller, input: Json) =>
  (await world.workflows.listRuns(caller, input)).items.map(({ id }) => id);

describe('the filters of the runs (task 6.1)', () => {
  it('The failures of this week: only those, the newest first, page after page', async () => {
    const tenantId = await newTenant();
    const failed: string[] = [];
    for (const days of [1, 2, 3, 5, 6, 8, 13]) {
      const run = await managed.run(tenantId, FLOW, { created_at: daysAgo(days) });
      if (days <= 7) failed.push(run);
      await managed.run(tenantId, FLOW, {
        state: 'succeeded',
        reason: null,
        failed_node: null,
        created_at: daysAgo(days),
      });
    }

    const input = { state: 'failed', from: daysAgo(7).toISOString(), pageSize: 2 };
    const pages = await allPages((cursor) =>
      world.workflows.listRuns(person(tenantId), { ...input, ...cursor }),
    );
    expect(pages.map((page) => page.map(({ id }) => id))).toEqual([
      failed.slice(0, 2),
      failed.slice(2, 4),
      failed.slice(4),
    ]);
  });

  it('A member: only their own, with any filter', async () => {
    const tenantId = await newTenant();
    const [member, other, admin] = [
      person(tenantId, { role: 'member' }),
      person(tenantId, { role: 'member' }),
      person(tenantId),
    ];
    const mine = await managed.run(tenantId, FLOW, by(member));
    const others = [
      await managed.run(tenantId, FLOW, by(other)),
      // The same id, and another type of actor.
      await managed.run(tenantId, FLOW, { ...by(member), launched_by_type: 'agent' }),
      await managed.run(tenantId, FLOW, { trigger_type: 'event', trigger: 'changed' }),
    ];
    const ofAdmin = await managed.run(tenantId, FLOW, by(admin));

    for (const input of [{}, { mine: false }, { mine: true }, { triggerType: 'manual' }]) {
      expect(await list(member, { state: 'failed', ...input })).toEqual([mine]);
    }
    expect(await list(member, { triggerType: 'event' })).toEqual([]);
    expect(await list(admin, { mine: true })).toEqual([ofAdmin]);
    const all = [mine, ...others, ofAdmin].toSorted();
    expect((await list(admin, { mine: false })).toSorted()).toEqual(all);
    // Another organization.
    expect(await list(person(await newTenant()), { state: 'failed' })).toEqual([]);
  });

  it('each one alone, and all together', async () => {
    const tenantId = await newTenant(simple('other'));
    const admin = person(tenantId);
    const [start, end] = [new Date('2026-03-02T00:00:00Z'), new Date('2026-03-09T00:00:00Z')];
    const base = { ...by(admin), created_at: start };
    const wanted = await managed.run(tenantId, FLOW, base);
    // Each one differs in one thing.
    const cases: Record<string, readonly [columns: Json, workflow?: string]> = {
      state: [{ state: 'waiting' }],
      triggerType: [{ trigger_type: 'run' }],
      mine: [by(person(tenantId))],
      from: [{ created_at: new Date(start.getTime() - 1) }],
      to: [{ created_at: end }],
      workflow: [{}, 'other'],
    };
    const runs: Record<string, string> = {};
    for (const [name, [columns, workflow = FLOW]] of Object.entries(cases)) {
      runs[name] = await managed.run(tenantId, workflow, { ...base, ...columns });
    }

    const filters: Json = {
      state: 'failed',
      triggerType: 'manual',
      mine: true,
      // The first moment of the week is in it, and its end is not.
      from: '2026-03-02T02:00:00+02:00',
      to: '2026-03-09T00:00:00Z',
      workflow: FLOW,
    };
    expect(await list(admin, filters)).toEqual([wanted]);
    for (const [name, value] of Object.entries(filters)) {
      const found = await list(admin, { [name]: value });
      const expected = Object.entries(runs).filter(([other]) => other !== name);
      expect(found.toSorted(), name).toEqual([wanted, ...expected.map(([, id]) => id)].toSorted());
    }
    for (const [state, triggerType] of [
      ['waiting', 'manual'],
      ['failed', 'run'],
    ]) {
      const run = state === 'waiting' ? runs['state'] : runs['triggerType'];
      expect(await list(admin, { state, triggerType })).toEqual([run]);
    }
  });

  it.each<[string, unknown]>([
    ['state', 'paused'],
    ['state', 7],
    ['triggerType', 'cron'],
    ['mine', 'yes'],
    ['from', '2026-03-02'],
    ['from', '2026-03-02T00:00:00'],
    ['from', '2026-02-30T00:00:00Z'],
    ['to', 'yesterday'],
    ['to', 1_772_409_600_000],
  ])('refuses a wrong value: %s %j', async (name, value) => {
    const admin = person(await newTenant());
    expect(await answer(world.workflows.listRuns(admin, { [name]: value }))).toMatchObject({
      code: 'CATALOG_VALIDATION_FAILED',
      issues: [{ path: `/${name}` }],
    });
  });
});

describe('with 100,000 runs of one organization (task 6.1)', () => {
  interface Statement {
    readonly text: string;
    readonly values: unknown[];
  }
  interface Plan {
    readonly 'Node Type': string;
    readonly 'Relation Name'?: string;
    readonly 'Index Name'?: string;
    readonly 'Index Cond'?: string;
    readonly Plans?: readonly Plan[];
  }

  const statements: Statement[] = [];
  const pool = connect(databaseUrl()).$client;
  let workflows: Workflows;
  let large: string;
  let small: string;
  let filters: readonly Json[];
  const launcher = 'u-launcher';
  const adminOf = (tenantId: string): Caller => ({
    ...person(tenantId),
    actor: { type: 'user', id: launcher },
  });

  beforeAll(async () => {
    pool.on('connect', (client) => {
      const query = client.query.bind(client) as (...args: unknown[]) => unknown;
      const recorded = (...args: unknown[]): unknown => {
        const [first, second] = args as [string | Partial<Statement>, unknown];
        const text = typeof first === 'string' ? first : (first.text ?? '');
        const values = (typeof first === 'string' ? second : (first.values ?? second)) ?? [];
        statements.push({ text, values: values as unknown[] });
        return query(...args);
      };
      client.query = recorded as typeof client.query;
    });
    workflows = world.service({ pool });
    [large, small] = [await newTenant(), await newTenant()];
    await managed.manyRuns(small, FLOW, { count: 1001, launcher });
    await managed.manyRuns(large, FLOW, { count: MANY, launcher });
    const [from, to] = [daysAgo(7).toISOString(), new Date(Date.now() + 60_000).toISOString()];
    const all = { state: 'failed', triggerType: 'schedule', mine: true, from, to, workflow: FLOW };
    filters = [...Object.entries(all).map(([name, value]) => ({ [name]: value })), all];
  }, 60_000);
  afterAll(async () => {
    await managed.forget(large);
    await managed.forget(small);
    await endQuietly(pool);
  }, 60_000);

  const scansOf = (plan: Plan): Plan[] => [plan, ...(plan.Plans ?? []).flatMap(scansOf)];

  /** The plan of what the last operation asked about the runs, as `tayzu_app`. */
  async function plansOf(tenantId: string): Promise<Plan[]> {
    const asked = statements.filter(({ text }) =>
      /^\s*(select|with)\b[^]*workflow_run\b/i.test(text),
    );
    const client = await world.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const plans: Plan[] = [];
      for (const { text, values } of asked) {
        const { rows } = await client.query<{ 'QUERY PLAN': readonly { readonly Plan: Plan }[] }>(
          `explain (format json) ${text}`,
          values,
        );
        plans.push(...(rows[0]?.['QUERY PLAN'] ?? []).flatMap(({ Plan: plan }) => scansOf(plan)));
      }
      return plans;
    } finally {
      await client.query('rollback');
      client.release();
    }
  }

  it('each filter, and all together, never read the runs of the others', async () => {
    for (const input of filters) {
      const name = JSON.stringify(input);
      statements.length = 0;
      const { items } = await workflows.listRuns(adminOf(small), input);
      expect(items.length, name).toBeGreaterThan(0);

      const plans = await plansOf(small);
      const ofRuns = plans.filter(({ 'Relation Name': table }) => table === 'workflow_run');
      expect(ofRuns, name).not.toEqual([]);
      expect(
        ofRuns.map((plan) => plan['Node Type']),
        name,
      ).not.toContain('Seq Scan');
      const indexes = plans.filter((plan) => plan['Index Name']?.startsWith('workflow_run_'));
      expect(indexes, name).not.toEqual([]);
      for (const plan of indexes) expect(plan['Index Cond'], name).toContain('tenant_id');
    }
  }, 20_000);

  it('each filter, and all together, answer in less than a second', async () => {
    for (const input of filters) {
      const start = performance.now();
      const { items } = await workflows.listRuns(adminOf(large), input);
      expect(performance.now() - start, JSON.stringify(input)).toBeLessThan(MAX_MS);
      expect(items.length, JSON.stringify(input)).toBeGreaterThan(0);
    }
  }, 20_000);
});

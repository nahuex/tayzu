/**
 * Integration tests for tasks 5.4 and 5.5 of 013-scorecards-integrations-and-groups (design D1, D2,
 * D3): the turns that look for the results of rules that changed, and the runs that they start. As
 * `tayzu_app` and `tayzu_workflows`, with the real services, the real PostgreSQL and the real jq. The
 * scenarios are of "A workflow starts when the result of a rule changes" of `specs/workflows/spec.md`.
 *
 * What one step stores is tested with the catalog. Rows are seeded only for volume. The clock only
 * moves when a test moves it.
 */
import { createJqRunner } from '@tayzu/expressions';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Json } from '../definition/__fixtures__/definition.js';
import { parseDefinition } from '../definition/parse.js';
import {
  after,
  before,
  type Clock,
  clockAt,
  fakeExecutors,
  minutes,
} from '../engine/__fixtures__/engine-world.js';
import { executeRun } from '../engine/execute-run.js';
import { workflowPrincipal } from '../engine/principal.js';
import { createRunStore } from '../engine/run-store.js';
import { createRunQueue } from '../queue/run-queue.js';
import { createFormRunners } from '../service/form-runners.js';
import { createWorkflowService } from '../service/workflows.js';
import {
  failingPool,
  HOUR,
  NO_CALCULATIONS,
  onEvent,
  openTriggerWorld,
  recordingPool,
  RULE_RESULT,
  slowPool,
  startedBy,
  type TriggeredRun,
  type TriggerWorld,
} from './__fixtures__/trigger-world.js';
import { createTriggers } from './triggers.js';

type Options = Parameters<typeof createTriggers>[0];
type Triggers = ReturnType<typeof createTriggers>;
type Workflows = ReturnType<typeof createWorkflowService>;

interface Cause {
  readonly type: string;
  readonly id: string;
}

const NAME = 'graph';
const HAS_OWNER = 'production:has-owner:api';
const PASSED = 'Passed';
const NOT_PASSED = 'Not passed';
const BROKEN = [
  `.diff.before.properties.result == "${PASSED}"`,
  `.diff.after.properties.result == "${NOT_PASSED}"`,
];
const REPAIRED = [`.diff.after.properties.result == "${PASSED}"`];
const NOTHING_STORED = { place: undefined, walks: 0, results: 0 };
const MAX_UNREAD = 1000;
const ANA: Cause = { type: 'user', id: 'ana' };
const EVA: Cause = { type: 'user', id: 'eva' };
const AGENT: Cause = { type: 'agent', id: 'agent-1' };

let world: TriggerWorld;
let workflows: Workflows;
let clock: Clock;
const jq = createJqRunner();

beforeAll(async () => {
  world = await openTriggerWorld();
  const { authz, blueprints, db } = world;
  workflows = createWorkflowService({
    pool: db.app,
    authz,
    blueprints,
    jq,
    forms: createFormRunners(),
    now: () => clock.now(),
  });
}, 120_000);

afterAll(async () => {
  await jq.close();
  await world.close();
});

beforeEach(async () => {
  clock = clockAt(new Date());
  await world.db.empty();
  await world.forgetResults();
});

const triggersOf = (options: Partial<Options> = {}): Triggers =>
  createTriggers({
    pool: world.db.app,
    workerPool: world.db.workers[0],
    jqFactory: createJqRunner,
    calculations: NO_CALCULATIONS,
    now: () => clock.now(),
    ...options,
  });

function round(signal = new AbortController().signal) {
  const errors: unknown[] = [];
  const onError = (error: unknown): void => {
    errors.push(error);
  };
  return { errors, options: { signal, onError } };
}

/** Rounds until there is nothing more to do now, and none may fail. */
async function untilDone(turn: 'refreshResults' | 'readEvents'): Promise<void> {
  const triggers = triggersOf();
  for (let count = 0; count < 40; count += 1) {
    const { options, errors } = round();
    const hasMore = await triggers[turn](options);
    expect(errors).toEqual([]);
    if (!hasMore) return;
  }
  throw new Error('the rounds do not end');
}
const refresh = () => untilDone('refreshResults');
const read = () => untilDone('readEvents');

const query = (property: string, operator: string, value?: unknown): Json => ({
  combinator: 'and',
  conditions: [{ property, operator, ...(value !== undefined && { value }) }],
});
const HAS_OWNER_RULE = {
  identifier: 'has-owner',
  title: 'Has an owner',
  level: 'Silver',
  query: query('owner', 'isNotEmpty'),
};
const HAS_TIER_RULE = {
  identifier: 'has-tier',
  title: 'Has a tier',
  level: 'Gold',
  query: query('tier', 'isNotEmpty'),
};
const cardOf = (rules: readonly Json[]) => ({
  blueprint: 'service',
  identifier: 'production',
  title: 'Production',
  rules,
});

/** With the scorecard `production`, and the service `api`, that has an owner unless told. */
async function openTenant({
  rules = [HAS_OWNER_RULE, HAS_TIER_RULE],
  properties = { owner: 'team-a' },
}: { readonly rules?: readonly Json[]; readonly properties?: Json } = {}): Promise<string> {
  const tenantId = await world.tenant();
  await world.change(tenantId, { tier: 'critical', ...properties });
  await world.scorecards.create(world.admin(tenantId), cardOf(rules));
  return tenantId;
}

type EventOptions = NonNullable<Parameters<typeof onEvent>[1]>;

/** The workflow `graph`, or another, that starts with the results of rules unless told. */
const workflowOn = (options: EventOptions = {}, identifier = NAME): Json => ({
  ...startedBy(onEvent('changed', { blueprint: RULE_RESULT, ...options })),
  identifier,
});

/** As a person does it, with the service of the API. */
const publish = (tenantId: string, options?: EventOptions, identifier?: string) =>
  workflows.create(world.admin(tenantId), { definition: workflowOn(options, identifier) });

const publishAgain = (tenantId: string, options: EventOptions, expectedVersion: number) =>
  workflows.update(world.admin(tenantId), {
    workflow: NAME,
    definition: workflowOn(options),
    expectedVersion,
  });

/** A tenant with the workflow `graph`, that is up to date. */
async function readyTenant(
  options: EventOptions = { condition: BROKEN },
  tenant?: Parameters<typeof openTenant>[0],
): Promise<string> {
  const tenantId = await openTenant(tenant);
  await publish(tenantId, options);
  await refresh();
  return tenantId;
}

const as = (tenantId: string, actor: Cause) => ({ ...world.admin(tenantId), actor });

const breakRule = (tenantId: string, by: unknown = world.admin(tenantId)) =>
  world.change(tenantId, { owner: null }, { by });

const eventsOf = async (tenantId: string): Promise<readonly string[]> =>
  (await world.resultEvents(tenantId)).map(({ resource_identifier }) => resource_identifier);

async function onlyRun(tenantId: string): Promise<TriggeredRun> {
  const [run, ...others] = await world.runsOf(tenantId);
  if (run === undefined || others.length > 0) {
    throw new Error(`there is not one run, but ${String(others.length + (run ? 1 : 0))}`);
  }
  return run;
}

/** What the trigger gave about the entity. */
const impactedEntityOf = ({ trigger_output }: TriggeredRun): unknown =>
  trigger_output['impactedEntity'];

describe('5.4 who has a place', () => {
  it('An organization without such a trigger: when its entities change, no result is stored', async () => {
    const without = await openTenant();
    const draft = await openTenant();
    await publish(draft, { published: false });
    const other = await openTenant();
    await publish(other, { blueprint: 'service' });

    for (const tenantId of [without, draft, other]) await breakRule(tenantId);
    await refresh();

    for (const tenantId of [without, draft, other]) {
      expect(await world.storedResults(tenantId)).toEqual(NOTHING_STORED);
      expect(await eventsOf(tenantId)).toEqual([]);
    }
  });

  it.each(['create', 'update'])(
    'the first trigger that is published, with %s, opens the place at the last change before the save',
    async (how) => {
      const tenantId = await openTenant();
      if (how === 'update') {
        await publish(tenantId, { published: false });
        await publishAgain(tenantId, {}, 1);
      } else {
        await publish(tenantId);
      }

      // After it, each save writes its record of the audit log, and the first one also the entity of
      // the workflow, which is of a system blueprint.
      const own = how === 'create' ? 2n : 1n;
      const last = BigInt(await world.lastSeq(tenantId));
      expect((await world.storedResults(tenantId)).place).toBe(String(last - own));
    },
  );

  it.each(['another workflow', 'a new version of the same one'])(
    'the place and the results stay when %s is published, and no change is lost',
    async (what) => {
      const tenantId = await readyTenant();
      const { rows } = await world.db.owner.query<{ id: string }>(
        'select id from workflow where tenant_id = $1',
        [tenantId],
      );
      const stored = await world.storedResults(tenantId);
      expect(stored).toMatchObject({ results: 1 });
      await breakRule(tenantId);

      if (what === 'another workflow') await publish(tenantId, {}, 'second');
      else await publishAgain(tenantId, { condition: [...BROKEN, 'true'] }, 1);
      expect(await world.storedResults(tenantId)).toEqual(stored);

      await refresh();
      await read();
      expect(await eventsOf(tenantId)).toEqual([HAS_OWNER]);
      const runs = await world.runsOf(tenantId);
      expect(runs.filter(({ workflow_id }) => workflow_id === rows[0]?.id)).toHaveLength(1);
    },
  );

  it.each(['unpublished', 'deleted'])(
    'when the last trigger is %s, everything is deleted except the events',
    async (how) => {
      const tenantId = await readyTenant();
      await publish(tenantId, {}, 'second');
      await breakRule(tenantId);
      await refresh();
      const events = await eventsOf(tenantId);
      expect(events).toEqual([HAS_OWNER]);

      // One of the two is not the last one.
      await workflows.delete(world.admin(tenantId), { workflow: 'second' });
      await refresh();
      expect(await world.storedResults(tenantId)).toMatchObject({ walks: 1, results: 1 });

      // More than one step can delete.
      await world.seedServices(tenantId, 5_001);
      await world.seedResults(tenantId);
      if (how === 'deleted') await workflows.delete(world.admin(tenantId), { workflow: NAME });
      else await publishAgain(tenantId, { published: false }, 1);
      // Its turn without changes.
      clock.at = after(clock.at, minutes(1));
      await refresh();

      expect(await world.storedResults(tenantId)).toEqual(NOTHING_STORED);
      expect(await eventsOf(tenantId)).toEqual(events);
    },
    60_000,
  );

  it.each(['after', 'before'])(
    'one that is published again %s the loop deleted the results starts in silence',
    async (when) => {
      const tenantId = await readyTenant();
      await publishAgain(tenantId, { published: false }, 1);
      if (when === 'after') await refresh();
      await breakRule(tenantId);

      await publishAgain(tenantId, { condition: BROKEN }, 2);
      // The last number is the one of its record in the audit log.
      const last = BigInt(await world.lastSeq(tenantId));
      expect((await world.storedResults(tenantId)).place).toBe(String(last - 1n));
      await refresh();
      await read();

      expect(await world.storedResults(tenantId)).toMatchObject({ walks: 1, results: 1 });
      expect(await eventsOf(tenantId)).toEqual([]);
      expect(await world.runsOf(tenantId)).toEqual([]);
    },
  );
});

describe('5.4 the turns', () => {
  it('an organization where nothing changed has no turn', async () => {
    const tenantId = await readyTenant();
    expect(await world.storedResults(tenantId)).toMatchObject({ walks: 1, results: 1 });
    const { pool, statements } = recordingPool(world.db.app);
    const { options, errors } = round();

    expect(await triggersOf({ pool }).refreshResults(options)).toBe(false);

    expect(statements).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('a turn ends after 5 seconds, and the rest is for the next ones', async () => {
    const tenantId = await openTenant();
    // Three steps of 200 entities.
    await world.seedServices(tenantId, 599);
    await publish(tenantId);
    const { options, errors } = round();

    const slow = triggersOf({ pool: slowPool(world.db.app, 2_600) });
    expect(await slow.refreshResults(options)).toBe(true);

    expect(errors).toEqual([]);
    expect((await world.storedResults(tenantId)).results).toBeLessThan(600);
    await refresh();
    expect((await world.storedResults(tenantId)).results).toBe(600);
  }, 60_000);

  it('waits while 1,000 of its events are unread, and goes on with one less', async () => {
    const tenantId = await readyTenant();
    await read();
    const seq = await world.lastSeq(tenantId);
    expect(await world.cursorOf(tenantId)).toBe(seq);
    const stored = await world.storedResults(tenantId);
    await world.seedChanges(tenantId, {
      count: MAX_UNREAD,
      kind: 'rule_result',
      blueprint: RULE_RESULT,
      identifier: 'production:seeded:api',
    });
    await breakRule(tenantId);
    const { options, errors } = round();

    // There is nothing that it can do now.
    expect(await triggersOf().refreshResults(options)).toBe(false);
    expect(errors).toEqual([]);
    expect(await world.storedResults(tenantId)).toEqual(stored);
    expect(await eventsOf(tenantId)).not.toContain(HAS_OWNER);

    await world.db.owner.query(
      'update workflow_event_cursor set last_seq = last_seq + 1 where tenant_id = $1',
      [tenantId],
    );
    await refresh();
    expect((await eventsOf(tenantId)).filter((one) => one === HAS_OWNER)).toHaveLength(1);
  });

  it('an error of one organization is reported, and the others and the other triggers go on', async () => {
    const [first, broken, last] = [await readyTenant(), await readyTenant(), await readyTenant()];
    await publish(broken, { blueprint: 'service' }, 'ordinary');
    for (const tenantId of [first, broken, last]) await breakRule(tenantId);
    const error = new Error('the database is down');
    const { options, errors } = round();

    await triggersOf({ pool: failingPool(world.db.app, broken, error) }).refreshResults(options);

    expect(errors).toEqual([error]);
    for (const tenantId of [first, last]) expect(await eventsOf(tenantId)).toEqual([HAS_OWNER]);
    expect(await eventsOf(broken)).toEqual([]);
    await read();
    expect(await world.runsOf(broken)).toMatchObject([
      { trigger_output: { event: { blueprint: 'service' } } },
    ]);

    // The next round does what it could not.
    await refresh();
    expect(await eventsOf(broken)).toEqual([HAS_OWNER]);
  });

  it('an organization that is being deleted has no turn, and one that was kept does', async () => {
    const [deleted, kept] = [await readyTenant(), await readyTenant()];
    for (const tenantId of [deleted, kept]) await breakRule(tenantId);
    await world.db.deletionMarker(deleted, 'pending');
    await world.db.deletionMarker(kept, 'cancelled');
    const stored = await world.storedResults(deleted);

    await refresh();

    expect(await eventsOf(kept)).toEqual([HAS_OWNER]);
    expect(await eventsOf(deleted)).toEqual([]);
    expect(await world.storedResults(deleted)).toEqual(stored);
  });

  it('a process that stops starts no turn', async () => {
    const tenantId = await readyTenant();
    await breakRule(tenantId);
    const { pool, statements } = recordingPool(world.db.app);
    const { options } = round(AbortSignal.abort());

    await triggersOf({ pool }).refreshResults(options);

    expect(statements).toEqual([]);
    expect(await eventsOf(tenantId)).toEqual([]);
    await refresh();
    expect(await eventsOf(tenantId)).toEqual([HAS_OWNER]);
  });
});

describe('5.5 the run', () => {
  it('A rule is broken: one run starts, with the rule, the scorecard and the service', async () => {
    // Port's example, as it is in design D1.
    const condition = {
      type: 'JQ',
      expressions: [...BROKEN, '.impactedEntity.properties.tier == "critical"'],
      combinator: 'and',
    };
    const [tenantId, other] = [await readyTenant({ condition }), await readyTenant({ condition })];

    await breakRule(tenantId);
    await refresh();
    await read();

    const run = await onlyRun(tenantId);
    const [event] = await world.resultEvents(tenantId);
    expect(run).toMatchObject({
      trigger: 'changed',
      trigger_type: 'event',
      state: 'queued',
      launched_by_id: null,
      chain: 0,
      event_seq: event?.seq,
    });
    const result = {
      identifier: HAS_OWNER,
      blueprint: RULE_RESULT,
      title: 'Has an owner',
      icon: null,
      relations: {},
      status: null,
    };
    const names = {
      blueprint: 'service',
      entity: 'api',
      scorecard: 'production',
      rule: 'has-owner',
      level: 'Silver',
    };
    const now = clock.at.toISOString();
    // All of it: nothing says who did it.
    expect(run.trigger_output).toEqual({
      event: {
        type: 'ENTITY_UPDATED',
        blueprint: RULE_RESULT,
        identifier: HAS_OWNER,
        occurredAt: now,
      },
      diff: {
        before: {
          ...result,
          properties: {
            ...names,
            result: PASSED,
            result_last_change: null,
            scorecard_level: 'Gold',
          },
        },
        after: {
          ...result,
          properties: {
            ...names,
            result: NOT_PASSED,
            result_last_change: now,
            scorecard_level: 'Basic',
          },
        },
      },
      impactedEntity: {
        identifier: 'api',
        blueprint: 'service',
        title: 'Api',
        icon: null,
        properties: { tier: 'critical', language: 'go' },
        relations: {},
        status: null,
      },
    });
    expect(await world.runsOf(other)).toEqual([]);

    // Once.
    await refresh();
    await read();
    expect(await world.runsOf(tenantId)).toHaveLength(1);
  });

  it('the entity is as it is when the trigger is read', async () => {
    const tenantId = await readyTenant({
      condition: ['.impactedEntity.properties.tier == "internal"'],
    });
    await breakRule(tenantId);
    await refresh();
    await world.change(tenantId, { tier: 'internal' });

    await read();

    expect(impactedEntityOf(await onlyRun(tenantId))).toMatchObject({
      identifier: 'api',
      properties: { tier: 'internal', language: 'go' },
    });
  });

  it('an entity that does not exist any more is null, and the run starts', async () => {
    const tenantId = await readyTenant();
    await breakRule(tenantId);
    await refresh();
    await world.entities.delete(world.admin(tenantId), { blueprint: 'service', identifier: 'api' });

    await read();

    const run = await onlyRun(tenantId);
    expect(impactedEntityOf(run)).toBeNull();
    expect(run.trigger_output).toMatchObject({ event: { identifier: HAS_OWNER } });
  });

  it('a trigger sees the results or the entities, and only the first one has `impactedEntity`', async () => {
    const tenantId = await openTenant();
    const type = 'ANY_ENTITY_CHANGE';
    await publish(tenantId, { type }, 'results');
    await publish(tenantId, { type, blueprint: 'service' }, 'services');
    await refresh();
    await breakRule(tenantId);
    await refresh();

    await read();

    const outputs = (await world.runsOf(tenantId)).map(({ trigger_output }) => trigger_output);
    // The change of the entity came first.
    expect(outputs).toMatchObject([
      { event: { blueprint: 'service', identifier: 'api' } },
      { event: { blueprint: RULE_RESULT, identifier: HAS_OWNER } },
    ]);
    expect(outputs.map((output) => Object.keys(output).sort())).toEqual([
      ['diff', 'event'],
      ['diff', 'event', 'impactedEntity'],
    ]);
  });

  it('Only time passed: nobody changes the service, and one run starts within two hours', async () => {
    // A month with 30 days before it, so `lastMonth` is not a day more or less.
    clock.at = new Date('2030-05-15T12:00:00.000Z');
    const deployedAt = '2030-04-15T12:00:00.000Z';
    const lastMonth = query('deployedAt', 'between', { preset: 'lastMonth' });
    const tenantId = await readyTenant(
      { condition: BROKEN },
      {
        rules: [{ identifier: 'deployed', title: 'Deployed', level: 'Silver', query: lastMonth }],
        properties: { deployedAt },
      },
    );
    await read();
    expect(await world.runsOf(tenantId)).toEqual([]);

    // Its 30 days end one millisecond from now.
    for (const hours of [1, 2]) {
      clock.at = after(new Date('2030-05-15T12:00:00.000Z'), hours * HOUR);
      await refresh();
      await read();
    }

    const run = await onlyRun(tenantId);
    expect(run).toMatchObject({
      caused_by: [{ type: 'system', id: 'rule-results' }],
      chain: 0,
      trigger_output: {
        event: { identifier: 'production:deployed:api' },
        diff: { after: { properties: { result: NOT_PASSED } } },
        impactedEntity: { properties: { deployedAt } },
      },
    });
    clock.at = before(new Date('2030-05-16T12:00:00.000Z'), 1);
    await refresh();
    await read();
    expect(await world.runsOf(tenantId)).toHaveLength(1);
  });

  it('The first time: 500 services do not pass, and no run starts when the trigger is published or the rule changes', async () => {
    const tenantId = await openTenant({ rules: [HAS_OWNER_RULE] });
    await world.seedServices(tenantId, 500);
    await publish(tenantId);

    await refresh();
    await read();
    expect(await world.storedResults(tenantId)).toMatchObject({ walks: 1, results: 501 });

    // Now all of them pass it, except `api`.
    const rule = { ...HAS_OWNER_RULE, query: query('tier', '=', 'gold') };
    await world.scorecards.update(world.admin(tenantId), {
      ...cardOf([rule]),
      scorecard: 'production',
      expectedVersion: 1,
    });
    clock.at = after(clock.at, 2 * HOUR);
    await refresh();
    await read();

    expect(await eventsOf(tenantId)).toEqual([]);
    expect(await world.runsOf(tenantId)).toEqual([]);

    // From here on, a change is one.
    await world.change(tenantId, { tier: 'gold' });
    await refresh();
    await read();
    expect((await onlyRun(tenantId)).trigger_output).toMatchObject({
      diff: {
        before: { properties: { result: NOT_PASSED } },
        after: { properties: { result: PASSED } },
      },
    });
  }, 60_000);

  it('A property is removed: a rule stops passing for every entity, and no run starts', async () => {
    // The catalog refuses to remove a property that an entity has, so the rule is that none has it.
    const rule = { ...HAS_OWNER_RULE, query: query('owner', 'isEmpty') };
    const tenantId = await openTenant({ rules: [rule], properties: {} });
    await world.seedServices(tenantId, 20);
    await publish(tenantId);
    await refresh();
    const failedOf = async (): Promise<readonly string[][]> => {
      const { rows } = await world.db.owner.query<{ failed: Json }>(
        'select failed from catalog_rule_result where tenant_id = $1',
        [tenantId],
      );
      return rows.map(({ failed }) => Object.keys(failed));
    };
    expect(await failedOf()).toEqual(Array.from({ length: 21 }, () => []));
    const text = (title: string) => ({ type: 'string', title: { en: title } }) as const;

    await world.blueprints.update(world.admin(tenantId), {
      identifier: 'service',
      title: { en: 'service' },
      schema: { properties: { tier: text('Tier'), language: text('Language') }, required: [] },
      relations: {},
    });
    clock.at = after(clock.at, 2 * HOUR);
    await refresh();
    await read();

    expect(await failedOf()).toEqual(Array.from({ length: 21 }, () => ['has-owner']));
    expect(await eventsOf(tenantId)).toEqual([]);
    expect(await world.runsOf(tenantId)).toEqual([]);
  });
});

describe('5.5 who caused it', () => {
  const sorted = (causes: unknown) =>
    Array.isArray(causes)
      ? (causes as Cause[]).toSorted((a, b) => a.id.localeCompare(b.id))
      : causes;

  const causeOf = async (tenantId: string) => {
    await refresh();
    await read();
    const run = (await onlyRun(tenantId)) as TriggeredRun & { readonly caused_by: unknown };
    return { causedBy: sorted(run.caused_by) as readonly Cause[] | null, chain: run.chain };
  };

  /** Who writes as a run of the workflow `writer`, that `causedBy` caused after `chain` others. */
  async function runBy(tenantId: string, chain: number, causedBy: readonly Cause[] | null) {
    const writer = await world.db.workflow({ tenantId, identifier: `writer-${String(chain)}` });
    const runId = await world.db.run(writer, { state: 'running', createdAt: new Date() });
    await world.db.owner.query('update workflow_run set chain = $2, caused_by = $3 where id = $1', [
      runId,
      chain,
      causedBy && JSON.stringify(causedBy),
    ]);
    return workflowPrincipal({
      tenantId,
      workflow: `writer-${String(chain)}`,
      runId,
      definition: parseDefinition(startedBy(onEvent('changed'))),
    });
  }

  it('Who broke it cannot approve: the run has who broke it and who edited the entity right after', async () => {
    const tenantId = await readyTenant();
    await breakRule(tenantId, as(tenantId, ANA));
    await world.change(tenantId, { language: 'rust' }, { by: as(tenantId, EVA) });
    await world.change(tenantId, { language: 'zig' }, { by: as(tenantId, ANA) });

    expect(await causeOf(tenantId)).toEqual({ causedBy: [ANA, EVA], chain: 0 });
  });

  it('a change of a run has the cause of that run, and the chain is the highest', async () => {
    const tenantId = await readyTenant();
    await breakRule(tenantId, await runBy(tenantId, 2, [AGENT, ANA]));
    await world.change(tenantId, { language: 'c' }, { by: await runBy(tenantId, 1, [ANA]) });
    await world.change(tenantId, { language: 'rust' }, { by: as(tenantId, EVA) });

    expect(await causeOf(tenantId)).toEqual({ causedBy: [AGENT, ANA, EVA], chain: 3 });
  });

  it('nobody knows when nobody knows who caused one of the changes', async () => {
    const tenantId = await readyTenant();
    await breakRule(tenantId, as(tenantId, ANA));
    await world.change(tenantId, { language: 'c' }, { by: await runBy(tenantId, 1, null) });

    expect(await causeOf(tenantId)).toEqual({ causedBy: null, chain: 2 });
  });

  it.each([
    [49, 50],
    [50, null],
  ])('with who broke it and %i more', async (count, known) => {
    const tenantId = await readyTenant();
    await breakRule(tenantId, as(tenantId, ANA));
    await world.seedChanges(tenantId, { count, actor: 'each' });

    const { causedBy, chain } = await causeOf(tenantId);
    expect({ known: causedBy?.length ?? null, chain }).toEqual({ known, chain: 0 });
  });

  it('who broke it cannot hide behind many changes of their own', async () => {
    const tenantId = await readyTenant();
    await breakRule(tenantId, as(tenantId, ANA));
    await world.seedChanges(tenantId, { count: 60 });

    const seed = { type: 'user', id: 'u-seed' };
    expect(await causeOf(tenantId)).toEqual({ causedBy: [ANA, seed], chain: 0 });
  });
});

describe('5.5 chains', () => {
  it('Two workflows in a circle: they stop at the limit of a chain', async () => {
    const tenantId = await openTenant();
    await publish(tenantId, { condition: BROKEN }, 'repair');
    await publish(tenantId, { condition: REPAIRED }, 'break');
    await refresh();
    const names: string[] = [];
    const { executors } = fakeExecutors({
      write: async ({ context: { run } }) => {
        const workflow = run.workflow.identifier;
        names.push(workflow);
        const { definition } = run;
        const by = workflowPrincipal({ tenantId, workflow, runId: run.id, definition });
        const properties = { owner: workflow === 'repair' ? 'team-a' : null };
        await world.change(tenantId, properties, { by });
        return { state: 'succeeded', output: {} };
      },
    });
    const queue = createRunQueue({ pool: world.db.workers[0] });
    const unexpected: unknown[] = [];
    /** False when no run waits. */
    const executeNext = async (): Promise<boolean> => {
      const run = await queue.take({ leaseMs: minutes(2), perTenant: 100 });
      if (run === null) return false;
      try {
        await executeRun(run, {
          queue,
          store: createRunStore({ pool: world.db.app }),
          executors,
          jqFactory: createJqRunner,
          leaseMs: minutes(2),
          signal: new AbortController().signal,
          onUnexpected: (error) => unexpected.push(error),
        });
      } finally {
        queue.leave(run);
      }
      return true;
    };

    await breakRule(tenantId);
    for (let count = 0; count < 9; count += 1) {
      await refresh();
      await read();
      while (await executeNext());
    }

    expect(unexpected).toEqual([]);
    expect(names).toEqual(['repair', 'break', 'repair', 'break', 'repair']);
    const succeeded = { state: 'succeeded', reason: null };
    expect(await world.runsOf(tenantId)).toMatchObject([
      ...[0, 1, 2, 3, 4].map((chain) => ({ ...succeeded, chain })),
      { state: 'failed', reason: 'chain_too_long', chain: 5, started_at: null },
    ]);
  }, 60_000);
});

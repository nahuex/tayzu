/**
 * Integration tests for tasks 3.3 to 3.6 of 060-catalog-timer-and-page-properties (design D2, D3): the
 * turns that end the timers, and the runs that they start. As `tayzu_app` and `tayzu_workflows`, with
 * the real services, the real PostgreSQL and the real jq. The scenarios are of "A workflow starts when
 * a timer ends" of `specs/workflows/spec.md`.
 *
 * What one step stores is tested with the catalog. A write has the time of the machine, and the turns
 * have a clock that only moves when a test moves it: a timer ends when that clock passes it.
 */
import { createJqRunner } from '@tayzu/expressions';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { graph, link, type Json } from '../definition/__fixtures__/definition.js';
import { parseDefinition } from '../definition/parse.js';
import {
  after,
  type Clock,
  clockAt,
  entity,
  fakeExecutors,
  minutes,
} from '../engine/__fixtures__/engine-world.js';
import { executeRun } from '../engine/execute-run.js';
import type { NodeExecutors } from '../engine/node-executor.js';
import { workflowPrincipal } from '../engine/principal.js';
import { createRunStore } from '../engine/run-store.js';
import { createInputExecutor } from '../nodes/input.js';
import { createRunQueue } from '../queue/run-queue.js';
import { createFormRunners } from '../service/form-runners.js';
import { createWorkflowInputService } from '../service/workflow-inputs.js';
import { createWorkflowService } from '../service/workflows.js';
import {
  failingPool,
  HOUR,
  NO_CALCULATIONS,
  onEvent,
  openTriggerWorld,
  recordingPool,
  RULE_RESULT,
  startedBy,
  type TriggeredRun,
  type TriggerWorld,
} from './__fixtures__/trigger-world.js';
import { createTriggers } from './triggers.js';

type Options = Parameters<typeof createTriggers>[0];
type Triggers = ReturnType<typeof createTriggers>;
type Turn = 'endTimers' | 'refreshResults' | 'readEvents';

interface Cause {
  readonly type: string;
  readonly id: string;
}

interface TimerSeed {
  readonly property?: 'expiresAt' | 'reviewAt';
  readonly identifier?: string;
  /** The context of who sets it. */
  readonly by?: unknown;
}

/** A row of `catalog_change_event` about the end of a timer. */
interface TimerEvent {
  readonly occurred_at: Date;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly timer: { readonly property: string; readonly setSeq: string };
}

const ENDED = 'TIMER_PROPERTY_EXPIRED';
const ANA: Cause = { type: 'user', id: 'ana' };
const EVA: Cause = { type: 'user', id: 'eva' };
const AGENT: Cause = { type: 'agent', id: 'agent-1' };
const BROKEN = [
  '.diff.before.properties.result == "Passed"',
  '.diff.after.properties.result == "Not passed"',
];

let world: TriggerWorld;
let workflows: ReturnType<typeof createWorkflowService>;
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
  await world.forgetTimers();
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
async function untilDone(turn: Turn): Promise<void> {
  const triggers = triggersOf();
  for (let count = 0; count < 40; count += 1) {
    const { options, errors } = round();
    const hasMore = await triggers[turn](options);
    expect(errors).toEqual([]);
    if (!hasMore) return;
  }
  throw new Error('the rounds do not end');
}
const endTimers = () => untilDone('endTimers');
const refresh = () => untilDone('refreshResults');
const read = () => untilDone('readEvents');

const pass = (ms: number): void => {
  clock.at = after(clock.at, ms);
};

const as = (tenantId: string, actor: Cause & { readonly onBehalfOf?: Cause }) => ({
  ...world.admin(tenantId),
  actor,
});

/** A timer of the service `api`, or of another, that ends `ms` after the clock. Returns its date. */
async function setTimer(
  tenantId: string,
  ms = minutes(1),
  { property = 'expiresAt', identifier = 'api', by = world.admin(tenantId) }: TimerSeed = {},
): Promise<string> {
  const date = after(clock.at, ms).toISOString();
  await world.change(tenantId, { [property]: date }, { identifier, by });
  return date;
}

/** The ends of its timers, the oldest first. */
async function endsOf(tenantId: string): Promise<readonly TimerEvent[]> {
  const { rows } = await world.db.owner.query<TimerEvent>(
    `select occurred_at, actor_type, actor_id, snapshot -> 'timer' as timer
       from catalog_change_event
      where tenant_id = $1 and action = 'timer_expired' order by seq`,
    [tenantId],
  );
  return rows;
}

async function timersLeft(tenantId: string): Promise<number> {
  const { rows } = await world.db.owner.query('select 1 from catalog_timer where tenant_id = $1', [
    tenantId,
  ]);
  return rows.length;
}

const onEnd = (options: NonNullable<Parameters<typeof onEvent>[1]> = {}, identifier = 'ended') =>
  onEvent(identifier, { type: ENDED, ...options });

type CausedRun = TriggeredRun & {
  readonly caused_by: readonly Cause[] | null;
  readonly cause_unknown: boolean;
};

const runsOf = async (tenantId: string) =>
  (await world.runsOf(tenantId)) as unknown as readonly CausedRun[];

const startedIn = async (tenantId: string): Promise<readonly string[]> =>
  (await runsOf(tenantId)).map(({ trigger }) => trigger).sort();

async function onlyRun(tenantId: string): Promise<CausedRun> {
  const [run, ...others] = await runsOf(tenantId);
  if (run === undefined || others.length > 0) throw new Error('there is not one run');
  return run;
}

/** In an order of their own: the contract gives none. */
const sorted = (causes: readonly Cause[] | null) =>
  causes && [...causes].sort((a, b) => a.id.localeCompare(b.id));

async function causeOf(tenantId: string) {
  const { caused_by, chain } = await onlyRun(tenantId);
  return { causedBy: sorted(caused_by), chain };
}

/** Who writes as this run of `workflow`. */
const asRun = (tenantId: string, workflow: string, runId: string) =>
  workflowPrincipal({
    tenantId,
    workflow,
    runId,
    definition: parseDefinition(startedBy(onEvent('changed'))),
  });

/**
 * Who writes as a run that `causedBy` caused after `chain` others: null for a schedule. Nobody launched
 * it by hand. The write says the cause, as the node that writes an entity does.
 */
async function runBy(
  tenantId: string,
  chain: number,
  causedBy: readonly Cause[] | null,
  isUnknown = false,
) {
  const writer = await world.db.workflow({ tenantId, identifier: 'writer' });
  const runId = await world.db.run(writer, { state: 'running', createdAt: new Date() });
  await world.db.owner.query(
    'update workflow_run set chain = $2, caused_by = $3, cause_unknown = $4 where id = $1',
    [runId, chain, causedBy && JSON.stringify(causedBy), isUnknown],
  );
  return {
    ...asRun(tenantId, 'writer', runId),
    cause: { by: causedBy, unknown: isUnknown },
  };
}

/** Deletes the run of `runBy`, alone or with its workflow. */
async function forgetWriter(tenantId: string, what: 'run' | 'workflow'): Promise<void> {
  const { rowCount } = await world.db.owner.query(
    what === 'workflow'
      ? `delete from workflow where tenant_id = $1 and identifier = 'writer'`
      : `delete from workflow_run where tenant_id = $1 and workflow_id in (
           select id from workflow where tenant_id = $1 and identifier = 'writer')`,
    [tenantId],
  );
  expect(rowCount).toBe(1);
}

/** Executes every run that waits for a worker. */
async function executeAll(executors: NodeExecutors): Promise<void> {
  const queue = createRunQueue({ pool: world.db.workers[0] });
  const unexpected: unknown[] = [];
  for (;;) {
    const run = await queue.take({ leaseMs: minutes(2), perTenant: 100 });
    if (run === null) break;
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
  }
  expect(unexpected).toEqual([]);
}

/**
 * A scorecard with two rules. The first one breaks when `expiresAt` comes: its date is of the last day
 * from then on. The second one breaks without a tier.
 */
const addScorecard = (tenantId: string) =>
  world.scorecards.create(world.admin(tenantId), {
    blueprint: 'service',
    identifier: 'production',
    title: 'Production',
    rules: [
      {
        identifier: 'in-time',
        title: 'In time',
        level: 'Silver',
        query: {
          combinator: 'and',
          conditions: [
            { property: 'expiresAt', operator: 'notBetween', value: { preset: 'lastDay' } },
          ],
        },
      },
      {
        identifier: 'has-tier',
        title: 'Has a tier',
        level: 'Silver',
        query: { combinator: 'and', conditions: [{ property: 'tier', operator: 'isNotEmpty' }] },
      },
    ],
  });

const onBroken = onEvent('broken', { blueprint: RULE_RESULT, condition: BROKEN });

/** With the scorecard, and a workflow that starts when a rule breaks. */
async function tenantWithRule(definition = startedBy(onBroken)): Promise<string> {
  const tenantId = await world.tenant();
  await addScorecard(tenantId);
  await workflows.create(world.admin(tenantId), { definition });
  return tenantId;
}

describe('3.3, 3.4 the turns', () => {
  it('the timers of each organization that ended have one event each, and nothing else', async () => {
    const tenants = [await world.tenant(), await world.tenant()];
    const seqs = new Map<string, string>();
    for (const tenantId of tenants) {
      await setTimer(tenantId);
      seqs.set(tenantId, await world.lastSeq(tenantId));
      await setTimer(tenantId, 2 * HOUR, { property: 'reviewAt' });
    }

    pass(minutes(2));
    await endTimers();
    await endTimers();

    for (const tenantId of tenants) {
      expect(await endsOf(tenantId)).toMatchObject([
        {
          occurred_at: clock.at,
          actor_type: 'system',
          actor_id: 'timers',
          timer: { property: 'expiresAt', setSeq: seqs.get(tenantId) },
        },
      ]);
      expect(await timersLeft(tenantId)).toBe(1);
    }
  });

  it('an organization with no timer, or with none that ended, has no turn', async () => {
    await world.tenant();
    const waiting = await world.tenant();
    await setTimer(waiting, minutes(10));
    pass(minutes(9));
    const { pool, statements } = recordingPool(world.db.app);
    const { options, errors } = round();

    expect(await triggersOf({ pool }).endTimers(options)).toBe(false);

    expect(statements).toEqual([]);
    expect(errors).toEqual([]);
    expect(await timersLeft(waiting)).toBe(1);
  });

  it('one that is being deleted has no turn, and one that was kept does', async () => {
    const [deleted, kept] = [await world.tenant(), await world.tenant()];
    for (const tenantId of [deleted, kept]) await setTimer(tenantId);
    await world.db.deletionMarker(deleted, 'pending');
    await world.db.deletionMarker(kept, 'cancelled');

    pass(minutes(2));
    await endTimers();

    expect(await endsOf(kept)).toHaveLength(1);
    expect(await endsOf(deleted)).toEqual([]);
    expect(await timersLeft(deleted)).toBe(1);
  });

  it('201 timers of one organization end in one round', async () => {
    const tenantId = await world.tenant();
    for (let count = 0; count < 201; count += 1) {
      await setTimer(tenantId, minutes(1), { identifier: `service-${String(count)}` });
    }
    pass(minutes(2));
    const { options, errors } = round();

    expect(await triggersOf().endTimers(options)).toBe(false);

    expect(errors).toEqual([]);
    expect(await endsOf(tenantId)).toHaveLength(201);
    expect(await timersLeft(tenantId)).toBe(0);
  }, 60_000);

  it('two workers at the same time: the timer ends once, and one run starts', async () => {
    const tenantId = await world.tenant();
    await world.publish(tenantId, [onEnd()]);
    await setTimer(tenantId);
    pass(minutes(2));
    const { options, errors } = round();

    await Promise.all([triggersOf().endTimers(options), triggersOf().endTimers(options)]);
    await endTimers();
    await read();

    expect(errors).toEqual([]);
    expect(await endsOf(tenantId)).toHaveLength(1);
    expect(await runsOf(tenantId)).toHaveLength(1);
  });

  it('after a stop of 30 hours, the run of a timer that ended at its start is not skipped', async () => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [onEnd()]);
    await setTimer(tenantId);

    pass(minutes(1) + 30 * HOUR);
    await endTimers();
    await read();

    expect((await onlyRun(tenantId)).trigger_output).toMatchObject({
      event: { occurredAt: clock.at.toISOString() },
    });
    expect((await world.workflowRow(target)).skipped_events).toBe(0);
  });

  it('an error of one organization is reported, and the others go on', async () => {
    const [first, broken, last] = [
      await world.tenant(),
      await world.tenant(),
      await world.tenant(),
    ];
    for (const tenantId of [first, broken, last]) await setTimer(tenantId);
    pass(minutes(2));
    const error = new Error('the database is down');
    const { options, errors } = round();

    await triggersOf({ pool: failingPool(world.db.app, broken, error) }).endTimers(options);

    expect(errors).toEqual([error]);
    for (const tenantId of [first, last]) expect(await endsOf(tenantId)).toHaveLength(1);
    expect(await endsOf(broken)).toEqual([]);

    // The next round does what it could not.
    await endTimers();
    expect(await endsOf(broken)).toHaveLength(1);
  });

  it('the turns rotate: who had one goes to the end of the line', async () => {
    const tenants = [await world.tenant(), await world.tenant(), await world.tenant()].sort();
    const [first = '', second = '', last = ''] = tenants;
    for (const tenantId of [first, second]) await setTimer(tenantId);
    // Every turn fails with the name of its organization, so all of them still have something to do.
    const pool = tenants.reduce(
      (inner, tenantId) => failingPool(inner, tenantId, new Error(tenantId)),
      world.db.app,
    );
    const triggers = triggersOf({ pool });
    const turns = async (): Promise<readonly string[]> => {
      const { options, errors } = round();
      await triggers.endTimers(options);
      return errors.map((error) => (error as Error).message);
    };
    pass(minutes(2));

    const before = await turns();
    expect([...before].sort()).toEqual([first, second]);

    await setTimer(last);
    pass(minutes(2));
    expect(await turns()).toEqual([last, ...before]);
  });

  it('a process that stops starts no turn', async () => {
    const tenantId = await world.tenant();
    await setTimer(tenantId);
    pass(minutes(2));

    await triggersOf().endTimers(round(AbortSignal.abort()).options);
    expect(await endsOf(tenantId)).toEqual([]);

    await endTimers();
    expect(await endsOf(tenantId)).toHaveLength(1);
  });
});

describe('3.5 the trigger', () => {
  it('An access that ends: the workflow runs once, and that access is deleted', async () => {
    const tenantId = await world.tenant();
    await world.change(tenantId, {}, { identifier: 'other' });
    await world.publish(tenantId, [onEnd()]);
    await setTimer(tenantId);
    const { executors } = fakeExecutors({
      write: async ({ context: { run } }) => {
        const { identifier } = (run.triggerOutput as { event: { identifier: string } }).event;
        const by = asRun(tenantId, run.workflow.identifier, run.id);
        await world.entities.delete(by, { blueprint: 'service', identifier });
        return { state: 'succeeded', output: {} };
      },
    });

    pass(minutes(2));
    for (let count = 0; count < 2; count += 1) {
      await endTimers();
      await read();
      await executeAll(executors);
    }

    expect(await onlyRun(tenantId)).toMatchObject({ trigger: 'ended', state: 'succeeded' });
    const { items } = await world.entities.list(world.admin(tenantId), { blueprint: 'service' });
    expect(items.map(({ identifier }) => identifier)).toEqual(['other']);
  });

  it('it is about every timer of the blueprint, or only about the one that it names', async () => {
    const tenantId = await world.tenant();
    await world.publish(tenantId, [
      onEnd({}, 'all'),
      onEnd({ property: 'expiresAt' }, 'expires'),
      onEnd({ property: 'reviewAt' }, 'reviews'),
      onEnd({ blueprint: 'release' }, 'other-blueprint'),
    ]);
    await setTimer(tenantId, minutes(1));
    await setTimer(tenantId, minutes(5), { property: 'reviewAt' });

    pass(minutes(2));
    await endTimers();
    await read();
    expect(await startedIn(tenantId)).toEqual(['all', 'expires']);

    pass(minutes(4));
    await endTimers();
    await read();
    expect(await startedIn(tenantId)).toEqual(['all', 'all', 'expires', 'reviews']);
  });

  it('A workflow for any change: it does not start when a timer ends', async () => {
    const tenantId = await world.tenant();
    await setTimer(tenantId);
    await world.publish(tenantId, [
      onEvent('any', { type: 'ANY_ENTITY_CHANGE' }),
      onEvent('created', { type: 'ENTITY_CREATED' }),
      onEvent('updated', { type: 'ENTITY_UPDATED' }),
      onEvent('deleted', { type: 'ENTITY_DELETED' }),
      onEnd(),
    ]);

    pass(minutes(2));
    await endTimers();
    await read();

    expect(await startedIn(tenantId)).toEqual(['ended']);
  });

  it('a condition reads the entity and the name of the property', async () => {
    const tenantId = await world.tenant();
    const when = (identifier: string, code: string) => onEnd({ condition: [code] }, identifier);
    await world.publish(tenantId, [
      when('gold', '.diff.after.properties.tier == "gold"'),
      when('silver', '.diff.after.properties.tier == "silver"'),
      when('expires', '.event.property == "expiresAt"'),
      when('reviews', '.event.property == "reviewAt"'),
    ]);
    await setTimer(tenantId);

    pass(minutes(2));
    await endTimers();
    await read();

    expect(await startedIn(tenantId)).toEqual(['expires', 'gold']);
  });

  it('the output has the property and the entity, and the next change has the entity before it', async () => {
    const tenantId = await world.tenant();
    const expiresAt = await setTimer(tenantId);
    await world.publish(tenantId, [onEnd(), onEvent('updated')]);

    pass(minutes(2));
    await endTimers();
    await world.change(tenantId, { tier: 'silver' });
    await read();

    const service = (properties: Json) => ({
      identifier: 'api',
      blueprint: 'service',
      title: 'Api',
      icon: null,
      properties,
      relations: {},
      status: null,
    });
    const gold = service({ tier: 'gold', language: 'go', expiresAt });
    const [ended, updated, ...others] = await runsOf(tenantId);
    expect(others).toEqual([]);
    // All of it: nothing says who set the timer.
    expect(ended?.trigger_output).toEqual({
      event: {
        type: ENDED,
        blueprint: 'service',
        identifier: 'api',
        occurredAt: clock.at.toISOString(),
        property: 'expiresAt',
      },
      diff: { before: null, after: gold },
    });
    expect(updated?.trigger_output).toEqual({
      event: {
        type: 'ENTITY_UPDATED',
        blueprint: 'service',
        identifier: 'api',
        occurredAt: expect.any(String) as string,
      },
      diff: { before: gold, after: service({ tier: 'silver', language: 'go', expiresAt }) },
    });
  });
});

describe('3.6 who caused it', () => {
  it.each([
    ['a person', ANA, [ANA]],
    ['an agent on behalf of a person', { ...AGENT, onBehalfOf: ANA }, [AGENT, ANA]],
  ])('%s that set the timer is the cause, and not the time', async (_who, actor, causedBy) => {
    const tenantId = await world.tenant();
    await world.publish(tenantId, [onEnd()]);
    await setTimer(tenantId, minutes(1), { by: as(tenantId, actor) });

    pass(minutes(2));
    await endTimers();
    await read();

    expect(await causeOf(tenantId)).toEqual({ causedBy, chain: 0 });
  });

  it('who changes something else, with the same date, is not the cause', async () => {
    const tenantId = await world.tenant();
    await world.publish(tenantId, [onEnd()]);
    const expiresAt = await setTimer(tenantId, minutes(1), { by: as(tenantId, ANA) });
    await world.change(tenantId, { tier: 'silver', expiresAt }, { by: as(tenantId, EVA) });

    pass(minutes(2));
    await endTimers();
    await read();

    expect(await causeOf(tenantId)).toEqual({ causedBy: [ANA], chain: 0 });
  });

  it('two people whose timers end together are both the cause of a rule that breaks', async () => {
    const tenantId = await tenantWithRule();
    await setTimer(tenantId, minutes(1), { by: as(tenantId, ANA) });
    await setTimer(tenantId, minutes(1), { property: 'reviewAt', by: as(tenantId, EVA) });
    await refresh();

    pass(minutes(2));
    await endTimers();
    await refresh();
    await read();

    expect(await causeOf(tenantId)).toEqual({ causedBy: [ANA, EVA], chain: 0 });
  });

  /** `trigger` leads to a question for the members, and an approval to `write`. */
  const asking = (trigger: Json): Json => {
    const outlet = (identifier: string) => ({
      evaluationMethod: 'button',
      identifier,
      numOfResponders: 1,
    });
    const ask = {
      identifier: 'ask',
      config: {
        type: 'INPUT',
        description: 'Go on?',
        userInputs: {
          properties: {},
          buttons: [
            { identifier: 'approve', label: 'Approve', variant: 'primary' },
            { identifier: 'reject', label: 'Reject', variant: 'danger' },
          ],
        },
        outlets: [outlet('approve'), outlet('reject')],
        responders: { roles: ['member'] },
      },
    };
    return graph(
      [trigger, ask, entity('write')],
      [
        link(trigger['identifier'] as string, 'ask'),
        link('ask', 'write', { sourceOutletIdentifier: 'approve' }),
      ],
    );
  };

  /** Ana cannot answer what the only run asks, as if it did not exist, and Eva can. */
  async function expectOnlyEvaApproves(tenantId: string): Promise<void> {
    await executeAll({ ...fakeExecutors().executors, INPUT: createInputExecutor() });
    const run = await onlyRun(tenantId);
    expect(run).toMatchObject({ state: 'waiting', caused_by: [ANA] });
    const request = (await world.db.nodesOf(run.id))['ask']?.id ?? '';
    const inputs = createWorkflowInputService({ pool: world.db.app, authz: world.authz });
    const approve = (actor: Cause) =>
      inputs.respond(
        { tenantId, actor, principal: { roles: ['member'], teams: [] } },
        { request, button: 'approve', inputs: {} },
      );

    await expect(approve(ANA)).rejects.toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    expect(await approve(EVA)).toEqual({ decided: true });
  }

  it('Somebody sets a timer to approve their own run: they cannot, and somebody else can', async () => {
    const tenantId = await world.tenant();
    await workflows.create(world.admin(tenantId), { definition: asking(onEnd()) });
    await setTimer(tenantId, 1_000, { by: as(tenantId, ANA) });

    pass(2_000);
    await endTimers();
    await read();

    await expectOnlyEvaApproves(tenantId);
  });

  it('Through a rule: who set the timer that breaks it cannot approve the run', async () => {
    const tenantId = await tenantWithRule(asking(onBroken));
    await setTimer(tenantId, minutes(1), { by: as(tenantId, ANA) });
    // So what set the timer is not one of the changes behind the result.
    await refresh();
    await read();
    expect(await runsOf(tenantId)).toEqual([]);

    pass(minutes(2));
    await endTimers();
    await refresh();
    await read();

    await expectOnlyEvaApproves(tenantId);
  });

  describe('a run set the timer, and is gone when it ends', () => {
    it.each(['run', 'workflow'] as const)(
      'the %s was deleted: who caused it cannot approve, and somebody else can',
      async (what) => {
        const tenantId = await world.tenant();
        await workflows.create(world.admin(tenantId), { definition: asking(onEnd()) });
        await setTimer(tenantId, minutes(1), { by: await runBy(tenantId, 0, [ANA]) });
        await forgetWriter(tenantId, what);

        pass(minutes(2));
        await endTimers();
        await read();

        await expectOnlyEvaApproves(tenantId);
      },
    );

    it.each(['run', 'workflow'] as const)(
      'the %s was deleted, through a rule: the same',
      async (what) => {
        const tenantId = await tenantWithRule(asking(onBroken));
        await setTimer(tenantId, minutes(1), { by: await runBy(tenantId, 0, [ANA]) });
        await refresh();
        await read();
        await forgetWriter(tenantId, what);

        pass(minutes(2));
        await endTimers();
        await refresh();
        await read();

        await expectOnlyEvaApproves(tenantId);
      },
    );

    it.each([
      ['somebody not known, with a person', [ANA], true],
      ['nobody known', null, true],
      ['nobody, for a schedule', null, false],
    ] as const)('%s: it stays so', async (_who, causedBy, isUnknown) => {
      const tenantId = await world.tenant();
      await world.publish(tenantId, [onEnd()]);
      await setTimer(tenantId, minutes(1), {
        by: await runBy(tenantId, 0, causedBy, isUnknown),
      });
      await forgetWriter(tenantId, 'run');

      pass(minutes(2));
      await endTimers();
      await read();

      const { caused_by, cause_unknown } = await onlyRun(tenantId);
      expect({ caused_by, cause_unknown }).toEqual({
        caused_by: causedBy,
        cause_unknown: isUnknown,
      });
    });
  });

  it('somebody joined the cause of the run after it set the timer: the run has the last word', async () => {
    const tenantId = await world.tenant();
    await world.publish(tenantId, [onEnd()]);
    await setTimer(tenantId, minutes(1), { by: await runBy(tenantId, 0, [ANA]) });
    await world.db.owner.query(
      `update workflow_run set caused_by = $2, cause_unknown = true where tenant_id = $1`,
      [tenantId, JSON.stringify([ANA, EVA])],
    );

    pass(minutes(2));
    await endTimers();
    await read();

    const { caused_by, cause_unknown } = await onlyRun(tenantId);
    expect({ caused_by: sorted(caused_by), cause_unknown }).toEqual({
      caused_by: [ANA, EVA],
      cause_unknown: true,
    });
  });
});

describe('3.6 chains', () => {
  // A cause counts when it happened less than an hour before the event.
  const TIMES: readonly (readonly [minutes: number, chain: number])[] = [
    [2, 3],
    [59, 3],
    [61, 0],
  ];

  it.each(TIMES)(
    'a run set a timer that ends %i minutes later: the chain is %i, with the cause of that run',
    async (count, chain) => {
      const tenantId = await world.tenant();
      await world.publish(tenantId, [onEnd()]);
      const by = await runBy(tenantId, 2, [AGENT, ANA]);
      await setTimer(tenantId, minutes(count - 1), { by });

      pass(minutes(count));
      await endTimers();
      await read();

      expect(await causeOf(tenantId)).toEqual({ causedBy: [AGENT, ANA], chain });
    },
  );

  it.each(TIMES)(
    'the same through a rule that the end of the timer breaks, %i minutes later: %i',
    async (count, chain) => {
      const tenantId = await tenantWithRule();
      const by = await runBy(tenantId, 2, [AGENT, ANA]);
      await setTimer(tenantId, minutes(count - 1), { by });
      await refresh();

      pass(minutes(count));
      await endTimers();
      await refresh();
      await read();

      expect(await causeOf(tenantId)).toEqual({ causedBy: [AGENT, ANA], chain });
    },
  );

  it.each(TIMES)(
    'a rule that a change of a run broke, and that is seen %i minutes later: %i',
    async (count, chain) => {
      const tenantId = await tenantWithRule();
      await refresh();
      const by = await runBy(tenantId, 2, [ANA]);
      await world.change(tenantId, { tier: null }, { by });

      pass(minutes(count));
      await refresh();
      await read();

      expect(await causeOf(tenantId)).toEqual({ causedBy: [ANA], chain });
    },
  );

  /** A workflow that sets the timer that starts it, `ms` later each time, for seven rounds. */
  async function repeat(ms: number): Promise<readonly CausedRun[]> {
    const tenantId = await world.tenant();
    await world.publish(tenantId, [onEnd()]);
    const { executors } = fakeExecutors({
      write: async ({ context: { run } }) => {
        await setTimer(tenantId, ms, { by: asRun(tenantId, run.workflow.identifier, run.id) });
        return { state: 'succeeded', output: {} };
      },
    });
    await setTimer(tenantId, ms, { by: as(tenantId, ANA) });
    for (let count = 0; count < 7; count += 1) {
      pass(ms + minutes(1));
      await endTimers();
      await read();
      await executeAll(executors);
    }
    return runsOf(tenantId);
  }

  const succeeded = { state: 'succeeded', reason: null, caused_by: [ANA] };

  it('a timer of 1 minute that starts itself stops at the limit of a chain', async () => {
    expect(await repeat(minutes(1))).toMatchObject([
      ...[0, 1, 2, 3, 4].map((chain) => ({ ...succeeded, chain })),
      { state: 'failed', reason: 'chain_too_long', chain: 5, caused_by: [ANA] },
    ]);
  }, 60_000);

  it('one of 1 hour goes on, as a schedule', async () => {
    expect(await repeat(HOUR)).toMatchObject(
      Array.from({ length: 7 }, () => ({ ...succeeded, chain: 0 })),
    );
  }, 60_000);
});

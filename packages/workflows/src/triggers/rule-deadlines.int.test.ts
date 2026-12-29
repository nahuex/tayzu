/**
 * Integration tests for tasks 3.1 to 3.3 of 057-scorecard-deadlines (design D3): the turns of the
 * deadlines of the rules, and the runs that they start. As `tayzu_app` and `tayzu_workflows`, with the
 * real services, the real PostgreSQL and the real jq. The scenarios are of "A workflow starts with the
 * deadline of a rule" of `specs/workflows/spec.md`.
 *
 * What one step stores is tested with the catalog. The clock only moves when a test moves it.
 */
import { createJqRunner } from '@tayzu/expressions';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { graph, link, type Json } from '../definition/__fixtures__/definition.js';
import {
  after,
  type Clock,
  clockAt,
  entity,
  fakeExecutors,
  minutes,
} from '../engine/__fixtures__/engine-world.js';
import { executeRun } from '../engine/execute-run.js';
import { createRunStore } from '../engine/run-store.js';
import { createInputExecutor } from '../nodes/input.js';
import { createRunQueue } from '../queue/run-queue.js';
import { createFormRunners } from '../service/form-runners.js';
import { createWorkflowInputService } from '../service/workflow-inputs.js';
import { createWorkflowService } from '../service/workflows.js';
import {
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
type Turn = 'refreshDeadlines' | 'tellDeadlines' | 'readEvents';

interface Cause {
  readonly type: string;
  readonly id: string;
}
type CausedRun = TriggeredRun & {
  readonly caused_by: readonly Cause[] | null;
};

const DAY = 24 * HOUR;
const NOTICE = 'TIMER_PROPERTY_EXPIRED';
const HAS_OWNER = 'production:has-owner:api';
const MAX_UNREAD = 1000;
const ANA: Cause = { type: 'user', id: 'ana' };
const EVA: Cause = { type: 'user', id: 'eva' };
const TIME: Cause = { type: 'system', id: 'rule-results' };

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
  // No other organization has a turn.
  for (const table of ['deadline', 'deadline_walk', 'deadline_cursor']) {
    await world.db.owner.query(`delete from catalog_rule_${table}`);
  }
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
const look = () => untilDone('refreshDeadlines');
const read = () => untilDone('readEvents');
async function tellAndRead(): Promise<void> {
  await untilDone('tellDeadlines');
  await read();
}

const pass = (ms: number): void => {
  clock.at = after(clock.at, ms);
};
const as = (tenantId: string, actor: Cause) => ({ ...world.admin(tenantId), actor });

/** The scorecard `production`: 30 days for an owner, with these reminders, or no deadline. */
const cardOf = (remindDays: readonly number[] | null = [7]) => ({
  blueprint: 'service',
  identifier: 'production',
  title: 'Production',
  rules: [
    {
      identifier: 'has-owner',
      title: 'Has an owner',
      level: 'Silver',
      query: { combinator: 'and', conditions: [{ property: 'owner', operator: 'isNotEmpty' }] },
      ...(remindDays !== null && { deadline: { days: 30, remindDays: [...remindDays] } }),
    },
  ],
});

/** With that scorecard, and the service `api`, that has an owner. */
async function openTenant(remindDays?: readonly number[] | null): Promise<string> {
  const tenantId = await world.tenant();
  await world.change(tenantId, { owner: 'team-a' });
  await world.scorecards.create(world.admin(tenantId), cardOf(remindDays));
  await look();
  return tenantId;
}

type EventOptions = NonNullable<Parameters<typeof onEvent>[1]>;
const onNotice = (options: EventOptions = {}, identifier = 'noticed'): Json =>
  onEvent(identifier, { type: NOTICE, blueprint: RULE_RESULT, ...options });

/** As a person does it, with the service of the API. */
const publish = (tenantId: string, ...triggers: readonly Json[]) =>
  workflows.create(world.admin(tenantId), { definition: startedBy(...triggers) });

const setOwner = (tenantId: string, owner: string | null, by: Cause = ANA) =>
  world.change(tenantId, { owner }, { by: as(tenantId, by) });

/** The rule breaks now, and the loop sees it. */
async function breakRule(tenantId: string): Promise<void> {
  await setOwner(tenantId, null);
  await look();
  expect(await datesOf(tenantId), 'so that nothing waits for nothing').toBe(1);
}

/** With a workflow for every notice, and a rule that broke now. */
async function brokenTenant(definition = startedBy(onNotice())): Promise<string> {
  const tenantId = await openTenant();
  await workflows.create(world.admin(tenantId), { definition });
  await breakRule(tenantId);
  return tenantId;
}

async function datesOf(tenantId: string): Promise<number> {
  const { rows } = await world.db.owner.query(
    'select 1 from catalog_rule_deadline where tenant_id = $1',
    [tenantId],
  );
  return rows.length;
}

/** The property of each notice, the oldest first. */
async function noticesOf(tenantId: string): Promise<readonly string[]> {
  const { rows } = await world.db.owner.query<{ property: string }>(
    `select snapshot -> 'timer' ->> 'property' as property from catalog_change_event
      where tenant_id = $1 and resource_identifier = $2 order by seq`,
    [tenantId, HAS_OWNER],
  );
  return rows.map(({ property }) => property);
}

const runsOf = async (tenantId: string) =>
  (await world.runsOf(tenantId)) as unknown as readonly CausedRun[];
const startedIn = async (tenantId: string): Promise<readonly string[]> =>
  (await runsOf(tenantId)).map(({ trigger }) => trigger).sort();

async function onlyRun(tenantId: string): Promise<CausedRun> {
  const [run, ...others] = await runsOf(tenantId);
  if (run === undefined || others.length > 0) throw new Error('there is not one run');
  return run;
}

describe('3.1 the turns', () => {
  it('A reminder: the workflow runs once, and once more at the end', async () => {
    const tenantId = await brokenTenant();

    pass(23 * DAY - 1);
    await tellAndRead();
    expect(await runsOf(tenantId)).toEqual([]);

    pass(1);
    for (let count = 0; count < 2; count += 1) await tellAndRead();
    expect(await runsOf(tenantId)).toHaveLength(1);

    pass(7 * DAY);
    for (let count = 0; count < 2; count += 1) await tellAndRead();
    expect(await runsOf(tenantId)).toHaveLength(2);
    expect(await noticesOf(tenantId)).toEqual(['reminder_date', 'due_date']);
  });

  it('Repaired in time, with 8 days left: nothing starts', async () => {
    const tenantId = await brokenTenant();
    pass(22 * DAY);
    await setOwner(tenantId, 'team-b');
    await look();

    for (const days of [1, 7]) {
      pass(days * DAY);
      await tellAndRead();
    }

    expect(await runsOf(tenantId)).toEqual([]);
  });

  it('Tayzu was stopped while two reminders passed: the workflow runs once for both', async () => {
    const tenantId = await openTenant([7, 6]);
    await publish(tenantId, onNotice());
    await breakRule(tenantId);

    pass(25 * DAY);
    await tellAndRead();

    // Its event is of now, so it is not too old.
    expect((await onlyRun(tenantId)).trigger_output).toMatchObject({
      event: { property: 'reminder_date', occurredAt: clock.at.toISOString() },
    });
  });

  it.each<[string, readonly Json[]]>([
    ['no workflow', []],
    ['one that is not published', [onNotice({ published: false })]],
    [
      'one for the results and one for the services',
      [onEvent('result', { blueprint: RULE_RESULT }), onEvent('service')],
    ],
  ])('with %s there are dates and no event, and later nothing of before', async (_, triggers) => {
    const tenantId = await openTenant();
    if (triggers.length > 0) await publish(tenantId, ...triggers);
    await breakRule(tenantId);

    pass(23 * DAY);
    await tellAndRead();
    expect(await datesOf(tenantId)).toBe(1);
    expect(await noticesOf(tenantId)).toEqual([]);

    await workflows.create(world.admin(tenantId), {
      definition: { ...startedBy(onNotice()), identifier: 'later' },
    });
    await tellAndRead();
    expect(await noticesOf(tenantId)).toEqual([]);

    pass(7 * DAY);
    await tellAndRead();
    expect(await noticesOf(tenantId)).toEqual(['due_date']);
  });

  it('an organization with nothing to tell yet has no turn', async () => {
    const tenantId = await brokenTenant();
    pass(22 * DAY);
    const { pool, statements } = recordingPool(world.db.app);
    const { options, errors } = round();

    expect(await triggersOf({ pool }).tellDeadlines(options)).toBe(false);

    expect(statements).toEqual([]);
    expect(errors).toEqual([]);
    expect(await datesOf(tenantId)).toBe(1);
  });

  it('one that is being deleted has no turn, and one that was kept does', async () => {
    const [deleted, kept] = [await brokenTenant(), await brokenTenant()];
    await world.db.deletionMarker(deleted, 'pending');
    await world.db.deletionMarker(kept, 'cancelled');
    for (const tenantId of [deleted, kept]) await setOwner(tenantId, 'team-b');

    await look();
    expect([await datesOf(deleted), await datesOf(kept)]).toEqual([1, 0]);

    await setOwner(kept, null);
    await look();
    pass(23 * DAY);
    await untilDone('tellDeadlines');
    expect(await noticesOf(kept)).toEqual(['reminder_date']);
    expect(await noticesOf(deleted)).toEqual([]);
  });

  it('a process that stops starts no turn', async () => {
    const tenantId = await brokenTenant();
    pass(23 * DAY);

    await triggersOf().tellDeadlines(round(AbortSignal.abort()).options);
    expect(await noticesOf(tenantId)).toEqual([]);

    await untilDone('tellDeadlines');
    expect(await noticesOf(tenantId)).toEqual(['reminder_date']);
  });

  it.each([
    ['results', 'updated'],
    ['notices', 'timer_expired'],
  ] as const)(
    'waits while 1,000 %s are unread, and goes on after they are read',
    async (_, action) => {
      const tenantId = await brokenTenant();
      await read();
      expect(await world.cursorOf(tenantId)).toBe(await world.lastSeq(tenantId));
      await world.seedChanges(tenantId, {
        count: MAX_UNREAD,
        kind: 'rule_result',
        blueprint: RULE_RESULT,
        identifier: 'production:seeded:api',
        action,
      });
      pass(23 * DAY);
      const { options, errors } = round();

      // There is nothing that it can do now.
      expect(await triggersOf().tellDeadlines(options)).toBe(false);
      expect(errors).toEqual([]);
      expect(await noticesOf(tenantId)).toEqual([]);

      await world.db.owner.query(
        'update workflow_event_cursor set last_seq = last_seq + 1 where tenant_id = $1',
        [tenantId],
      );
      await untilDone('tellDeadlines');
      expect(await noticesOf(tenantId)).toEqual(['reminder_date']);
    },
  );
});

describe('3.2 the trigger', () => {
  it('it is about both notices, or only about the one that it names', async () => {
    const tenantId = await brokenTenant(
      startedBy(
        onNotice({}, 'both'),
        onNotice({ property: 'reminder_date' }, 'reminder'),
        onNotice({ property: 'due_date' }, 'due'),
      ),
    );

    pass(23 * DAY);
    await tellAndRead();
    expect(await startedIn(tenantId)).toEqual(['both', 'reminder']);

    pass(7 * DAY);
    await tellAndRead();
    expect(await startedIn(tenantId)).toEqual(['both', 'both', 'due', 'reminder']);
  });

  it('the output has the service, the rule and the date', async () => {
    const tenantId = await brokenTenant();
    const since = clock.at;

    pass(23 * DAY);
    await tellAndRead();

    const run = await onlyRun(tenantId);
    expect(run).toMatchObject({ trigger: 'noticed', trigger_type: 'event', chain: 0 });
    // All of it: nothing says who broke the rule.
    expect(run.trigger_output).toEqual({
      event: {
        type: NOTICE,
        blueprint: RULE_RESULT,
        identifier: HAS_OWNER,
        occurredAt: clock.at.toISOString(),
        property: 'reminder_date',
      },
      diff: {
        before: null,
        after: {
          identifier: HAS_OWNER,
          blueprint: RULE_RESULT,
          title: 'Has an owner',
          icon: null,
          properties: {
            blueprint: 'service',
            entity: 'api',
            scorecard: 'production',
            rule: 'has-owner',
            level: 'Silver',
            result: 'Not passed',
            result_last_change: since.toISOString(),
            due_date: after(since, 30 * DAY).toISOString(),
            days_left: 7,
          },
          relations: {},
          status: null,
        },
      },
      impactedEntity: {
        identifier: 'api',
        blueprint: 'service',
        title: 'Api',
        icon: null,
        properties: { tier: 'gold', language: 'go' },
        relations: {},
        status: null,
      },
    });
  });

  it('a condition reads the days that are left and the service', async () => {
    const when = (identifier: string, code: string) => onNotice({ condition: [code] }, identifier);
    const tenantId = await brokenTenant(
      startedBy(
        when('week', '.diff.after.properties.days_left == 7'),
        when('late', '.diff.after.properties.days_left == 0'),
        when('gold', '.impactedEntity.properties.tier == "gold"'),
        when('silver', '.impactedEntity.properties.tier == "silver"'),
      ),
    );

    pass(23 * DAY);
    await tellAndRead();

    expect(await startedIn(tenantId)).toEqual(['gold', 'week']);
  });

  it('A workflow for any change of the results or of the services does not start', async () => {
    const tenantId = await brokenTenant(
      startedBy(
        onEvent('any', { type: 'ANY_ENTITY_CHANGE', blueprint: RULE_RESULT }),
        onEvent('updated', { blueprint: RULE_RESULT }),
        onEvent('timer', { type: NOTICE }),
        onNotice(),
      ),
    );
    await read();
    const before = await startedIn(tenantId);

    for (const days of [23, 7]) {
      pass(days * DAY);
      await tellAndRead();
    }

    expect(before).toEqual([]);
    expect(await startedIn(tenantId)).toEqual(['noticed', 'noticed']);
  });
});

describe('3.3 who caused it', () => {
  async function causeOf(tenantId: string) {
    pass(23 * DAY);
    await tellAndRead();
    const { caused_by, chain } = await onlyRun(tenantId);
    return {
      causedBy: caused_by && [...caused_by].sort((a, b) => a.id.localeCompare(b.id)),
      chain,
    };
  }

  /** A question for the members, and an approval leads to `write`. */
  function asking(): Json {
    const button = (identifier: string, variant: string) => ({
      identifier,
      label: identifier,
      variant,
    });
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
          buttons: [button('approve', 'primary'), button('reject', 'danger')],
        },
        outlets: [outlet('approve'), outlet('reject')],
        responders: { roles: ['member'] },
      },
    };
    return graph(
      [onNotice(), ask, entity('write')],
      [link('noticed', 'ask'), link('ask', 'write', { sourceOutletIdentifier: 'approve' })],
    );
  }

  /** Executes the run that waits for a worker. */
  async function executeNext(): Promise<void> {
    const queue = createRunQueue({ pool: world.db.workers[0] });
    const run = await queue.take({ leaseMs: minutes(2), perTenant: 100 });
    if (run === null) throw new Error('no run waits');
    const unexpected: unknown[] = [];
    try {
      await executeRun(run, {
        queue,
        store: createRunStore({ pool: world.db.app }),
        executors: { ...fakeExecutors().executors, INPUT: createInputExecutor() },
        jqFactory: createJqRunner,
        leaseMs: minutes(2),
        signal: new AbortController().signal,
        onUnexpected: (error) => unexpected.push(error),
      });
    } finally {
      queue.leave(run);
    }
    expect(unexpected).toEqual([]);
  }

  it('who broke the rule cannot approve what the run asks, and somebody else can', async () => {
    const tenantId = await brokenTenant(asking());
    expect(await causeOf(tenantId)).toEqual({ causedBy: [ANA], chain: 0 });

    await executeNext();
    const { id, state } = await onlyRun(tenantId);
    expect(state).toBe('waiting');
    const request = (await world.db.nodesOf(id))['ask']?.id ?? '';
    const inputs = createWorkflowInputService({ pool: world.db.app, authz: world.authz });
    const approve = (actor: Cause) =>
      inputs.respond(
        { tenantId, actor, principal: { roles: ['member'], teams: [] } },
        { request, button: 'approve', inputs: {} },
      );

    await expect(approve(ANA)).rejects.toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    expect(await approve(EVA)).toEqual({ decided: true });
  });

  it('who changes something else later is not the cause', async () => {
    const tenantId = await brokenTenant();
    pass(DAY);
    await world.change(tenantId, { tier: 'silver' }, { by: as(tenantId, EVA) });
    await look();
    pass(-DAY);

    expect(await causeOf(tenantId)).toEqual({ causedBy: [ANA], chain: 0 });
  });

  it.each([
    [49, 50],
    [50, null],
  ])('with who broke it and %i more', async (count, known) => {
    const tenantId = await openTenant();
    await publish(tenantId, onNotice());
    await setOwner(tenantId, null);
    await world.seedChanges(tenantId, { count, actor: 'each' });
    await look();

    const { causedBy, chain } = await causeOf(tenantId);
    expect({ known: causedBy?.length ?? null, chain }).toEqual({ known, chain: 0 });
  });

  it('after a deadline is added to a rule that was already broken, only the time is', async () => {
    const tenantId = await openTenant(null);
    await publish(tenantId, onNotice());
    await setOwner(tenantId, null);
    await look();
    expect(await datesOf(tenantId)).toBe(0);

    await world.scorecards.update(as(tenantId, EVA), {
      ...cardOf(),
      scorecard: 'production',
      expectedVersion: 1,
    });
    pass(HOUR);
    await look();
    expect(await datesOf(tenantId)).toBe(1);

    expect(await causeOf(tenantId)).toEqual({ causedBy: [TIME], chain: 0 });
  });
});

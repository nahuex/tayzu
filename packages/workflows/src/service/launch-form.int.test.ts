/**
 * Integration tests for tasks 4.1 to 4.3 of 010-workflow-self-service-forms (design D1, D4, D5): a
 * launch evaluates the form again. They cover "A form answers to what is written" and "A list of
 * entities can have a filter" of `specs/workflows/spec.md`.
 */
import { ExpressionError, type JqRunner } from '@tayzu/expressions';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  answer,
  codeOf,
  openWorkflowWorld,
  person,
  simple,
  WORKFLOW,
  type Caller,
  type Workflows,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import {
  ENVIRONMENT,
  ENVIRONMENTS,
  FOR_MEMBERS,
  MAKER,
  ofService,
  openFormTenant,
  query,
  RANGE,
  REASON,
  rule,
  RULE,
  SERVICE,
  TEXT,
} from './__fixtures__/forms.js';
import { ago, openManagedRuns, type ManagedRuns } from './__fixtures__/managed-runs.js';
import {
  createdByPlan,
  observedAuthz,
} from '../../../catalog/src/service/__fixtures__/entities-query-helpers.js';
import { MARKER, type Json } from '../definition/__fixtures__/definition.js';
import type { FormRunners } from './form-runners.js';

const MEMBER = { role: 'member' } as const;
const ANA = 'ana@example.com';
const INVALID = 'WORKFLOW_INPUT_INVALID';
const OVER = 'CATALOG_LIMIT_EXCEEDED';

let world: WorkflowWorld;
let runs: ManagedRuns;

beforeAll(async () => {
  world = openWorkflowWorld();
  runs = openManagedRuns();
  await world.prepare();
});
beforeEach(async () => {
  await world.reset();
});
afterAll(async () => {
  await runs.close();
  await world.close();
});

const workflowOf = (userInputs: Json, config: Json = {}): Json =>
  simple(WORKFLOW, { userInputs, ...FOR_MEMBERS, ...config });

/** Its forms name nothing of the catalog. Returns somebody who may only launch it. */
async function memberWith(userInputs: Json, config: Json = {}): Promise<Caller> {
  const tenantId = world.newTenant();
  await world.seedWorkflows(tenantId, workflowOf(userInputs, config));
  return person(tenantId, { ...MEMBER, userIdentifier: ANA });
}

const launch = (caller: Caller, inputs: Json = {}, from: Workflows = world.workflows) =>
  from.run(caller, { workflow: WORKFLOW, trigger: 'form', inputs });

const formOf = (caller: Caller, inputs: Json = {}, from: Workflows = world.workflows) =>
  from.getForm(caller, { workflow: WORKFLOW, trigger: 'form', inputs });

const storedRuns = async ({ tenantId }: Caller) => (await world.stored(tenantId)).runs;

/** Refused only at `path`, and there is no run. Returns the issue. */
async function expectRefused(
  caller: Caller,
  inputs: Json,
  path: string,
  from?: Workflows,
): Promise<Json> {
  const given = await answer(launch(caller, inputs, from));
  expect(given).toMatchObject({ code: INVALID, issues: [{ path }] });
  const issues = given['issues'] as Json[];
  expect(issues).toHaveLength(1);
  expect(await storedRuns(caller)).toEqual([]);
  expect((await world.events()).security).toEqual([]);
  return issues[0] ?? {};
}

/** What the only run of the tenant got. */
async function launched(caller: Caller, inputs: Json = {}, from?: Workflows): Promise<unknown> {
  expect(await launch(caller, inputs, from)).toMatchObject({ state: 'queued' });
  const stored = await storedRuns(caller);
  expect(stored).toHaveLength(1);
  return stored[0]?.['trigger_output'];
}

const FAILS = query(`error("${MARKER}")`);
const IS_PRODUCTION = query('.form.environment == "production"');

describe('a launch evaluates the form (4.1)', () => {
  it('A field that does not apply', async () => {
    const member = await memberWith(REASON);
    await expectRefused(member, { environment: 'staging', reason: 'x' }, '/inputs/reason');

    const inputs = { environment: 'production', reason: 'x' };
    expect(await launched(member, inputs)).toEqual(inputs);
  });

  it('Two values that do not fit', async () => {
    const member = await memberWith(RANGE);
    const issue = await expectRefused(member, { max: 1, min: 3 }, '/inputs');
    expect(issue).toEqual({ path: '/inputs', message: RULE });
    expect(await launched(member, { max: 3, min: 1 })).toEqual({ max: 3, min: 1 });
  });

  it('the rule of a page is one of the form', async () => {
    const page = (name: string, constraint: string, message: string): Json => ({
      title: name,
      order: [name],
      validations: [rule(constraint, message)],
    });
    const steps = [page('a', '.form.a != "x"', 'Not x'), page('b', '.form.b != .form.a', 'Same')];
    const member = await memberWith({ properties: { a: TEXT, b: TEXT }, steps });
    expect(await expectRefused(member, { a: 'y', b: 'y' }, '/inputs')).toMatchObject({
      message: 'Same',
    });
  });

  it.each<[string, Json, string]>([
    ['its switch', { properties: { a: { ...TEXT, visible: FAILS } } }, '/inputs/a'],
    ['its default', { properties: { a: { ...TEXT, default: FAILS } } }, '/inputs/a'],
    [
      'a result of another type',
      { properties: { a: { ...TEXT, disabled: query('"no"') } } },
      '/inputs/a',
    ],
    [
      'it does not end',
      { properties: { a: { ...TEXT, default: query('last(repeat(1))') } } },
      '/inputs/a',
    ],
    [
      'a rule',
      { properties: { a: TEXT }, validations: [rule(`error("${MARKER}")`, 'Does not fit')] },
      '/inputs',
    ],
  ])('An expression that fails: %s', async (_what, userInputs, path) => {
    const member = await memberWith(userInputs);
    const issue = await expectRefused(member, {}, path);
    expect(JSON.stringify(issue) + (await world.telemetry())).not.toContain(MARKER);
    // Nor for who sends the field, or for an administrator.
    if (path === '/inputs/a') await expectRefused(member, { a: 'x' }, path);
    await expectRefused(person(member.tenantId), {}, path);
  });

  it('a read-only field has its default, and no other value', async () => {
    const who = { ...TEXT, default: query('.trigger.by.user.email'), readOnly: true };
    const userInputs = { properties: { who } };
    await expectRefused(await memberWith(userInputs), { who: 'eva@example.com' }, '/inputs/who');
    for (const inputs of [{}, { who: ANA }]) {
      expect(await launched(await memberWith(userInputs), inputs)).toEqual({ who: ANA });
    }
  });

  it.each<[string, Json, Json, Json]>([
    [
      'a default with jq',
      {
        properties: { a: TEXT, b: { ...TEXT, default: query('.form.a + "!"') } },
        required: ['a', 'b'],
      },
      { a: 'x' },
      { a: 'x', b: 'x!' },
    ],
    [
      'what was sent over that default',
      { properties: { a: TEXT, b: { ...TEXT, default: query('.form.a + "!"') } } },
      { a: 'x', b: 'y' },
      { a: 'x', b: 'y' },
    ],
    [
      'nothing of a hidden field, which has a default and is required',
      {
        properties: {
          environment: TEXT,
          reason: { ...TEXT, visible: IS_PRODUCTION, default: 'because' },
        },
        order: ['environment', 'reason'],
        required: ['environment', 'reason'],
      },
      { environment: 'staging' },
      { environment: 'staging' },
    ],
    [
      'nothing of a disabled field, which has a default with jq and is required',
      {
        properties: { a: { ...TEXT, disabled: true, default: query('"x"') } },
        required: ['a'],
      },
      {},
      {},
    ],
  ])('the run gets %s', async (_what, userInputs, inputs, expected) => {
    expect(await launched(await memberWith(userInputs), inputs)).toEqual(expected);
  });

  it('a required field that is visible is still required', async () => {
    const member = await memberWith({ ...REASON, required: ['reason'] });
    await expectRefused(member, { environment: 'production' }, '/inputs/reason');
  });

  it('what a default with jq names must exist', async () => {
    const { tenantId, member } = await openFormTenant(world);
    const service = { ...SERVICE, default: query('"missing"') };
    await world.seedWorkflows(tenantId, workflowOf({ properties: { service } }));
    await world.reset();
    await expectRefused(member, {}, '/inputs/service');
    expect(await launched(member, { service: 'api' })).toEqual({ service: 'api' });
  });

  it('an agent gets the same', async () => {
    const { tenantId } = await memberWith({
      properties: { ...(REASON['properties'] as Json), size: { type: 'number' } },
      order: ['environment', 'reason', 'size'],
      validations: [rule('.form.size != 7', RULE)],
    });
    const callers = (['user', 'agent'] as const).map((type) =>
      person(tenantId, { ...MEMBER, type }),
    );
    for (const [inputs, code] of [
      [{ environment: 'staging', reason: 'x' }, INVALID],
      [{ size: 7 }, INVALID],
      [{ size: 'x' }, INVALID],
      [{ environment: 'staging' }, 'ok'],
    ] as const) {
      const [given, ofAgent] = await Promise.all(
        callers.map((caller) => answer(launch(caller, inputs))),
      );
      expect(given).toMatchObject({ code });
      expect(ofAgent).toEqual(given);
    }
  });

  it('no connection is held while jq runs', async () => {
    const { tenantId, member } = await openFormTenant(world);
    await world.seedWorkflows(tenantId, workflowOf(ENVIRONMENTS));
    await world.reset();
    await launched(member, { service: 'api', environment: 'api-test' });
    expect(world.seen.heldInForms.length).toBeGreaterThan(0);
    expect(new Set(world.seen.heldInForms)).toEqual(new Set([0]));
  });
});

describe('the policy of the trigger, after the form (4.1)', () => {
  const withPolicy = (operator: string, value: string): Json => ({
    permissions: {
      roles: ['member'],
      policy: {
        combinator: 'and',
        rules: [{ property: { context: 'form', property: 'reason' }, operator, value }],
      },
    },
  });
  const reason = { ...TEXT, visible: IS_PRODUCTION, default: 'because' };
  const FORM = { properties: { environment: TEXT, reason }, order: ['environment', 'reason'] };

  it.each([
    ['=', 'because'],
    ['!=', 'nothing'],
  ])('%s does not match a hidden field', async (operator, value) => {
    const member = await memberWith(FORM, withPolicy(operator, value));
    expect(await codeOf(launch(member, { environment: 'staging' }))).toBe('WORKFLOW_NOT_ALLOWED');
    expect(await storedRuns(member)).toEqual([]);
    expect(await codeOf(launch(member, { environment: 'production' }))).toBe('ok');
  });

  it('who may ignore it does not ignore the form', async () => {
    const { tenantId } = await memberWith(FORM, withPolicy('=', 'because'));
    const admin = person(tenantId);
    await expectRefused(admin, { environment: 'staging', reason: 'because' }, '/inputs/reason');
    expect(await launched(admin, { environment: 'staging' })).toEqual({ environment: 'staging' });
  });
});

describe('a workflow that is saved meanwhile (4.1)', () => {
  /** Each evaluation takes the next one of `saves`, before the launch goes on. */
  function savingForms(...saves: (() => Promise<unknown>)[]) {
    const state = { uses: 0 };
    const forms: FormRunners = {
      use: async (tenantId, work) => {
        state.uses += 1;
        const result = await world.forms.use(tenantId, work);
        await saves.shift()?.();
        return result;
      },
      close: () => Promise.resolve(),
      size: 0,
    };
    return { state, from: world.service({ forms }) };
  }

  /** A workflow whose form gives the number of its version, and what saves the next one. */
  async function versions(first: Json = {}) {
    const { admin, member } = await openFormTenant(world);
    const definition = (version: number, others: Json = {}) =>
      workflowOf({
        properties: { version: { ...TEXT, default: query(`"${String(version)}"`) }, ...others },
      });
    await world.workflows.create(admin, { definition: definition(1, first) });
    const save = (version: number, others?: Json) => () =>
      world.workflows.update(admin, {
        workflow: WORKFLOW,
        definition: definition(version, others),
        expectedVersion: version - 1,
      });
    return { member, save };
  }

  it('is evaluated once more, with the new version', async () => {
    const { member, save } = await versions();
    const { from, state } = savingForms(save(2));

    expect(await launch(member, {}, from)).toMatchObject({ version: 2 });
    expect(await storedRuns(member)).toMatchObject([
      { version: 2, trigger_output: { version: '2' } },
    ]);
    expect(state.uses).toBe(2);
  });

  it('what the new version hides is refused', async () => {
    const { member, save } = await versions({ note: TEXT });
    const { from } = savingForms(save(2, { note: { ...TEXT, visible: false } }));
    expect(await answer(launch(member, { note: 'x' }, from))).toMatchObject({
      code: INVALID,
      issues: [{ path: '/inputs/note' }],
    });
    expect(await storedRuns(member)).toEqual([]);
  });

  it('a second change is a conflict', async () => {
    const { member, save } = await versions();
    const { from, state } = savingForms(save(2), save(3));
    expect(await codeOf(launch(member, {}, from))).toBe('CATALOG_VERSION_CONFLICT');
    expect(state.uses).toBe(2);
    expect(await storedRuns(member)).toEqual([]);
  });
});

describe('the entities pass the filter (4.2)', () => {
  let tenant: Awaited<ReturnType<typeof openFormTenant>>;
  const LIST = {
    properties: {
      service: SERVICE,
      environments: {
        type: 'array',
        items: ENVIRONMENT,
        dataset: ofService(query('.form.service')),
      },
    },
    order: ['service', 'environments'],
  };

  async function withForm(userInputs: Json): Promise<Caller> {
    tenant = await openFormTenant(world);
    await world.seedWorkflows(tenant.tenantId, workflowOf(userInputs));
    await world.reset();
    return tenant.member;
  }

  it('The environments of a service', async () => {
    const member = await withForm(ENVIRONMENTS);
    await expectRefused(member, { service: 'api', environment: 'web-test' }, '/inputs/environment');
    const inputs = { service: 'api', environment: 'api-test' };
    expect(await launched(member, inputs)).toEqual(inputs);
  });

  it.each<[string, Json]>([
    ['is missing', ENVIRONMENTS],
    [
      'could not be worked out',
      { properties: { environment: { ...ENVIRONMENT, dataset: ofService(FAILS) } } },
    ],
    [
      'is of another type',
      { properties: { environment: { ...ENVIRONMENT, dataset: ofService(query('{a: 1}')) } } },
    ],
  ])('A filter with no value: it %s', async (_what, userInputs) => {
    const member = await withForm(userInputs);
    const { fields } = await formOf(member);
    expect(fields.at(-1)).toMatchObject({ list: 'none', filter: null });
    for (const environment of ['api-test', 'web-test']) {
      await expectRefused(member, { environment }, '/inputs/environment');
    }
  });

  it('one that does not pass, one that does not exist and one that they cannot see are the same', async () => {
    const member = await withForm(ENVIRONMENTS);
    const { client: authz } = observedAuthz(() => createdByPlan(MAKER));
    const from = world.service({ authz });
    const refused = (environment: string) =>
      expectRefused(member, { service: 'api', environment }, '/inputs/environment', from);

    const issue = await refused('missing');
    expect(await refused('web-test')).toEqual(issue);
    expect(await refused('api-hidden')).toEqual(issue);
    const inputs = { service: 'api', environment: 'api-test' };
    expect(await launched(member, inputs, from)).toEqual(inputs);
  });

  it('one of a list is refused at its place', async () => {
    const member = await withForm(LIST);
    const inputs = (...environments: string[]) => ({ service: 'api', environments });
    for (const wrong of ['web-test', 'missing']) {
      await expectRefused(member, inputs('api-test', wrong, 'api-prod'), '/inputs/environments/1');
    }
    const good = inputs('api-prod', 'api-test');
    expect(await launched(member, good)).toEqual(good);
  });

  it('one that changed after it was chosen', async () => {
    const member = await withForm(ENVIRONMENTS);
    const inputs = { service: 'api', environment: 'api-test' };
    const { fields } = await formOf(member, inputs);
    expect(fields[1]).toMatchObject({ list: 'filtered', filter: ofService('api') });

    await tenant.move('api-test', 'web');
    await expectRefused(member, inputs, '/inputs/environment');
  });
});

describe('the limits of a launch with a form (4.1)', () => {
  const REFUSED = { environment: 'staging', reason: 'x' };

  it('one that the form refuses counts as a getForm, and one that goes well does not', async () => {
    const member = await memberWith(REASON);
    const from = world.service({ formLimits: { perCaller: 2, perTenant: 100 } });
    const over = { code: OVER, details: { limit: 'workflows.formsPerMinute' } };

    for (let count = 0; count < 3; count += 1) {
      expect(await codeOf(launch(member, { environment: 'staging' }, from))).toBe('ok');
    }
    for (let count = 0; count < 2; count += 1) {
      expect(await codeOf(launch(member, REFUSED, from))).toBe(INVALID);
    }
    expect(await answer(formOf(member, {}, from))).toMatchObject(over);
    expect(await answer(launch(member, REFUSED, from))).toMatchObject(over);
    expect(await codeOf(formOf(person(member.tenantId), {}, from))).toBe('ok');
  });

  const onlyProduction = {
    property: { context: 'form', property: 'environment' },
    operator: '=',
    value: 'production',
  };
  it.each<[string, Json, string]>([
    ['a value of another type', { environment: 3 }, INVALID],
    ['a field that is not there', { environment: 'staging', other: 'x' }, INVALID],
    ['the policy', { environment: 'staging' }, 'WORKFLOW_NOT_ALLOWED'],
  ])('one that is refused because of something else counts too: %s', async (_what, given, code) => {
    const permissions = { roles: ['member'], policy: { rules: [onlyProduction] } };
    const member = await memberWith(REASON, { permissions });
    const from = world.service({ formLimits: { perCaller: 2, perTenant: 100 } });

    const codes: unknown[] = [];
    for (let count = 0; count < 3; count += 1)
      codes.push(await codeOf(launch(member, given, from)));

    expect(codes).toEqual([code, code, OVER]);
    expect(await storedRuns(member)).toEqual([]);
  });

  it('inputs that are too large never reach an expression', async () => {
    const member = await memberWith(REASON);
    const use = vi.fn(() => Promise.reject(new Error('the form is evaluated')));
    const from = world.service({ forms: { use, close: () => Promise.resolve(), size: 0 } });

    expect(await answer(launch(member, { environment: 'x'.repeat(300_000) }, from))).toMatchObject({
      code: OVER,
      details: { limit: 'workflow.maxInputBytes' },
    });
    expect(use).not.toHaveBeenCalled();
  });

  const isBusy = () => Promise.reject(new ExpressionError('busy'));
  const busyRunner: JqRunner = {
    compile: isBusy,
    evaluate: isBusy,
    close: () => Promise.resolve(),
  };
  it.each<[string, FormRunners['use']]>([
    ['there is none for the organization', isBusy],
    ['it has too much to do', (_tenantId, work) => work(busyRunner)],
  ])('a runner that is busy: %s', async (_what, use) => {
    const member = await memberWith(REASON);
    const from = world.service({ forms: { use, close: () => Promise.resolve(), size: 0 } });
    expect(await answer(launch(member, { environment: 'staging' }, from))).toMatchObject({
      code: OVER,
      details: { limit: 'workflows.forms' },
    });
    expect(await storedRuns(member)).toEqual([]);
  });
});

describe('what never evaluates a form', () => {
  /** A service that fails when it asks for a runner. */
  const withoutForms = () =>
    world.service({
      forms: {
        use: () => Promise.reject(new Error('the form is evaluated')),
        close: () => Promise.resolve(),
        size: 0,
      },
    });

  it('a form with nothing of 010 (4.1)', async () => {
    const properties = { size: { type: 'integer', default: 2 }, name: TEXT };
    const member = await memberWith({ properties, required: ['name'] });
    const from = withoutForms();
    await expectRefused(member, {}, '/inputs/name', from);
    expect(await launched(member, { name: 'x' }, from)).toEqual({ name: 'x', size: 2 });
  });

  it('"Run again" of a run that failed (4.3)', async () => {
    const member = await memberWith(REASON);
    // The form would refuse it now.
    const inputs = { environment: 'staging', reason: 'x' };
    const run = await runs.run(member.tenantId, WORKFLOW, {
      trigger_output: inputs,
      launched_by_type: member.actor.type,
      launched_by_id: member.actor.id,
      caused_by: [member.actor],
    });
    await runs.node(member.tenantId, run, 'hook', {
      state: 'failed',
      reason: 'http_status',
      started_at: ago(350_000),
    });

    expect(await withoutForms().retryRun(member, { run })).toMatchObject({ id: run, retries: 1 });
    expect(await storedRuns(member)).toMatchObject([{ state: 'queued', trigger_output: inputs }]);
  });
});

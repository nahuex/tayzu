/**
 * Integration tests for tasks 3.6 and 4.4 of 010-workflow-self-service-forms (design D1, D2, D6):
 * `getForm`, and what `list` says of a form and of where it is offered. They cover "Somebody who may
 * not launch it" and "On the page of an entity" of `specs/workflows/spec.md`.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  answer,
  codeOf,
  manual,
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
  FOR_MEMBERS,
  NUMBER,
  ofService,
  openFormTenant,
  query,
  rule,
  SERVICE,
  TEXT,
} from './__fixtures__/forms.js';
import { link, MARKER, webhook, type Json } from '../definition/__fixtures__/definition.js';

const MEMBER = { role: 'member' } as const;
const ANA = 'ana@example.com';

let world: WorkflowWorld;

beforeAll(async () => {
  world = openWorkflowWorld();
  await world.prepare();
});
beforeEach(async () => {
  await world.reset();
});
afterAll(async () => {
  await world.close();
});

async function tenantWith(...definitions: readonly Json[]): Promise<string> {
  const tenantId = world.newTenant();
  await world.seedWorkflows(tenantId, ...definitions);
  return tenantId;
}

/** A tenant with a workflow of this form, that every member may launch. */
const tenantWithForm = (userInputs: Json, config: Json = {}) =>
  tenantWith(simple(WORKFLOW, { userInputs, ...FOR_MEMBERS, ...config }));

const formOf = (caller: unknown, input: Json = {}, from: Workflows = world.workflows) =>
  from.getForm(caller, { workflow: WORKFLOW, trigger: 'form', ...input });

/** How a field is that says nothing of this. */
const PLAIN = {
  visible: true,
  disabled: false,
  readOnly: false,
  list: null,
  filter: null,
  failed: false,
  failedOptions: null,
};

describe('getForm (3.6)', () => {
  const FORM: Json = {
    properties: {
      service: SERVICE,
      environment: { ...ENVIRONMENT, dataset: ofService(query('.form.service')) },
      size: { ...NUMBER, default: 2 },
      name: { ...TEXT, default: query('"\\(.form.service)-\\(.form.size)"'), readOnly: true },
      reason: { ...TEXT, visible: query('.form.size > 5') },
      note: { ...TEXT, disabled: true },
    },
    order: ['service', 'environment', 'size', 'name', 'reason', 'note'],
    validations: [rule('.form.size > 2', 'Too small'), rule('.form.service != null', 'No service')],
  };

  it('says how each field is for what is written, and stores nothing', async () => {
    const { tenantId, member } = await openFormTenant(world);
    await world.seedWorkflows(tenantId, simple(WORKFLOW, { userInputs: FORM, ...FOR_MEMBERS }));
    await world.reset();
    const before = await world.stored(tenantId);

    const form = await formOf(member, { inputs: { service: 'api' } });

    expect(form).toEqual({
      fields: [
        { ...PLAIN, identifier: 'service', list: 'all' },
        { ...PLAIN, identifier: 'environment', list: 'filtered', filter: ofService('api') },
        { ...PLAIN, identifier: 'size', default: 2 },
        { ...PLAIN, identifier: 'name', readOnly: true, default: 'api-2' },
        { ...PLAIN, identifier: 'reason', visible: false },
        { ...PLAIN, identifier: 'note', disabled: true },
      ],
      rules: [
        { page: null, message: 'Too small', state: 'not_met' },
        { page: null, message: 'No service', state: 'met' },
      ],
    });
    expect(await world.stored(tenantId)).toEqual(before);
    expect(await world.events()).toEqual({ security: [], written: [] });
  });

  it('A filter with no value: nothing can be chosen', async () => {
    const { fields } = await formOf(person(await tenantWithForm(FORM), MEMBER));
    expect(fields[1]).toEqual({ ...PLAIN, identifier: 'environment', list: 'none' });
  });

  it('says of which page each rule is', async () => {
    const page = (title: string, name: string): Json => ({
      title,
      order: [name],
      validations: [rule(`.form.${name} == 1`, `${title} is not 1`)],
    });
    const steps = [page('First', 'a'), page('Second', 'b')];
    const tenantId = await tenantWithForm({ properties: { a: NUMBER, b: NUMBER }, steps });

    const { rules } = await formOf(person(tenantId, MEMBER), { inputs: { a: 1, b: 2 } });
    expect(rules).toEqual([
      { page: 0, message: 'First is not 1', state: 'met' },
      { page: 1, message: 'Second is not 1', state: 'not_met' },
    ]);
  });

  it('a form with no fields is empty', async () => {
    const admin = person(await tenantWith(simple(WORKFLOW)));
    expect(await formOf(admin)).toEqual({ fields: [], rules: [] });
  });

  it.each<[string, (theirs: string) => Caller, Json]>([
    ['Somebody who may not launch it', (id) => person(id, MEMBER), { trigger: 'admins' }],
    [
      'An agent that may not launch it',
      (id) => person(id, { ...MEMBER, type: 'agent' }),
      {
        trigger: 'admins',
      },
    ],
    ['Another organization', () => person(world.newTenant()), {}],
    ['a workflow that does not exist', (id) => person(id), { workflow: 'missing' }],
    ['a trigger that does not exist', (id) => person(id), { trigger: 'missing' }],
    ['a node that is not a manual trigger', (id) => person(id), { trigger: 'hook' }],
    [
      'a trigger that is not published, for who may launch it',
      (id) => person(id, MEMBER),
      { trigger: 'draft' },
    ],
  ])('%s: it does not exist', async (_what, callerOf, input) => {
    const { nodes, connections, ...rest } = simple(WORKFLOW, FOR_MEMBERS);
    const others = [manual('admins'), manual('draft', { published: false, ...FOR_MEMBERS })];
    const tenantId = await tenantWith({
      ...rest,
      nodes: [...(nodes as Json[]), ...others],
      connections: [...(connections as Json[]), link('admins', 'hook'), link('draft', 'hook')],
    });
    const nowhere = await answer(formOf(person(tenantId), { workflow: 'nowhere' }));

    expect(nowhere).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    expect(await answer(formOf(callerOf(tenantId), input))).toEqual(nowhere);
    // The administrator tries it before it is published.
    expect(await codeOf(formOf(person(tenantId), { trigger: 'draft' }))).toBe('ok');
  });

  it('an unknown field of the request is refused', async () => {
    const admin = person(await tenantWith(simple(WORKFLOW)));
    expect(await codeOf(formOf(admin, { tenantId: 'other' }))).toBe('CATALOG_VALIDATION_FAILED');
  });

  // The host gives the identifier of a person only to a session.
  it.each<[string, (tenantId: string) => unknown, string | null]>([
    ['a person: theirs', (id) => person(id, { ...MEMBER, userIdentifier: ANA }), ANA],
    ['an agent: null', (id) => person(id, { ...MEMBER, type: 'agent' }), null],
    [
      'an agent that works for a person: null',
      (id) => {
        const agent = person(id, { ...MEMBER, type: 'agent' });
        return { ...agent, actor: { ...agent.actor, onBehalfOf: { type: 'user', id: 'ana' } } };
      },
      null,
    ],
  ])('an expression sees the email of who asks, and nothing more of them: %s', async (...row) => {
    const [, callerOf, email] = row;
    const tenantId = await tenantWithForm({
      properties: { who: { ...TEXT, default: query('del(.form) | tojson') } },
    });
    const { fields } = await formOf(callerOf(tenantId));
    expect(JSON.parse(fields[0]?.default as string)).toEqual({
      trigger: { by: { user: { email } } },
    });
  });

  it('An expression that fails: only an administrator reads which options they were', async () => {
    const fails = query(`error("${MARKER}")`);
    const tenantId = await tenantWithForm({
      properties: {
        a: { ...TEXT, visible: fails, default: fails },
        b: { ...ENVIRONMENT, dataset: ofService(fails) },
        c: TEXT,
      },
      validations: [rule(`error("${MARKER}")`, 'Does not fit')],
    });
    const [member, admin] = [
      await formOf(person(tenantId, MEMBER)),
      await formOf(person(tenantId)),
    ];

    const options = [['visible', 'default'], ['dataset'], []];
    expect(admin.fields.map(({ failedOptions }) => failedOptions)).toEqual(options);
    expect(member.fields).toMatchObject([
      { failed: true, failedOptions: null },
      { failed: true, failedOptions: null, list: 'none', filter: null },
      { failed: false, failedOptions: null },
    ]);
    expect(admin.fields.map(({ failed }) => failed)).toEqual([true, true, false]);
    for (const { rules } of [member, admin]) {
      expect(rules).toEqual([{ page: null, message: 'Does not fit', state: 'failed' }]);
    }
  });

  it('no connection is held while jq runs', async () => {
    const tenantId = await tenantWithForm(FORM);
    await formOf(person(tenantId, MEMBER), { inputs: { service: 'api' } });
    expect(world.seen.heldInForms.length).toBeGreaterThan(0);
    expect(new Set(world.seen.heldInForms)).toEqual(new Set([0]));
  });
});

describe('the limits of getForm (3.6)', () => {
  const OVER = {
    code: 'CATALOG_LIMIT_EXCEEDED',
    details: { limit: 'workflows.formsPerMinute' },
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it('120 in a minute for each caller', async () => {
    const tenantId = await tenantWith(simple(WORKFLOW));
    const [ana, eva] = [person(tenantId), person(tenantId)];
    const codes: unknown[] = [];
    for (let batch = 0; batch < 12; batch += 1) {
      codes.push(...(await Promise.all(Array.from({ length: 10 }, () => codeOf(formOf(ana))))));
    }
    expect(codes).toEqual(Array.from({ length: 120 }, () => 'ok'));
    expect(await answer(formOf(ana))).toMatchObject(OVER);
    expect(await codeOf(formOf(eva))).toBe('ok');
  });

  it('another caller goes on, and so does the same one a minute later', async () => {
    const tenantId = await tenantWith(simple(WORKFLOW));
    const ana = person(tenantId);
    const agent: Caller = { ...ana, actor: { type: 'agent', id: ana.actor.id } };
    vi.useFakeTimers({ toFake: ['Date'] });
    const from = world.service({ formLimits: { perCaller: 2, perTenant: 100 } });

    for (const expected of ['ok', 'ok', OVER.code]) {
      expect(await codeOf(formOf(ana, {}, from))).toBe(expected);
    }
    for (const other of [person(tenantId), agent]) {
      expect(await codeOf(formOf(other, {}, from))).toBe('ok');
    }
    vi.setSystemTime(Date.now() + 60_001);
    expect(await codeOf(formOf(ana, {}, from))).toBe('ok');
  });

  it('the limit of an organization is of all of its callers, and of no other one', async () => {
    const [tenantId, other] = [
      await tenantWith(simple(WORKFLOW)),
      await tenantWith(simple(WORKFLOW)),
    ];
    const from = world.service({ formLimits: { perCaller: 100, perTenant: 2 } });

    for (const expected of ['ok', 'ok', OVER.code]) {
      expect(await codeOf(formOf(person(tenantId), {}, from))).toBe(expected);
    }
    expect(await answer(formOf(person(tenantId), {}, from))).toMatchObject(OVER);
    expect(await codeOf(formOf(person(other), {}, from))).toBe('ok');
  });
});

it('no expression comes out, and telemetry has no name, value or message', async () => {
  const [FIELD, VALUE, MESSAGE] = ['fieldzq7', 'valuezq7', 'Message zq7'];
  const code = `("${MARKER}" | length | tostring)`;
  const tenantId = await tenantWithForm({
    properties: {
      [FIELD]: { ...TEXT, visible: query(`${code} != ""`), readOnly: query(`${code} == ""`) },
      other: { ...TEXT, default: query(code), disabled: query(`error("${MARKER}")`) },
      place: { ...ENVIRONMENT, dataset: ofService(query(code)) },
    },
    validations: [rule(`${code} == ""`, MESSAGE)],
  });
  const answers: unknown[] = [];
  for (const caller of [person(tenantId, MEMBER), person(tenantId)]) {
    answers.push(await formOf(caller, { inputs: { [FIELD]: VALUE } }));
    answers.push(await world.workflows.list(caller, {}));
    answers.push(
      await answer(
        world.workflows.run(caller, {
          workflow: WORKFLOW,
          trigger: 'form',
          inputs: { [FIELD]: VALUE },
        }),
      ),
    );
  }

  const said = JSON.stringify(answers);
  expect(said).toContain(MESSAGE);
  expect(said).not.toContain(MARKER);
  const telemetry = await world.telemetry();
  expect(telemetry).toContain('"workflows.getForm"');
  for (const text of [MARKER, FIELD, VALUE, MESSAGE]) expect(telemetry).not.toContain(text);
});

describe('list (4.4)', () => {
  const triggersOf = async (caller: Caller, input: Json = {}) => {
    const { items } = await world.workflows.list(caller, input);
    return items.map(({ identifier, triggers }) => [
      identifier,
      triggers.map((trigger) => trigger.identifier),
    ]);
  };
  const triggerWith = async (config: Json) => {
    const { items } = await world.workflows.list(
      person(await tenantWith(simple(WORKFLOW, config))),
      {},
    );
    return items[0]?.triggers[0];
  };
  const field = (property: Json, rest: Json = {}): Json => ({
    properties: { a: { ...ENVIRONMENT, ...property } },
    ...rest,
  });
  const page = (rest: Json = {}): Json => ({ steps: [{ title: 'One', order: ['a'], ...rest }] });
  const fits = { validations: [rule('true', 'Does not fit')] };

  it.each<[string, Json, boolean]>([
    ['a fixed default', field({ default: 'x' }), false],
    ['an order for its list', field({ sort: { property: '$title' } }), false],
    ['pages with no rule', field({}, page()), false],
    ['a switch', field({ disabled: true }), true],
    ['a switch with jq', field({ visible: query('true') }), true],
    ['a default with jq', field({ default: query('"x"') }), true],
    ['a filter', field({ dataset: ofService('api') }), true],
    ['a rule', field({}, fits), true],
    ['a rule in a page', field({}, page(fits)), true],
  ])('says whether only getForm knows how the form is: %s', async (_what, userInputs, isLive) => {
    expect(await triggerWith({ userInputs })).toMatchObject({ isLive });
  });

  it('gives the pages, where it is offered, how it looks and how each list is sorted', async () => {
    const userInputs = {
      properties: {
        service: { ...SERVICE, sort: { property: '$updatedAt', order: 'DESC' } },
        environment: { ...ENVIRONMENT, sort: { property: '$title' } },
        size: NUMBER,
      },
      steps: [
        { title: 'What', order: ['service'], ...fits },
        { title: 'Where', order: ['environment', 'size'] },
      ],
    };
    const trigger = await triggerWith({
      userInputs,
      contexts: [
        { on: 'ENTITY', userInput: 'service' },
        { on: 'CREATE_ENTITY', blueprintIdentifier: 'environment' },
        { on: 'SELF_SERVICE_HUB', visible: false },
      ],
      variant: 'ALERT',
      actionCardButtonText: 'Remove',
      executeActionButtonText: 'Remove it',
    });

    expect(trigger).toMatchObject({
      isListed: false,
      variant: 'alert',
      openText: 'Remove',
      launchText: 'Remove it',
    });
    expect(trigger).toHaveProperty('steps', [
      { title: 'What', order: ['service'] },
      { title: 'Where', order: ['environment', 'size'] },
    ]);
    expect(trigger).toHaveProperty('offers', [
      { on: 'entity', blueprint: 'service', input: 'service' },
      { on: 'create', blueprint: 'environment' },
    ]);
    expect(trigger?.inputs.map(({ identifier, sort }) => [identifier, sort])).toEqual([
      ['service', { field: 'updatedAt', order: 'desc' }],
      ['environment', { field: 'title', order: 'asc' }],
      ['size', null],
    ]);
  });

  it('a form that says nothing of it is as before', async () => {
    expect(await triggerWith({})).toEqual({
      identifier: 'form',
      title: null,
      inputs: [],
      isLive: false,
      steps: null,
      offers: [],
      isListed: true,
      variant: 'default',
      openText: null,
      launchText: null,
    });
  });

  describe('offeredFor', () => {
    const LEADS = { permissions: { teams: ['leads'] } };
    const onEntity = (blueprint: string): Json => ({
      userInputs: { properties: { target: { type: 'string', format: 'entity', blueprint } } },
      contexts: [{ on: 'ENTITY', userInput: 'target' }],
    });
    const onCreate = (blueprintIdentifier: string): Json => ({
      contexts: [{ on: 'CREATE_ENTITY', blueprintIdentifier }],
    });
    /** Two triggers, and only `form` is offered. */
    const both: Json = {
      identifier: 'both',
      title: 'Both',
      nodes: [
        manual('form', { ...onEntity('service'), ...FOR_MEMBERS }),
        manual('second', FOR_MEMBERS),
        webhook('hook'),
      ],
      connections: [link('form', 'hook'), link('second', 'hook')],
    };
    let tenantId: string;

    beforeAll(async () => {
      tenantId = await tenantWith(
        both,
        simple('created', { ...onCreate('service'), ...LEADS }),
        simple('draft', { ...onEntity('service'), published: false }),
        simple('elsewhere', { ...onEntity('environment'), ...FOR_MEMBERS }),
        simple('leads', { ...onEntity('service'), ...LEADS }),
        simple('never', FOR_MEMBERS),
      );
    });

    const FORM = ['form'];
    it.each<[string, Parameters<typeof person>[1], string, unknown[]]>([
      ['On the page of an entity: a member who is not a lead', MEMBER, 'service', [['both', FORM]]],
      [
        'a lead',
        { ...MEMBER, teams: ['leads'] },
        'service',
        [
          ['both', FORM],
          ['created', FORM],
          ['leads', FORM],
        ],
      ],
      [
        'an administrator, who sees no more than what is offered',
        {},
        'service',
        [
          ['both', FORM],
          ['created', FORM],
          ['leads', FORM],
        ],
      ],
      ['another blueprint', {}, 'environment', [['elsewhere', FORM]]],
      ['a blueprint with nothing', {}, 'team', []],
    ])('%s', async (_what, who, offeredFor, expected) => {
      expect(await triggersOf(person(tenantId, who), { offeredFor })).toEqual(expected);
    });

    it('without it, everything that they may launch is there', async () => {
      expect(await triggersOf(person(tenantId, MEMBER))).toEqual([
        ['both', ['form', 'second']],
        ['elsewhere', FORM],
        ['never', FORM],
      ]);
    });

    it('finds one that is after many that are not offered', async () => {
      const many = Array.from({ length: 30 }, (_, index) => simple(`a-${String(index)}`));
      const tenant = await tenantWith(...many, simple('z-last', onCreate('service')));
      expect(await triggersOf(person(tenant), { offeredFor: 'service' })).toEqual([
        ['z-last', FORM],
      ]);
    });

    it('must be a text', async () => {
      const listed = world.workflows.list(person(tenantId), { offeredFor: 7 });
      expect(await codeOf(listed)).toBe('CATALOG_VALIDATION_FAILED');
    });
  });
});

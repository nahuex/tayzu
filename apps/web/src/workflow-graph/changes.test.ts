/** The changes of a definition (008 tasks 3.1, 3.2 and 3.3, design D1, D3 and T2). */
import { describe, expect, it } from 'vitest';

import {
  ACTIONS,
  addStep,
  connect,
  connectRefusal,
  deleteStep,
  disconnect,
  isTriggerType,
  MAX_CONNECTIONS,
  MAX_STEPS,
  type Outlet,
  renameStep,
  setConfig,
  stepsThatName,
  type StepType,
  TRIGGERS,
} from './changes.js';

type Fields = Record<string, unknown>;
interface Document extends Fields {
  nodes: { identifier: string; title?: string; config: Fields; [field: string]: unknown }[];
  connections: Fields[];
}
type Changed = Readonly<Fields>;

const NAMES = { yes: 'Yes', approve: 'Approve', reject: 'Reject' };

/** A change that writes on what it gets fails. */
function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

/** With fields that no version knows, and in an order of its own. */
function original(): Document {
  return {
    future: { level: 3 },
    nodes: [
      {
        config: { published: true, type: 'SELF_SERVE_TRIGGER', permissions: { roles: ['member'] } },
        color: 'blue',
        identifier: 'form',
        title: 'New service',
      },
      {
        identifier: 'check',
        config: {
          type: 'CONDITION',
          outlets: [
            { identifier: 'yes', expression: '.outputs.trigger.production == true' },
            { identifier: 'no', expression: '.outputs.trigger.production == false' },
          ],
        },
      },
      {
        identifier: 'approval',
        title: 'Ask the owners',
        config: {
          onTimeout: 'continue',
          type: 'INPUT',
          userInputs: { buttons: [{ identifier: 'approve', label: 'Approve' }] },
          outlets: [{ evaluationMethod: 'button', identifier: 'approve', numOfResponders: 1 }],
        },
      },
      {
        identifier: 'repository',
        title: 'Create the repository',
        config: {
          url: 'https://ci.example.com/jobs',
          type: 'WEBHOOK',
          retries: { times: 3, wait: { seconds: 5 } },
          headers: { accept: 'application/json' },
        },
        variables: { url: '{{ .result.body.url }}' },
      },
      { identifier: 'service', config: { type: 'UPSERT_ENTITY', blueprintIdentifier: 'service' } },
    ],
    connections: [
      { note: 'the start', targetIdentifier: 'check', sourceIdentifier: 'form' },
      { sourceIdentifier: 'check', targetIdentifier: 'approval', sourceOutletIdentifier: 'yes' },
      {
        sourceIdentifier: 'approval',
        targetIdentifier: 'repository',
        sourceOutletIdentifier: 'approve',
      },
      { sourceIdentifier: 'repository', targetIdentifier: 'service' },
      { sourceIdentifier: 'check', targetIdentifier: 'service', fallback: true },
    ],
    identifier: 'create_service',
    title: 'Create a service',
  };
}

const DEFINITION = freeze(original());

/** The original with one edit. The texts are compared, so that the order counts too. */
function expectOnly(result: Changed, edit: (expected: Document) => void) {
  const expected = original();
  edit(expected);
  expect(JSON.stringify(result, null, 2)).toBe(JSON.stringify(expected, null, 2));
}

const listOf = (definition: Changed, field: 'nodes' | 'connections') =>
  definition[field] as readonly unknown[];

/** Every item but the ones in `except` is the same value as in the original. */
function expectSameNodes(result: Changed, except: readonly number[] = []) {
  for (const [index, node] of DEFINITION.nodes.entries()) {
    if (!except.includes(index)) expect(listOf(result, 'nodes')[index]).toBe(node);
  }
}

function webhook(identifier: string, config: Fields = {}, rest: Fields = {}) {
  return { identifier, config: { type: 'WEBHOOK', ...config }, ...rest };
}

function steps(count: number): Changed {
  const nodes = Array.from({ length: count }, (_, index) => webhook(`s${String(index)}`));
  return freeze({ nodes, connections: [] });
}

function added(definition: Changed, step: Partial<Parameters<typeof addStep>[1]> = {}) {
  const result = addStep(definition, { type: 'WEBHOOK', title: 'Deploy', names: NAMES, ...step });
  if (result === undefined) throw new Error('The step was not added');
  return result;
}

describe('the types', () => {
  it('has five triggers and five actions', () => {
    expect([...TRIGGERS].sort()).toEqual([
      'EVENT_TRIGGER',
      'SCHEDULE_TRIGGER',
      'SELF_SERVE_TRIGGER',
      'WORKFLOW_RUN_CONCLUDED_TRIGGER',
      'WORKFLOW_TRIGGER',
    ]);
    expect([...ACTIONS].sort()).toEqual([
      'CONDITION',
      'EXECUTE_WORKFLOW',
      'INPUT',
      'UPSERT_ENTITY',
      'WEBHOOK',
    ]);
  });

  it('knows which one is a trigger', () => {
    expect(TRIGGERS.every(isTriggerType)).toBe(true);
    expect(ACTIONS.some(isTriggerType)).toBe(false);
    expect(isTriggerType('toString')).toBe(false);
  });
});

describe('addStep', () => {
  it('adds it at the end, and nothing else changes', () => {
    const { definition, identifier } = added(DEFINITION);

    expect(identifier).toBe('deploy');
    expectOnly(definition, ({ nodes }) => {
      nodes.push({ identifier: 'deploy', title: 'Deploy', config: { type: 'WEBHOOK' } });
    });
    expectSameNodes(definition);
    expect(definition.connections).toBe(DEFINITION.connections);
    expect(definition.future).toBe(DEFINITION.future);
  });

  it('keeps the title as it was written, and takes the identifier from it', () => {
    const { definition, identifier } = added(DEFINITION, { title: 'Avísale a José #2!' });

    // The contract does not say if ` #` is one hyphen or two.
    expect(identifier).toMatch(/^avisale-a-jose-{1,2}2$/);
    expect(listOf(definition, 'nodes').at(-1)).toEqual({
      identifier,
      title: 'Avísale a José #2!',
      config: { type: 'WEBHOOK' },
    });
  });

  it.each([
    ['Create THE Repo', 'create-the-repo'],
    ['Ñandú ágil', 'nandu-agil'],
    ['my_step', 'my-step'],
    ['  --Deploy!  ', 'deploy'],
    ['', 'step'],
    ['¿¡!?', 'step'],
    ['部署', 'step'],
    // The server refuses these two.
    ['2024 report', 'step-2024-report'],
    ['Trigger', 'trigger-2'],
    ['a'.repeat(60), 'a'.repeat(60)],
    ['a'.repeat(61), 'a'.repeat(60)],
    [`${'a'.repeat(59)} b`, 'a'.repeat(59)],
  ])('from the title "%s", the identifier is %s', (title, identifier) => {
    expect(added(DEFINITION, { title }).identifier).toBe(identifier);
  });

  it.each([
    [['deploy'], 'deploy-2'],
    [['deploy', 'deploy-2'], 'deploy-3'],
    [['deploy', 'deploy-3'], 'deploy-2'],
    [['deploy-2'], 'deploy'],
  ])('when %j are taken, it is %s', (taken, identifier) => {
    const definition = freeze({ nodes: taken.map((name) => webhook(name)) });

    expect(added(definition).identifier).toBe(identifier);
  });

  it('numbers one with no letters, and one as long as it can be, within the 64 of the server', () => {
    const long = 'a'.repeat(60);
    const definition = freeze({ nodes: [webhook('step'), webhook(long)] });

    expect(added(definition, { title: '!' }).identifier).toBe('step-2');
    const { identifier } = added(definition, { title: long });
    expect(identifier).toMatch(/^a+-2$/);
    expect(identifier.length).toBeLessThanOrEqual(64);
  });

  it.each<[StepType, Fields]>([
    ['SELF_SERVE_TRIGGER', { published: true }],
    ['EVENT_TRIGGER', {}],
    ['SCHEDULE_TRIGGER', {}],
    ['WORKFLOW_TRIGGER', {}],
    ['WORKFLOW_RUN_CONCLUDED_TRIGGER', {}],
    ['CONDITION', { outlets: [{ identifier: 'yes', title: 'Yes', expression: 'true' }] }],
    ['WEBHOOK', {}],
    ['UPSERT_ENTITY', {}],
    [
      'INPUT',
      {
        userInputs: {
          buttons: [
            { identifier: 'approve', label: 'Approve' },
            { identifier: 'reject', label: 'Reject' },
          ],
        },
        outlets: [
          { evaluationMethod: 'button', identifier: 'approve', numOfResponders: 1 },
          { evaluationMethod: 'button', identifier: 'reject', numOfResponders: 1 },
        ],
      },
    ],
    ['EXECUTE_WORKFLOW', {}],
  ])('gives a %s what it always needs', (type, fields) => {
    const { definition } = added(DEFINITION, { type });

    expect(listOf(definition, 'nodes').at(-1)).toEqual({
      identifier: 'deploy',
      title: 'Deploy',
      config: { type, ...fields },
    });
  });

  it('adds the 50th, and not the 51st', () => {
    expect(MAX_STEPS).toBe(50);
    const { definition } = added(steps(49));

    expect(listOf(definition, 'nodes')).toHaveLength(50);
    expect(
      addStep(definition, { type: 'WEBHOOK', title: 'One more', names: NAMES }),
    ).toBeUndefined();
    expect(addStep(steps(51), { type: 'WEBHOOK', title: 'x', names: NAMES })).toBeUndefined();
  });

  it.each<[string, Changed]>([
    ['with no nodes', {}],
    ['with a node that has no config', { nodes: [{ identifier: 'one' }] }],
  ])('gives undefined for a definition %s', (_case, definition) => {
    expect(addStep(definition, { type: 'WEBHOOK', title: 'x', names: NAMES })).toBeUndefined();
  });

  it.each<[string, { step: string; by?: Outlet }, Fields]>([
    ['a step', { step: 'service' }, { sourceIdentifier: 'service' }],
    [
      'an outlet',
      { step: 'check', by: { outlet: 'no' } },
      { sourceIdentifier: 'check', sourceOutletIdentifier: 'no' },
    ],
    [
      'a fallback',
      { step: 'approval', by: { fallback: true } },
      { sourceIdentifier: 'approval', fallback: true },
    ],
  ])('connects it after %s in the same change', (_case, after, connection) => {
    const { definition } = added(DEFINITION, { after });

    expect(listOf(definition, 'nodes')).toHaveLength(6);
    expect(listOf(definition, 'connections').slice(0, 5)).toEqual(DEFINITION.connections);
    expect(listOf(definition, 'connections').slice(5)).toEqual([
      { targetIdentifier: 'deploy', ...connection },
    ]);
  });

  it.each<[string, StepType, { step: string; by?: Outlet }]>([
    ['a step that does not exist', 'WEBHOOK', { step: 'gone' }],
    ['a condition with no outlet', 'WEBHOOK', { step: 'check' }],
    ['a condition that has its fallback', 'WEBHOOK', { step: 'check', by: { fallback: true } }],
    ['a step, when it is a trigger', 'EVENT_TRIGGER', { step: 'service' }],
  ])('adds it with no connection after %s', (_case, type, after) => {
    const { definition } = added(DEFINITION, { type, after });

    expect(listOf(definition, 'nodes')).toHaveLength(6);
    expect(definition.connections).toEqual(DEFINITION.connections);
  });
});

describe('deleteStep', () => {
  it('deletes it and the connections of both ends, and nothing else changes', () => {
    const result = deleteStep(DEFINITION, 'approval');

    expectOnly(result, ({ nodes, connections }) => {
      nodes.splice(2, 1);
      connections.splice(1, 2);
    });
    const { nodes, connections } = DEFINITION;
    for (const [index, kept] of [nodes[0], nodes[1], nodes[3], nodes[4]].entries()) {
      expect(listOf(result, 'nodes')[index]).toBe(kept);
    }
    for (const [index, kept] of [connections[0], connections[3], connections[4]].entries()) {
      expect(listOf(result, 'connections')[index]).toBe(kept);
    }
  });

  it('gives the same definition when the step does not exist', () => {
    expect(deleteStep(DEFINITION, 'gone')).toBe(DEFINITION);
    expect(deleteStep(DEFINITION, 'constructor')).toBe(DEFINITION);
  });

  it('does not make connections that were not there', () => {
    const definition = freeze({ nodes: [webhook('a'), webhook('b')] });

    expect(deleteStep(definition, 'a')).toEqual({ nodes: [webhook('b')] });
  });
});

describe('renameStep', () => {
  it('changes only the title', () => {
    const result = renameStep(DEFINITION, 'repository', 'Make it');

    expectOnly(result, ({ nodes }) => {
      Object.assign(nodes[3] ?? {}, { title: 'Make it' });
    });
    expectSameNodes(result, [3]);
    expect(result.connections).toBe(DEFINITION.connections);
    const [before, after] = [DEFINITION.nodes[3], listOf(result, 'nodes')[3] as Fields];
    expect(after.config).toBe(before?.config);
    expect(after.variables).toBe(before?.variables);
  });

  it('gives a title to a step that had none', () => {
    const result = renameStep(DEFINITION, 'check', 'Is it for production?');

    expect(listOf(result, 'nodes')[1]).toEqual({
      ...DEFINITION.nodes[1],
      title: 'Is it for production?',
    });
  });

  it.each(['', '   '])('deletes the title with "%s"', (title) => {
    const result = renameStep(DEFINITION, 'form', title);

    expectOnly(result, ({ nodes }) => {
      delete nodes[0]?.title;
    });
    expect(listOf(result, 'nodes')[0]).not.toHaveProperty('title');
  });
});

describe('connectRefusal', () => {
  const refusal = (source: string, target: string, by?: Outlet, definition: Changed = DEFINITION) =>
    connectRefusal(definition, { source, target, ...(by !== undefined && { by }) });

  it.each<[string, string, string, Outlet]>([
    ['a trigger to an action', 'form', 'repository', undefined],
    ['another outlet', 'check', 'repository', { outlet: 'no' }],
    ['the same outlet to another step', 'check', 'repository', { outlet: 'yes' }],
    ['another outlet to the same step', 'check', 'approval', { outlet: 'no' }],
    ['the fallback of an input that continues', 'approval', 'service', { fallback: true }],
  ])('accepts %s', (_case, source, target, by) => {
    expect(refusal(source, target, by)).toBeUndefined();
  });

  it.each<[string, string, string, string, Outlet]>([
    ['missing', 'the source does not exist', 'gone', 'service', undefined],
    ['missing', 'the target does not exist', 'repository', 'gone', undefined],
    ['missing', 'the source does not exist, before a trigger', 'gone', 'form', undefined],
    ['trigger', 'the target is a trigger', 'service', 'form', undefined],
    ['trigger', 'a trigger goes to itself', 'form', 'form', undefined],
    ['itself', 'a step goes to itself', 'repository', 'repository', undefined],
    ['itself', 'a condition goes to itself with no outlet', 'check', 'check', undefined],
    ['outlet', 'a condition has no outlet chosen', 'check', 'repository', undefined],
    ['outlet', 'a condition does not have it', 'check', 'repository', { outlet: 'maybe' }],
    ['outlet', 'an input does not have it', 'approval', 'service', { outlet: 'reject' }],
    ['outlet', 'a webhook has none', 'repository', 'service', { outlet: 'yes' }],
    ['outlet', 'a webhook has no fallback', 'repository', 'service', { fallback: true }],
    ['repeated', 'it is there', 'repository', 'service', undefined],
    ['repeated', 'it is there with its outlet', 'check', 'approval', { outlet: 'yes' }],
    ['repeated', 'the fallback is there', 'check', 'service', { fallback: true }],
    ['fallback', 'there is another fallback', 'check', 'repository', { fallback: true }],
    ['cycle', 'it goes back', 'service', 'check', undefined],
    ['cycle', 'it goes back one step', 'service', 'repository', undefined],
  ])('says %s when %s', (expected, _case, source, target, by) => {
    expect(refusal(source, target, by)).toBe(expected);
  });

  it('says outlet for the fallback of an input that fails when its time ends', () => {
    const definition = setConfig(DEFINITION, 'approval', ['onTimeout'], 'fail');

    expect(refusal('approval', 'service', { fallback: true }, definition)).toBe('outlet');
  });

  it('says outlet before repeated', () => {
    const definition = {
      ...DEFINITION,
      connections: [{ sourceIdentifier: 'check', targetIdentifier: 'service' }],
    };

    expect(refusal('check', 'service', undefined, definition)).toBe('outlet');
  });

  it('says fallback before cycle', () => {
    const definition = freeze({
      nodes: [webhook('a'), { identifier: 'b', config: { type: 'CONDITION' } }, webhook('c')],
      connections: [
        { sourceIdentifier: 'a', targetIdentifier: 'b' },
        { sourceIdentifier: 'b', targetIdentifier: 'c', fallback: true },
      ],
    });

    expect(refusal('b', 'a', { fallback: true }, definition)).toBe('fallback');
  });

  it('accepts the connection 100 and not the 101, after every other reason', () => {
    expect(MAX_CONNECTIONS).toBe(100);
    const names = Array.from({ length: 15 }, (_, index) => `s${String(index)}`);
    // Every step to all of the next ones: 105.
    const all = names.flatMap((sourceIdentifier, index) =>
      names.slice(index + 1).map((targetIdentifier) => ({ sourceIdentifier, targetIdentifier })),
    );
    const withFirst = (count: number): Changed =>
      freeze({ nodes: names.map((name) => webhook(name)), connections: all.slice(0, count) });

    expect(refusal('s13', 's14', undefined, withFirst(99))).toBeUndefined();
    expect(refusal('s13', 's14', undefined, withFirst(100))).toBe('tooMany');
    expect(refusal('s0', 's1', undefined, withFirst(100))).toBe('repeated');
    expect(refusal('s9', 's0', undefined, withFirst(100))).toBe('cycle');
    const full = withFirst(100);
    expect(connect(full, { source: 's13', target: 's14' })).toBe(full);
    const { definition } = added(full, { after: { step: 's14' } });
    expect(listOf(definition, 'nodes')).toHaveLength(16);
    expect(listOf(definition, 'connections')).toHaveLength(100);
  });
});

describe('connect', () => {
  it.each<[string, { source: string; target: string; by?: Outlet }, Fields]>([
    [
      'two steps',
      { source: 'form', target: 'repository' },
      { sourceIdentifier: 'form', targetIdentifier: 'repository' },
    ],
    [
      'an outlet',
      { source: 'check', target: 'repository', by: { outlet: 'no' } },
      {
        sourceIdentifier: 'check',
        targetIdentifier: 'repository',
        sourceOutletIdentifier: 'no',
      },
    ],
    [
      'a fallback',
      { source: 'approval', target: 'service', by: { fallback: true } },
      { sourceIdentifier: 'approval', targetIdentifier: 'service', fallback: true },
    ],
  ])('connects %s, and nothing else changes', (_case, link, connection) => {
    const result = connect(DEFINITION, link);

    expectOnly(result, ({ connections }) => {
      connections.push(connection);
    });
    expect(Object.keys(listOf(result, 'connections').at(-1) as Fields)).toEqual(
      Object.keys(connection),
    );
    expect(result.nodes).toBe(DEFINITION.nodes);
    for (const [index, kept] of DEFINITION.connections.entries()) {
      expect(listOf(result, 'connections')[index]).toBe(kept);
    }
  });

  it('makes the connections when there are none', () => {
    const definition = freeze({ nodes: [webhook('a'), webhook('b')] });

    expect(connect(definition, { source: 'a', target: 'b' })).toEqual({
      nodes: definition.nodes,
      connections: [{ sourceIdentifier: 'a', targetIdentifier: 'b' }],
    });
  });

  it.each<[string, string, string, Outlet]>([
    ['a cycle', 'service', 'check', undefined],
    ['one that is there', 'repository', 'service', undefined],
    ['a second fallback', 'check', 'repository', { fallback: true }],
    ['a step that does not exist', 'form', 'gone', undefined],
  ])('gives the same definition for %s', (_case, source, target, by) => {
    const link = { source, target, ...(by !== undefined && { by }) };

    expect(connect(DEFINITION, link)).toBe(DEFINITION);
  });
});

describe('disconnect', () => {
  it('deletes one, and nothing else changes', () => {
    const result = disconnect(DEFINITION, 1);

    expectOnly(result, ({ connections }) => {
      connections.splice(1, 1);
    });
    expect(result.nodes).toBe(DEFINITION.nodes);
    expect(listOf(result, 'connections')[0]).toBe(DEFINITION.connections[0]);
    expect(listOf(result, 'connections')[1]).toBe(DEFINITION.connections[2]);
  });

  it.each([-1, 5, 0.5, Number.NaN])('gives the same definition for the index %s', (index) => {
    expect(disconnect(DEFINITION, index)).toBe(DEFINITION);
  });

  it('gives the same definition when there are no connections', () => {
    const definition = freeze({ nodes: [webhook('a')] });

    expect(disconnect(definition, 0)).toBe(definition);
  });
});

describe('setConfig', () => {
  const configOf = (definition: Changed, index: number) =>
    (listOf(definition, 'nodes')[index] as { config: Fields }).config;

  it('changes a field in its place, and nothing else', () => {
    const result = setConfig(DEFINITION, 'repository', ['url'], 'https://example.com');

    expectOnly(result, ({ nodes }) => {
      Object.assign(nodes[3]?.config ?? {}, { url: 'https://example.com' });
    });
    expectSameNodes(result, [3]);
    expect(result.connections).toBe(DEFINITION.connections);
    expect(configOf(result, 3).retries).toBe(DEFINITION.nodes[3]?.config.retries);
    expect(configOf(result, 3).headers).toBe(DEFINITION.nodes[3]?.config.headers);
  });

  it('changes a field inside others, and the unknown ones next to it stay', () => {
    const result = setConfig(DEFINITION, 'repository', ['retries', 'wait', 'seconds'], 9);

    expectOnly(result, ({ nodes }) => {
      Object.assign(nodes[3]?.config ?? {}, { retries: { times: 3, wait: { seconds: 9 } } });
    });
  });

  it.each<[string, readonly string[], unknown, Fields]>([
    ['one object', ['event', 'type'], 'ENTITY_CREATED', { event: { type: 'ENTITY_CREATED' } }],
    ['two objects', ['a', 'b', 'c'], false, { a: { b: { c: false } } }],
    ['an object instead of a text', ['url', 'host'], 'x', { url: { host: 'x' } }],
    ['an object instead of null', ['nothing', 'more'], 1, { nothing: { more: 1 } }],
  ])('makes %s on the way', (_case, path, value, expected) => {
    const definition = freeze({ nodes: [webhook('a', { url: 'https://x', nothing: null })] });

    expect(configOf(setConfig(definition, 'a', path, value), 0)).toEqual({
      type: 'WEBHOOK',
      url: 'https://x',
      nothing: null,
      ...expected,
    });
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['false', false],
    ['an empty text', ''],
    ['a list', [{ a: 1 }]],
  ])('writes %s as a value', (_case, value) => {
    const result = setConfig(DEFINITION, 'service', ['mapping'], value);

    expect(configOf(result, 4)).toEqual({
      type: 'UPSERT_ENTITY',
      blueprintIdentifier: 'service',
      mapping: value,
    });
  });

  it('deletes a field with undefined', () => {
    const result = setConfig(DEFINITION, 'repository', ['url'], undefined);

    expect(Object.keys(configOf(result, 3))).toEqual(['type', 'retries', 'headers']);
    expectSameNodes(result, [3]);
  });

  it('leaves an empty object when its last field is deleted', () => {
    const result = setConfig(DEFINITION, 'repository', ['retries', 'wait', 'seconds'], undefined);

    expect(configOf(result, 3).retries).toEqual({ times: 3, wait: {} });
  });

  it('gives the same definition when the value is there', () => {
    const headers = DEFINITION.nodes[3]?.config.headers;

    expect(setConfig(DEFINITION, 'repository', ['retries', 'times'], 3)).toBe(DEFINITION);
    expect(setConfig(DEFINITION, 'repository', ['headers'], headers)).toBe(DEFINITION);
  });

  it.each(['__proto__', 'constructor', 'prototype'])(
    'gives the same definition with %s anywhere in the path',
    (key) => {
      for (const path of [[key], [key, 'polluted'], ['headers', key], ['headers', key, 'x']]) {
        expect(setConfig(DEFINITION, 'repository', path, 'bad')).toBe(DEFINITION);
        expect(setConfig(DEFINITION, 'repository', path, undefined)).toBe(DEFINITION);
      }
      expect(({} as Fields).polluted).toBeUndefined();
    },
  );
});

describe('stepsThatName', () => {
  const naming = (config: Fields, rest: Fields = {}) =>
    freeze({ nodes: [webhook('repo'), webhook('other', config, rest)] });

  it.each<[string, Fields, Fields]>([
    ['a text', { url: 'https://x/{{ .outputs.repo.body.id }}' }, {}],
    ['the end of a text', { expression: '.outputs.repo' }, {}],
    ['brackets', { url: '{{ .outputs["repo"].status }}' }, {}],
    ['an object of a list', { body: { items: [1, null, { id: '{{ .outputs.repo.id }}' }] } }, {}],
    ['an expression of an outlet', { outlets: [{ expression: '.outputs.repo == 1' }] }, {}],
    ['the variables', {}, { variables: { a: { b: '{{ .outputs.repo.id }}' } } }],
    ['a second mention', { url: '.outputs.repository .outputs.repo' }, {}],
  ])('finds it in %s', (_case, config, rest) => {
    expect(stepsThatName(naming(config, rest), 'repo')).toEqual(['other']);
  });

  it.each<[string, Fields, Fields]>([
    ['a longer name', { url: '.outputs.repository' }, {}],
    ['a name with a hyphen', { url: '.outputs.repo-2' }, {}],
    ['a name with an underscore', { url: '.outputs.repo_2' }, {}],
    ['a longer name in brackets', { url: '.outputs["repo-2"]' }, {}],
    ['the name alone', { url: 'https://x/repo' }, {}],
    ['a title', {}, { title: 'Uses .outputs.repo' }],
  ])('does not find it in %s', (_case, config, rest) => {
    expect(stepsThatName(naming(config, rest), 'repo')).toEqual([]);
  });

  it('gives the other steps, in the order of the nodes and once each', () => {
    const url = '.outputs["my-node"].a .outputs["my-node"].b';
    const nodes = ['z', 'my-node', 'a'].map((name) => webhook(name, { url, body: url }));

    expect(stepsThatName(freeze({ nodes }), 'my-node')).toEqual(['z', 'a']);
  });

  it('takes the identifier as a text and not as a pattern', () => {
    const definition = freeze({
      nodes: [webhook('a.c'), webhook('b', { url: '.outputs.abc' }), webhook('a(')],
    });

    expect(stepsThatName(definition, 'a.c')).toEqual([]);
    expect(stepsThatName(definition, 'a(')).toEqual([]);
  });
});

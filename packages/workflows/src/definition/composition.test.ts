/**
 * Unit tests for task 3.2 of openspec/changes/archive/2026-12-28-055-workflow-approvals-and-composition (design D3, D4): a
 * workflow that calls another, one that others call, and one that starts at the end of another. All
 * through `parseDefinition`. That the names exist is checked by the service, with what `namesOf` gives.
 */
import { describe, expect, it } from 'vitest';

import {
  changed,
  expectInvalid,
  expectOverLimit,
  graph,
  link,
  trigger,
  webhook,
  type Json,
} from './__fixtures__/definition.js';
import { expressionsOf, namesOf, parseDefinition, summaryOf } from './parse.js';

const START = '/nodes/0/config';
const CALL = '/nodes/1/config';
/** The identifier of every definition that `graph` builds. */
const ITSELF = 'graph';

function call(config: Json = {}): Json {
  return {
    identifier: 'call',
    config: {
      type: 'EXECUTE_WORKFLOW',
      workflowIdentifier: 'create-environment',
      triggerIdentifier: 'called',
      ...config,
    },
  };
}

function calling(config: Json = {}): Json {
  return graph(
    [trigger('form'), call(config), webhook('after')],
    [link('form', 'call'), link('call', 'after')],
  );
}

/** Starts with a trigger with `config`, then `a` -> `b`, and `c` after another trigger. */
function starting(config: Json): Json {
  return graph(
    [{ identifier: 'start', config }, webhook('a'), webhook('b'), trigger('form'), webhook('c')],
    [link('start', 'a'), link('a', 'b'), link('form', 'c')],
  );
}

const called = (config: Json = {}) => starting({ type: 'WORKFLOW_TRIGGER', ...config });
const following = (config: Json = {}) =>
  starting({
    type: 'WORKFLOW_RUN_CONCLUDED_TRIGGER',
    workflowIdentifier: 'deploy',
    ...config,
  });

function expectAccepted(input: unknown): void {
  expect(() => parseDefinition(input)).not.toThrow();
}

/** `value` at `pointer` of `input` is refused there, or at `path`. */
function expectRefused(
  input: Json,
  pointer: string,
  value: unknown,
  path: string | RegExp = pointer,
): string {
  return expectInvalid(() => parseDefinition(changed(input, pointer, value)), path);
}

describe('A workflow calls another (3.2)', () => {
  it('fills the defaults', () => {
    const config = parseDefinition(calling()).nodes[1]?.config;
    expect(config).toMatchObject({
      type: 'EXECUTE_WORKFLOW',
      workflowIdentifier: 'create-environment',
      triggerIdentifier: 'called',
      wait: true,
      onFailure: 'terminate',
      timeoutMinutes: 1440,
    });
    expect(config).toHaveProperty('input', {});
  });

  it('keeps what is written', () => {
    const written = { wait: true, onFailure: 'continue', timeoutMinutes: 60 };
    expect(parseDefinition(calling(written)).nodes[1]?.config).toMatchObject(written);
    expect(parseDefinition(calling({ wait: false })).nodes[1]?.config).toMatchObject({
      wait: false,
    });
  });

  it.each([1, 43_200])('accepts %i minutes', (timeoutMinutes) => {
    expectAccepted(calling({ timeoutMinutes }));
  });

  it.each(['workflowIdentifier', 'triggerIdentifier'])('refuses one without %s', (key) => {
    expectRefused(calling(), `${CALL}/${key}`, undefined);
  });

  it.each<[string, unknown]>([
    ['workflowIdentifier', '{{ .outputs.trigger.workflow }}'],
    ['workflowIdentifier', '1st'],
    ['triggerIdentifier', '{{ .outputs.trigger.name }}'],
    ['triggerIdentifier', 1],
    ['input', 'text'],
    ['input', ['a']],
    ['wait', 'yes'],
    ['onFailure', 'fail'],
    ['timeoutMinutes', 0],
    ['timeoutMinutes', 43_201],
    ['timeoutMinutes', 1.5],
  ])('refuses %s with %j', (key, value) => {
    expectRefused(calling(), `${CALL}/${key}`, value);
  });

  it('refuses an option that it does not have, and says so', () => {
    expect(expectRefused(calling(), `${CALL}/unknown`, 'x')).toMatch(/not supported/i);
  });

  it.each<[string, unknown]>([
    ['onFailure', 'terminate'],
    ['timeoutMinutes', 60],
  ])('refuses %s when it does not wait', (key, value) => {
    expectRefused(calling({ wait: false }), `${CALL}/${key}`, value);
  });

  it('refuses itself', () => {
    expectRefused(calling(), `${CALL}/workflowIdentifier`, ITSELF);
  });

  it('has templates in its input, with their expressions among those of the workflow', () => {
    const input = {
      service: '{{ .outputs.trigger.service }}',
      options: { count: [1, '{{ .a }}'] },
    };
    const found = expressionsOf(parseDefinition(calling({ input })));
    expect(found.map(({ path, code }) => [path, code.trim()])).toEqual([
      [`${CALL}/input/service`, '.outputs.trigger.service'],
      [`${CALL}/input/options/count/1`, '.a'],
    ]);
  });

  it.each([
    ['a secret', '{{ .secrets.KEY }}'],
    ['the output of a node that comes after', '{{ .outputs.after.x }}'],
  ])('refuses %s in its input', (_name, text) => {
    expectRefused(calling(), `${CALL}/input`, { a: { b: text } }, `${CALL}/input/a/b`);
  });

  it('can have variables, without secrets', () => {
    const link = { link: '{{ .result.output.link }}' };
    const input = changed(calling(), '/nodes/1/variables', link);
    expect(parseDefinition(input).nodes[1]).toHaveProperty('variables.link');
    expect(expressionsOf(parseDefinition(input)).map(({ path }) => path)).toEqual([
      '/nodes/1/variables/link',
    ]);
    expectRefused(input, '/nodes/1/variables/link', '{{ .secrets.KEY }}');
  });
});

describe('a trigger that other workflows call (3.2)', () => {
  it('fills the defaults', () => {
    const config = parseDefinition(called()).nodes[0]?.config;
    expect(config).toMatchObject({ type: 'WORKFLOW_TRIGGER', published: true });
    expect(config).toHaveProperty('output', {});
  });

  it('has a form as a manual trigger', () => {
    const properties = { zone: { type: 'string' }, app: { type: 'string' } };
    const userInputs = { properties, required: ['app'], order: ['zone'] };
    const input = called({ published: false, userInputs });
    expect(parseDefinition(input).nodes[0]?.config).toMatchObject({
      published: false,
      userInputs: { required: ['app'], order: ['zone', 'app'] },
    });
    expectRefused(input, `${START}/userInputs/required/0`, 'nobody');
    expectRefused(input, `${START}/userInputs/buttons`, []);
  });

  it.each(['inputSchema', 'permissions', 'condition', 'unknown'])(
    'refuses the option %s, and says so',
    (key) => {
      expect(expectRefused(called(), `${START}/${key}`, {})).toMatch(/not supported/i);
    },
  );

  it.each<[string, unknown]>([
    ['published', 'yes'],
    ['output', 'text'],
    ['output', ['a']],
  ])('refuses %s with %j', (key, value) => {
    expectRefused(called(), `${START}/${key}`, value);
  });

  it.each(['workflowRunIdentifier', 'status', 'error'])(
    'refuses %s in its output, which the platform writes',
    (key) => {
      expectRefused(called({ output: {} }), `${START}/output/${key}`, 'x');
    },
  );

  it.each(['start', 'a', 'b', 'c', 'form'])('can use in its output the one of %s', (name) => {
    const output = { deep: [{ link: `{{ .outputs.${name}.link }}` }] };
    const found = expressionsOf(parseDefinition(called({ output })));
    expect(found.map(({ path, code }) => [path, code.trim()])).toEqual([
      [`${START}/output/deep/0/link`, `.outputs.${name}.link`],
    ]);
  });

  it.each([
    ['A name that does not exist', '{{ .outputs.nobody.link }}'],
    ['A name that does not exist, in brackets', '{{ .outputs["nobody"].link }}'],
    ['a second name that does not exist', '{{ .outputs.a.x + .outputs.nobody.x }}'],
    ['a secret', '{{ .secrets.KEY }}'],
  ])('refuses in its output %s', (_name, text) => {
    expectRefused(called({ output: {} }), `${START}/output/link`, text);
  });
});

describe('The end of a run starts another workflow (3.2)', () => {
  it('fills the defaults', () => {
    const config = parseDefinition(following()).nodes[0]?.config;
    expect(config).toMatchObject({
      type: 'WORKFLOW_RUN_CONCLUDED_TRIGGER',
      workflowIdentifier: 'deploy',
      published: true,
    });
    const { results } = config as unknown as { readonly results: readonly string[] };
    expect([...results].sort()).toEqual(['CANCELLED', 'FAILED', 'SUCCESS']);
  });

  it.each([[['FAILED']], [['CANCELLED']], [['SUCCESS', 'FAILED', 'CANCELLED']]])(
    'Only the results that it asks for: %j',
    (results) => {
      expect(parseDefinition(following({ results })).nodes[0]?.config).toHaveProperty(
        'results',
        results,
      );
    },
  );

  it('Only the failures', () => {
    const written = { results: ['FAILED'], published: false };
    expect(parseDefinition(following(written)).nodes[0]?.config).toMatchObject(written);
  });

  it.each<[string, unknown, string | RegExp]>([
    ['without a workflow', undefined, `${START}/workflowIdentifier`],
    ['of itself', ITSELF, `${START}/workflowIdentifier`],
    ['of a workflow from the data', '{{ .a }}', `${START}/workflowIdentifier`],
  ])('refuses one %s', (_name, value, path) => {
    expectRefused(following(), `${START}/workflowIdentifier`, value, path);
  });

  it.each<[string, unknown, string | RegExp]>([
    ['none', [], `${START}/results`],
    ['a text', 'FAILED', `${START}/results`],
    ['one twice', ['FAILED', 'FAILED'], new RegExp(`^${START}/results(/1)?$`)],
    ['one that does not exist', ['FAILED', 'TIMED_OUT'], `${START}/results/1`],
  ])('refuses as results %s', (_name, results, path) => {
    expectRefused(following(), `${START}/results`, results, path);
  });

  it.each(['condition', 'userInputs', 'unknown'])('refuses the option %s, and says so', (key) => {
    expect(expectRefused(following(), `${START}/${key}`, {})).toMatch(/not supported/i);
  });
});

describe('the new triggers are triggers (3.2)', () => {
  it.each([
    ['WORKFLOW_TRIGGER', called],
    ['WORKFLOW_RUN_CONCLUDED_TRIGGER', following],
  ])('%s starts a workflow, has no variables, and nothing goes to it', (type, build) => {
    const input = build();
    expectAccepted(input);
    expect(summaryOf(input).triggerTypes).toEqual([type, 'SELF_SERVE_TRIGGER']);
    expectRefused(input, '/nodes/0/variables', { a: 'b' });
    expectRefused(input, '/connections/2', link('form', 'start'), /^\/connections\/2(\/|$)/);
  });

  it('count in the limit of triggers', () => {
    const many = (count: number) =>
      graph(
        Array.from({ length: count }, (_, index) => ({
          identifier: `t${String(index)}`,
          config: { type: 'WORKFLOW_TRIGGER' },
        })),
        [],
      );
    expectAccepted(many(10));
    expectOverLimit(() => parseDefinition(many(11)));
  });
});

describe('what these nodes name (3.2)', () => {
  it('gives the workflows, with the trigger of one that is called', () => {
    const input = graph(
      [
        {
          identifier: 'start',
          config: { type: 'WORKFLOW_RUN_CONCLUDED_TRIGGER', workflowIdentifier: 'deploy' },
        },
        call(),
      ],
      [link('start', 'call')],
    );
    expect(namesOf(parseDefinition(input))).toHaveProperty('workflows', [
      { name: 'deploy', path: `${START}/workflowIdentifier` },
      { name: 'create-environment', trigger: 'called', path: `${CALL}/workflowIdentifier` },
    ]);
  });

  it('gives none when there is none', () => {
    const input = graph([trigger('form')], []);
    expect(namesOf(parseDefinition(input))).toHaveProperty('workflows', []);
  });

  it('gives the blueprints of the form of a trigger that is called', () => {
    const properties = { service: { type: 'string', format: 'entity', blueprint: 'service' } };
    const input = called({ userInputs: { properties } });
    expect(namesOf(parseDefinition(input)).blueprints).toEqual([
      { name: 'service', path: `${START}/userInputs/properties/service/blueprint` },
    ]);
  });
});

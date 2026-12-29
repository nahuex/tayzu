/**
 * Unit tests for tasks 2.1 to 2.5 of openspec/changes/010-workflow-self-service-forms (design D2, D3, D6, Limits): what
 * the form of a trigger may have. All through `parseDefinition`, and no database.
 *
 * Where the design does not say which of two parts is wrong, the test accepts the place of both.
 */
import { createJqRunner } from '@tayzu/expressions';
import { afterAll, describe, expect, it } from 'vitest';

import {
  FORM,
  MARKER,
  changed,
  expectInvalid,
  graph,
  link,
  webhook,
  type Json,
} from './__fixtures__/definition.js';
import { expressionsOf, namesOf, parseDefinition } from './parse.js';
import { compileExpressions } from './template.js';

const INPUTS = `${FORM}/userInputs`;
const B = '/properties/b';
const SERVICE = '/properties/service';
const TEXT = { type: 'string' };
const ENTITY = { type: 'string', format: 'entity', blueprint: 'service' };

const jq = createJqRunner();
afterAll(() => jq.close());

const query = (jqQuery: string): Json => ({ jqQuery });
const rule = (constraint: string, message = 'Does not fit'): Json => ({ constraint, message });
const page = (order: readonly string[], rest: Json = {}): Json => ({
  title: 'Page',
  order,
  ...rest,
});
const where = (value: unknown, operator = '='): Json => ({
  combinator: 'and',
  rules: [{ property: 'tier', operator, value }],
});

function range<Item>(count: number, build: (index: number) => Item): Item[] {
  return Array.from({ length: count }, (_, index) => build(index));
}

function triggered(userInputs: Json, type = 'SELF_SERVE_TRIGGER'): Json {
  // `changed` keeps one object that is in two places as one, so each field gets its own.
  const own = JSON.parse(JSON.stringify(userInputs)) as Json;
  return graph(
    [{ identifier: 'form', config: { type, userInputs: own } }, webhook('hook')],
    [link('form', 'hook')],
  );
}

/** `b` comes after `c`, `service` and `services`, and before `a`. */
function base(type?: string): Json {
  const services = { type: 'array', items: ENTITY };
  return triggered(
    {
      properties: { a: TEXT, b: TEXT, c: TEXT, service: ENTITY, services },
      order: ['c', 'service', 'services', 'b', 'a'],
    },
    type,
  );
}

/** With `value` at `pointer` of the form. */
function having(pointer: string, value: unknown): Json {
  return changed(base(), `${INPUTS}${pointer}`, value);
}

/** `a`, `b` and `c`, in these pages. */
function paged(steps: readonly Json[], rest: Json = {}): Json {
  return triggered({ properties: { a: TEXT, b: TEXT, c: TEXT }, steps, ...rest });
}

function configOf(input: Json): Json {
  return parseDefinition(input).nodes[0]?.config as unknown as Json;
}

function formOf(input: Json): Json & { properties: Record<string, Json> } {
  return configOf(input)['userInputs'] as Json & { properties: Record<string, Json> };
}

function expectAccepted(input: Json): void {
  expect(() => parseDefinition(input)).not.toThrow();
}

/** `path` is inside of the form. */
function expectRefused(input: Json, path: string | RegExp): void {
  expectInvalid(() => parseDefinition(input), typeof path === 'string' ? `${INPUTS}${path}` : path);
}

function limitOf(input: Json): unknown {
  try {
    parseDefinition(input);
  } catch (error: unknown) {
    const { code, details } = error as { code?: unknown; details?: { limit?: unknown } };
    return [code, details?.limit];
  }
  return 'accepted';
}

describe('the switches and the default of a field (2.1)', () => {
  it('reads the three switches, fixed or with jq', () => {
    const code = '.form.c == "x" and .form["service"] != null';
    for (const key of ['visible', 'disabled', 'readOnly']) {
      const at = `${B}/${key}`;
      const read = (value: unknown) => formOf(having(at, value)).properties['b']?.[key];
      expect(read(true)).toBe(true);
      expect(read(false)).toBe(false);
      expect(read(query(code))).toEqual({ path: `${INPUTS}${at}/jqQuery`, code });
    }
  });

  it('reads a default with jq, and keeps a plain one where it was', () => {
    const code = '.trigger.by.user.email';
    const computed = formOf(having(`${B}/default`, query(code))).properties['b'];
    expect(computed?.['computedDefault']).toEqual({ path: `${INPUTS}${B}/default/jqQuery`, code });
    expect(computed?.['definition']).not.toHaveProperty('default');

    const plain = formOf(having(`${B}/default`, 'x')).properties['b'];
    expect(plain).not.toHaveProperty('computedDefault');
    expect(plain?.['definition']).toHaveProperty('default', 'x');
  });

  it.each<[string, string, unknown, string | RegExp]>([
    ['a key that only Port has, in a field', `${B}/encryption`, 'aes256-gcm', `${B}/encryption`],
    ['a key that only Port has, in the form', '/titles', {}, '/titles'],
    ['a text as a switch', `${B}/visible`, 'yes', `${B}/visible`],
    [
      'another key next to jqQuery',
      `${B}/visible`,
      { jqQuery: 'true', x: 1 },
      /\/b\/visible(\/x)?$/,
    ],
    ['an empty query', `${B}/visible`, query(' '), `${B}/visible/jqQuery`],
    ['env', `${B}/disabled`, query('env.HOME'), `${B}/disabled/jqQuery`],
    ['a secret', `${B}/readOnly`, query('.secrets.KEY'), `${B}/readOnly/jqQuery`],
    ['an output', `${B}/default`, query('.outputs.trigger.x'), `${B}/default/jqQuery`],
  ])('refuses %s', (_name, pointer, value, path) => {
    expectRefused(having(pointer, value), path);
  });

  it.each<[string, string, unknown]>([
    ['a switch', `${B}/visible/jqQuery`, query('.form.c ==')],
    ['a rule', '/validations/0/constraint', [rule('.form.c ==')]],
  ])('refuses %s that does not compile', async (_name, at, value) => {
    const pointer = at.startsWith(B) ? `${B}/visible` : '/validations';
    const expressions = expressionsOf(parseDefinition(having(pointer, value)));
    await expect(compileExpressions(expressions, jq)).rejects.toMatchObject({
      code: 'CATALOG_VALIDATION_FAILED',
      issues: [{ path: `${INPUTS}${at}` }],
    });
  });
});

describe('In a step that waits for people (2.1)', () => {
  it.each<[string, unknown]>([
    ['/properties/app/visible', true],
    ['/properties/app/disabled', false],
    ['/properties/app/readOnly', query('true')],
    ['/properties/app/default', query('"x"')],
    ['/properties/app/dependsOn', []],
    ['/properties/app/dataset', where('x')],
    ['/properties/app/sort', { property: '$title', order: 'asc' }],
    ['/validations', [rule('true')]],
    ['/steps', [page(['app'])]],
  ])('refuses %s', (pointer, value) => {
    const ask = {
      identifier: 'ask',
      config: {
        type: 'INPUT',
        description: 'Go?',
        userInputs: { properties: { app: ENTITY }, buttons: [{ identifier: 'ok', label: 'Ok' }] },
        outlets: [{ evaluationMethod: 'button', identifier: 'ok', numOfResponders: 1 }],
        responders: { teams: ['platform'] },
      },
    };
    const form = { identifier: 'form', config: { type: 'SELF_SERVE_TRIGGER' } };
    const input = graph([form, ask], [link('form', 'ask')]);
    expectAccepted(input);
    const at = `/nodes/1/config/userInputs${pointer}`;
    const path = pointer.endsWith('/default') ? /^\/nodes\/1\/.*\/app\/default(\/jqQuery)?$/ : at;
    expectInvalid(() => parseDefinition(changed(input, at, value)), path);
  });
});

describe('what an expression sees (2.1, 2.2; D3)', () => {
  it.each([
    ['itself', '.form.b'],
    ['one that comes later', '.form.a'],
    ['one that comes later, in brackets', '.form.c + .form["a"]'],
    ['one that does not exist', `.form["${MARKER}"]`],
  ])('refuses a field that names %s', (_name, code) => {
    for (const key of ['visible', 'default']) {
      expectRefused(having(`${B}/${key}`, query(code)), `${B}/${key}/jqQuery`);
    }
  });

  it('refuses a value of a dataset that names a later field', () => {
    const input = having(`${SERVICE}/dataset`, where(query('.form.b')));
    expectRefused(input, `${SERVICE}/dataset/rules/0/value/jqQuery`);
  });

  it('lets a rule of the whole form name every field, and no other', () => {
    expectAccepted(having('/validations', [rule('.form.a != .form["b"]')]));
    expectRefused(having('/validations', [rule('.form.nothing')]), '/validations/0/constraint');
  });

  it('lets a rule of a page name that page and the ones before', () => {
    const ruled = (code: string) =>
      paged([page(['c']), page(['a'], { validations: [rule(code)] }), page(['b'])]);
    expectAccepted(ruled('.form.a != .form.c'));
    expectRefused(ruled('.form.a != .form.b'), '/steps/1/validations/0/constraint');
  });

  it('follows the order of the pages', () => {
    const steps = [page(['c']), page(['b', 'a'])];
    const seeing = (code: string) => changed(paged(steps), `${INPUTS}${B}/visible`, query(code));
    expectAccepted(seeing('.form.c'));
    expectRefused(seeing('.form.a'), `${B}/visible/jqQuery`);
  });
});

describe('the rules and the pages (2.2)', () => {
  it('reads the rules of a form', () => {
    expect(formOf(having('/validations', [rule('.form.a', 'x'.repeat(100))]))).toMatchObject({
      validations: [
        {
          constraint: { path: `${INPUTS}/validations/0/constraint`, code: '.form.a' },
          message: 'x'.repeat(100),
        },
      ],
    });
  });

  it('reads the pages, and puts their fields one after the other', () => {
    const steps = [
      page(['c'], { title: 'One' }),
      page(['b', 'a'], { validations: [rule('true')] }),
    ];
    const form = formOf(paged(steps));
    expect(form['order']).toEqual(['c', 'b', 'a']);
    expect(form['steps']).toEqual([
      { title: 'One', order: ['c'], validations: [] },
      {
        title: 'Page',
        order: ['b', 'a'],
        validations: [
          {
            constraint: { path: `${INPUTS}/steps/1/validations/0/constraint`, code: 'true' },
            message: 'Does not fit',
          },
        ],
      },
    ]);
  });

  const ALL = [page(['a', 'b', 'c'])];
  it.each<[string, Json, string]>([
    ['rules above the pages', paged(ALL, { validations: [rule('true')] }), '/validations'],
    ['an order above the pages', paged(ALL, { order: ['a'] }), '/order'],
    ['a field in two pages', paged([...ALL, page(['b'])]), '/steps/1/order/0'],
    ['a field in no page', paged([page(['a', 'c'])]), B],
    ['a page with no title', paged([page(['a', 'b', 'c'], { title: '' })]), '/steps/0/title'],
    ['an empty message', having('/validations', [rule('true', '')]), '/validations/0/message'],
    [
      'a message of 101',
      having('/validations', [rule('true', 'x'.repeat(101))]),
      '/validations/0/message',
    ],
  ])('refuses %s', (_name, input, path) => {
    expectRefused(input, path);
  });
});

describe('the list of entities (2.3)', () => {
  it.each(['service', 'services'])('reads the filter and the sort of %s', (name) => {
    const at = `/properties/${name}`;
    const group = (first: unknown, second: unknown) => ({
      combinator: 'and',
      rules: [
        { property: 'tier', operator: '=', value: first },
        {
          combinator: 'or',
          rules: [
            {
              property: '$createdBy',
              operator: '=',
              value: { context: 'user', property: '$identifier' },
            },
            { relation: 'system', operator: '=', value: second },
          ],
        },
      ],
    });
    const sort = { property: '$updatedAt', order: 'desc' };
    const input = having(`${at}/dataset`, group('gold', query('.form.c')));
    const field = formOf(changed(input, `${INPUTS}${at}/sort`, sort)).properties[name];
    expect(field?.['sort']).toEqual(sort);
    expect(field?.['dataset']).toEqual({
      filter: group('gold', null),
      computed: [
        {
          keys: ['rules', 1, 'rules', 1, 'value'],
          expression: {
            path: `${INPUTS}${at}/dataset/rules/1/rules/1/value/jqQuery`,
            code: '.form.c',
          },
        },
      ],
    });
  });

  it.each<[string, string, unknown, string | RegExp]>([
    ['a filter of a text', `${B}/dataset`, where('x'), `${B}/dataset`],
    ['a sort of a text', `${B}/sort`, { property: '$title', order: 'asc' }, `${B}/sort`],
    [
      'a filter inside of the items',
      '/properties/services/items/dataset',
      where('x'),
      '/properties/services/items/dataset',
    ],
    [
      'an operator that 005 does not have',
      `${SERVICE}/dataset`,
      where('x', 'like'),
      `${SERVICE}/dataset/rules/0/operator`,
    ],
    [
      'another object as a value',
      `${SERVICE}/dataset`,
      where({ other: MARKER }),
      /\/service\/dataset\/rules\/0\/value(\/other)?$/,
    ],
    [
      'another order',
      `${SERVICE}/sort`,
      { property: '$title', order: 'up' },
      `${SERVICE}/sort/order`,
    ],
    [
      'a property that a search cannot sort by',
      `${SERVICE}/sort`,
      { property: 'tier', order: 'asc' },
      `${SERVICE}/sort/property`,
    ],
  ])('refuses %s', (_name, pointer, value, path) => {
    expectRefused(having(pointer, value), path);
  });
});

describe('where it is offered (2.4)', () => {
  const offered = (key: string, value: unknown) => changed(base(), `${FORM}/${key}`, value);
  const HUB = { on: 'SELF_SERVICE_HUB', visible: false };

  it('keeps the contexts and the look as written, and names the blueprint', () => {
    const look = {
      contexts: [
        { on: 'ENTITY', userInput: 'service' },
        { on: 'CREATE_ENTITY', blueprintIdentifier: 'system' },
        HUB,
      ],
      variant: 'ALERT',
      actionCardButtonText: 'x'.repeat(15),
      executeActionButtonText: 'Delete',
    };
    const input = Object.entries(look).reduce(
      (form, [key, value]) => changed(form, `${FORM}/${key}`, value),
      base(),
    );
    expect(configOf(input)).toMatchObject(look);
    expect(namesOf(parseDefinition(input)).blueprints).toContainEqual({
      name: 'system',
      path: `${FORM}/contexts/1/blueprintIdentifier`,
    });
  });

  it.each<[string, string, unknown, string]>([
    ['no such field', 'contexts', [{ on: 'ENTITY', userInput: 'nothing' }], '/0/userInput'],
    ['a field of a text', 'contexts', [{ on: 'ENTITY', userInput: 'b' }], '/0/userInput'],
    ['a list of entities', 'contexts', [{ on: 'ENTITY', userInput: 'services' }], '/0/userInput'],
    ['another place', 'contexts', [HUB, { on: 'HOME' }], '/1/on'],
    [
      'a system blueprint',
      'contexts',
      [{ on: 'CREATE_ENTITY', blueprintIdentifier: '_user' }],
      '/0/blueprintIdentifier',
    ],
    ['11 contexts', 'contexts', range(11, () => HUB), ''],
    ['another variant', 'variant', 'DANGER', ''],
    ['16 characters', 'actionCardButtonText', 'x'.repeat(16), ''],
    ['an empty text', 'executeActionButtonText', '', ''],
  ])('refuses %s', (_name, key, value, at) => {
    expectInvalid(() => parseDefinition(offered(key, value)), `${FORM}/${key}${at}`);
  });
});

describe('dependsOn (2.5)', () => {
  it('reads names that come before', () => {
    const field = formOf(having(`${B}/dependsOn`, ['c', 'service'])).properties['b'];
    expect(field?.['dependsOn']).toEqual(['c', 'service']);
  });

  it('refuses a later field, itself, and one that does not exist', () => {
    for (const name of ['a', 'b', MARKER]) {
      expectRefused(having(`${B}/dependsOn`, ['c', name]), `${B}/dependsOn/1`);
    }
  });
});

describe('the limits of a form', () => {
  /** 20 fields with three switches each, and `more` rules. */
  const switches = (more: number) => {
    const field = {
      ...TEXT,
      visible: query('true'),
      disabled: query('true'),
      readOnly: query('true'),
    };
    const properties = Object.fromEntries(range(20, (index) => [`f${String(index)}`, field]));
    return triggered({
      properties,
      ...(more > 0 && { validations: range(more, () => rule('true')) }),
    });
  };
  const pages = (count: number) => {
    const names = range(count, (index) => `f${String(index)}`);
    const properties = Object.fromEntries(names.map((name) => [name, TEXT]));
    return triggered({ properties, steps: names.map((name) => page([name])) });
  };
  const rules = (count: number) =>
    having(
      '/validations',
      range(count, () => rule('true')),
    );
  const rulesOfPage = (count: number) =>
    paged([page(['a', 'b', 'c'], { validations: range(count, () => rule('true')) })]);

  it.each<[string, string, (count: number) => Json, number]>([
    ['pages', 'workflow.maxFormSteps', pages, 5],
    ['rules in a form', 'workflow.maxFormRules', rules, 10],
    ['rules in a page', 'workflow.maxFormRules', rulesOfPage, 10],
    ['rules over 60 expressions', 'workflow.maxFormExpressions', switches, 0],
  ])('refuses more %s (%s)', (_name, limit, build, most) => {
    expectAccepted(build(most));
    expect(limitOf(build(most + 1))).toEqual(['CATALOG_LIMIT_EXCEEDED', limit]);
  });

  it('counts them in the 300 of the workflow', () => {
    const [form] = switches(0)['nodes'] as Json[];
    const names = range(5, (index) => `t${String(index)}`);
    const full = (body: string) =>
      graph(
        [...names.map((identifier) => ({ ...form, identifier })), webhook('hook', { body })],
        names.map((name) => link(name, 'hook')),
      );
    expectAccepted(full('x'));
    expect(limitOf(full('{{ .outputs.trigger.f0 }}'))).toEqual([
      'CATALOG_LIMIT_EXCEEDED',
      'workflow.maxExpressions',
    ]);
  });
});

describe('the whole form', () => {
  it.each(['SELF_SERVE_TRIGGER', 'WORKFLOW_TRIGGER'])('gives every expression of a %s', (type) => {
    const parts: readonly (readonly [string, unknown, string])[] = [
      [`${B}/visible`, query('.form.c'), '/jqQuery'],
      [`${B}/default`, query('"x"'), '/jqQuery'],
      [`${SERVICE}/dataset`, where(query('.form.c')), '/rules/0/value/jqQuery'],
      ['/validations', [rule('.form.a')], '/0/constraint'],
    ];
    const input = parts.reduce(
      (form, [pointer, value]) => changed(form, `${INPUTS}${pointer}`, value),
      base(type),
    );
    const paths = expressionsOf(parseDefinition(input)).map(({ path }) => path);
    expect(paths.sort()).toEqual(parts.map(([at, , inside]) => `${INPUTS}${at}${inside}`).sort());
    expectRefused(
      changed(input, `${INPUTS}${B}/visible`, query('.form.a')),
      `${B}/visible/jqQuery`,
    );
  });

  it('keeps the limits of a list', () => {
    const limits = { minItems: 1, maxItems: 3, uniqueItems: true };
    const input = having('/properties/services', { type: 'array', items: ENTITY, ...limits });
    expect(formOf(input).properties['services']?.['definition']).toMatchObject(limits);
  });

  it('adds nothing to a form with none of this', () => {
    const config = configOf(base());
    expect(Object.keys(config).sort()).toEqual(['permissions', 'published', 'type', 'userInputs']);
    const form = formOf(base());
    expect(Object.keys(form).sort()).toEqual(['order', 'properties', 'required']);
    expect(Object.keys(form.properties['b'] ?? {})).toEqual(['definition']);
    expect(Object.keys(form.properties['service'] ?? {}).sort()).toEqual([
      'definition',
      'reference',
    ]);
  });
});

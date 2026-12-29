/**
 * Unit tests for tasks 3.1 to 3.4 of 010-workflow-self-service-forms (design D1 to D5): how each
 * field of a form is, for what is written in it. They cover the part of "A field that does not
 * apply", "Two values that do not fit", "An expression that fails" and "A filter with no value" of
 * `specs/workflows/spec.md` that needs no database.
 */
import { createJqRunner, ExpressionError, type JqRunner } from '@tayzu/expressions';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { MARKER, type Json } from '../definition/__fixtures__/definition.js';
import { readUserInputs, type UserInputs } from '../definition/inputs.js';
import { effectiveInputs, evaluateForm } from './form.js';
import { readLaunchInputs } from './launch-inputs.js';

type EvaluateInput = Parameters<JqRunner['evaluate']>[0];

const TEXT = { type: 'string' };
const NUMBER = { type: 'number' };
const BOOLEAN = { type: 'boolean' };
const TEXTS = { type: 'array', items: TEXT };
const ENTITY = { type: 'string', format: 'entity', blueprint: 'service' };
const EMAIL = 'ana@example.com';
const ENDLESS = 'last(repeat(1))';

const query = (jqQuery: string): Json => ({ jqQuery });
const rule = (constraint: string, message = 'Does not fit'): Json => ({ constraint, message });
const where = (value: unknown): Json => ({
  combinator: 'and',
  rules: [{ property: 'tier', operator: '=', value }],
});
/** Whether the expressions after `a` see it. */
const HAS_A = { ...BOOLEAN, default: query('.form | has("a")') };

const jq = createJqRunner();
const opened: JqRunner[] = [];

/** One that a test may leave without its thread. It is loaded, so a time is only of the form. */
async function ownRunner(): Promise<JqRunner> {
  const runner = createJqRunner();
  opened.push(runner);
  await load(runner);
  return runner;
}

const load = (runner: JqRunner) =>
  runner.evaluate({
    program: '1',
    objects: [null],
    timeoutMs: 10_000,
    maxObjectBytes: 100,
    maxTotalBytes: 100,
  });

beforeAll(() => load(jq));
afterEach(async () => {
  await Promise.all(opened.splice(0).map((runner) => runner.close()));
});
afterAll(() => jq.close());

/** A runner that keeps what it gets. `evaluate` is what it does, as the real one by default. */
function recorded(evaluate: JqRunner['evaluate'] = (input) => jq.evaluate(input)) {
  const calls: EvaluateInput[] = [];
  const runner: JqRunner = {
    compile: (...args) => jq.compile(...args),
    evaluate: (input) => {
      calls.push(input);
      return evaluate(input);
    },
    close: () => Promise.resolve(),
  };
  return { calls, runner };
}

/** The fields go in the order of their names when `rest` does not say another one. */
function read(properties: Json, rest: Json = {}): UserInputs {
  return readUserInputs({ properties, ...rest }, '', { isLive: true });
}

interface Options {
  readonly email?: string | null;
  readonly runner?: JqRunner;
  readonly timeoutMs?: number;
}

/** 10 seconds, so that a busy machine does not change what a test is not about. */
function evaluate(
  inputs: UserInputs | undefined,
  given: unknown = {},
  { email = EMAIL, runner = jq, timeoutMs = 10_000 }: Options = {},
) {
  return evaluateForm({ inputs, given, email }, { jq: runner, timeoutMs });
}

async function fieldsOf(...args: Parameters<typeof evaluate>) {
  const { fields } = await evaluate(...args);
  return Object.fromEntries(fields.map((field) => [field.identifier, field]));
}

describe('a form, field by field (010, 3.1)', () => {
  it.each<[string, Json, Json, string]>([
    ['a given value', TEXT, { a: 'x' }, 'x'],
    ['a fixed default', { ...TEXT, default: 'x' }, {}, 'x'],
    ['a default that is worked out', { ...TEXT, default: query('"x"') }, {}, 'x'],
    ['a given value over its default', { ...TEXT, default: query('"y"') }, { a: 'x' }, 'x'],
    ['the default, for a value of another type', { ...TEXT, default: 'x' }, { a: 7 }, 'x'],
    [
      'the default of a read-only field that was sent',
      { ...TEXT, default: 'x', readOnly: true },
      { a: 'y' },
      'x',
    ],
  ])('a chain of three starts with %s', async (_what, a, given, value) => {
    const fields = await fieldsOf(
      read({
        a,
        b: { ...TEXT, default: query('.form.a + "1"') },
        c: { ...TEXT, default: query('.form.b + "2"') },
      }),
      given,
    );
    expect(fields['b']?.default).toBe(`${value}1`);
    expect(fields['c']?.default).toBe(`${value}12`);
  });

  it('a value in the middle of a chain goes over its default, also false', async () => {
    const inputs = read({
      a: { ...BOOLEAN, default: true },
      b: { ...BOOLEAN, default: query('.form.a') },
      c: { ...BOOLEAN, default: query('.form.b == false') },
    });
    const fields = await fieldsOf(inputs, { b: false });
    expect([fields['b']?.default, fields['c']?.default]).toEqual([true, true]);
  });

  it('gives each field as it is, in the order of the form', async () => {
    const form = await evaluate(
      read(
        {
          a: { ...TEXT, disabled: query('.form.z == "x"') },
          m: { ...TEXT, default: 'fixed', readOnly: query('true') },
          z: { ...TEXT, visible: true },
          b: { ...TEXT, visible: query('.form.z == "y"') },
        },
        { order: ['z', 'm', 'a', 'b'], validations: [rule('.form.z == "x"')] },
      ),
      { z: 'x' },
    );
    const shown = { visible: true, disabled: false, readOnly: false, failed: [] };
    expect(form.fields).toMatchObject([
      { ...shown, identifier: 'z' },
      { ...shown, identifier: 'm', readOnly: true, default: 'fixed' },
      { ...shown, identifier: 'a', disabled: true },
      { ...shown, identifier: 'b', visible: false },
    ]);
    expect(form.fields[0]).not.toHaveProperty('default');
    expect(form.fields[0]).not.toHaveProperty('filter');
    expect(form).toMatchObject({ refused: [], failure: null, expressions: 4 });
  });

  it.each<[string, Json, Json]>([
    ['hidden, and was sent', { ...TEXT, visible: false }, { a: 'x' }],
    ['hidden, and has a default', { ...TEXT, visible: query('false'), default: 'x' }, {}],
    [
      'hidden, and has a default that is worked out',
      { ...TEXT, visible: false, default: query('"x"') },
      {},
    ],
    ['disabled, and was sent', { ...TEXT, disabled: query('true') }, { a: 'x' }],
    ['disabled, and has a default', { ...TEXT, disabled: true, default: 'x' }, {}],
    ['empty', TEXT, {}],
  ])('the fields after one do not see it when it is %s', async (_what, a, given) => {
    const fields = await fieldsOf(read({ a, b: HAS_A }), given);
    expect(fields['b']).toMatchObject({ default: false, failed: [] });
  });

  it.each<[string, Json, unknown]>([
    ['a text for a number', NUMBER, { a: MARKER }],
    ['a wrong item of a list', TEXTS, { a: ['x', { y: MARKER }] }],
    ['a name that the form does not have', TEXT, { other: MARKER }],
    ['an unsafe name', TEXT, JSON.parse(`{ "__proto__": { "a": "${MARKER}" } }`)],
    ['an unsafe key', { type: 'object' }, { a: { constructor: MARKER } }],
  ])('%s counts as absent and never gets to jq', async (_what, a, given) => {
    const { calls, runner } = recorded();
    const form = await evaluate(read({ a, b: HAS_A }), given, { runner });
    expect(form.fields[1]).toMatchObject({ default: false });
    expect(form.failure).toBeNull();
    expect(calls).not.toHaveLength(0);
    expect(JSON.stringify([calls, form])).not.toContain(MARKER);
  });

  it.each([EMAIL, null])(
    'an expression sees the form and the email %s, and no more',
    async (email) => {
      const inputs = read({
        a: { ...TEXTS, default: query('[paths | join(".")] | sort') },
        b: { ...BOOLEAN, default: query(`.trigger.by.user.email == ${JSON.stringify(email)}`) },
      });
      const fields = await fieldsOf(inputs, {}, { email });
      expect(fields['a']?.default).toEqual([
        'form',
        'trigger',
        'trigger.by',
        'trigger.by.user',
        'trigger.by.user.email',
      ]);
      expect(fields['b']?.default).toBe(true);
    },
  );

  it.each<[string, UserInputs | undefined]>([
    ['with no inputs', undefined],
    [
      'where all is fixed',
      read({
        a: { ...TEXT, visible: false, default: 'x' },
        b: { ...ENTITY, disabled: false, readOnly: true, dataset: where('gold') },
      }),
    ],
  ])('a form %s never calls jq', async (_what, inputs) => {
    const { calls, runner } = recorded();
    const form = await evaluate(inputs, {}, { runner });
    expect(calls).toEqual([]);
    expect(form.fields).toHaveLength(inputs === undefined ? 0 : 2);
    expect(form).toMatchObject({ rules: [], refused: [], failure: null, expressions: 0 });
  });
});

describe('what may not be sent (010, 3.1)', () => {
  const OBJECT = { type: 'object', default: query('{ x: 1, y: [2] }'), readOnly: true };

  it.each<[string, Json, unknown, string]>([
    ['a hidden field', { ...TEXT, visible: false }, MARKER, 'hidden'],
    [
      'A field that does not apply: one that an expression hides',
      { ...TEXT, visible: query('.form.Z == "production"') },
      MARKER,
      'hidden',
    ],
    ['a disabled field', { ...TEXT, disabled: query('true') }, MARKER, 'hidden'],
    ['a hidden field, with its default', { ...TEXT, visible: false, default: 'x' }, 'x', 'hidden'],
    [
      'another value than its default',
      { ...TEXT, default: 'x', readOnly: true },
      MARKER,
      'read_only',
    ],
    [
      'another value than the one that was worked out',
      { ...TEXT, default: query('.trigger.by.user.email'), readOnly: query('true') },
      MARKER,
      'read_only',
    ],
    ['a value where there is no default', { ...TEXT, readOnly: true }, MARKER, 'read_only'],
    ['an object with another value', OBJECT, { x: 1, y: [3] }, 'read_only'],
  ])('refuses %s', async (_what, a, value, reason) => {
    const inputs = read({ Z: TEXT, a }, { order: ['Z', 'a'] });
    const { refused, failure } = await evaluate(inputs, { Z: 'staging', a: value });
    expect(refused).toEqual([{ path: '/inputs/a', message: expect.any(String) as string, reason }]);
    expect(JSON.stringify(refused)).not.toContain(MARKER);
    expect(failure).toBeNull();
  });

  it.each<[string, Json, Json]>([
    ['a hidden field that was not sent', { ...TEXT, visible: false, default: 'x' }, {}],
    ['a read-only field that was not sent', { ...TEXT, readOnly: true, default: 'x' }, {}],
    ['the default of a read-only field', { ...TEXT, readOnly: true, default: 'x' }, { a: 'x' }],
    ['the same object with its keys in another order', OBJECT, { a: { y: [2], x: 1 } }],
  ])('takes %s', async (_what, a, given) => {
    expect((await evaluate(read({ a }), given)).refused).toEqual([]);
  });
});

describe('what fails (010, 3.2)', () => {
  const FAILS = `error("${MARKER}")`;

  it.each<[string, Json, string]>([
    ['a switch that gives a text', { ...TEXT, visible: query(`"${MARKER}"`) }, 'visible'],
    ['a switch that gives null', { ...TEXT, visible: query('null') }, 'visible'],
    ['a switch that gives a number', { ...TEXT, disabled: query('1') }, 'disabled'],
    ['a switch that gives a list', { ...TEXT, readOnly: query('[true]') }, 'readOnly'],
    ['a switch with an error', { ...TEXT, visible: query(FAILS) }, 'visible'],
    ['a switch with two results', { ...TEXT, visible: query('false, false') }, 'visible'],
    ['a default with an error', { ...TEXT, default: query(FAILS) }, 'default'],
    ['a default with two results', { ...TEXT, default: query(`"${MARKER}", "x"`) }, 'default'],
    ['a default of another type', { ...NUMBER, default: query(`"${MARKER}"`) }, 'default'],
    ['a long default', { ...TEXT, maxLength: 3, default: query(`"${MARKER}"`) }, 'default'],
    ['not a choice', { ...TEXT, enum: ['x'], default: query(`"${MARKER}"`) }, 'default'],
    [
      'a default with an unsafe key',
      { type: 'object', default: query(`{ x: { constructor: "${MARKER}" } }`) },
      'default',
    ],
    [
      'a default with the key of the prototype',
      { type: 'object', default: query(`{ "__proto__": { x: "${MARKER}" } }`) },
      'default',
    ],
  ])('An expression that fails: %s', async (_what, a, option) => {
    const form = await evaluate(read({ a, b: HAS_A }, { validations: [rule('true')] }));
    expect(form.fields).toMatchObject([
      { identifier: 'a', visible: true, failed: [option] },
      { identifier: 'b', visible: true, default: false, failed: [] },
    ]);
    expect(form.fields[0]).not.toHaveProperty('default');
    expect(form.rules).toMatchObject([{ state: 'met' }]);
    expect(form.failure).toBe('error');
    expect(JSON.stringify(form)).not.toContain(MARKER);
  });

  it('a default that gives null is no default, and not a failure', async () => {
    const form = await evaluate(read({ a: { ...TEXT, default: query('null') } }));
    expect(form.fields[0]).toMatchObject({ failed: [] });
    expect(form.fields[0]).not.toHaveProperty('default');
    expect(form.failure).toBeNull();
  });
});

describe('the rules (010, 3.3)', () => {
  it.each<[string, string, string]>([
    ['true', '.form.min <= .form.max', 'met'],
    ['false', '.form.max <= .form.min', 'not_met'],
    ['null', '.form.none?', 'not_met'],
    ['a text', `"${MARKER}"`, 'failed'],
    ['a number', '1', 'failed'],
    ['an error', `error("${MARKER}")`, 'failed'],
    ['two results', 'true, true', 'failed'],
  ])('Two values that do not fit: a rule that gives %s', async (_what, constraint, state) => {
    // A save refuses a name that the form does not have, so that field is there and is empty.
    const properties = { min: NUMBER, max: NUMBER, none: TEXT };
    const validations = [rule(constraint, 'The first'), rule('true', 'The second')];
    const form = await evaluate(read(properties, { validations }), { min: 1, max: 3 });
    expect(form.rules).toEqual([
      { page: null, message: 'The first', state },
      { page: null, message: 'The second', state: 'met' },
    ]);
    expect(form.failure).toBe(state === 'failed' ? 'error' : null);
    expect(JSON.stringify(form)).not.toContain(MARKER);
  });

  it('those of a page see that page and the ones before, with their final values', async () => {
    const steps = [
      { title: 'One', order: ['c'], validations: [rule('.form == { c: "x" }', 'First')] },
      { title: 'Two', order: ['b'] },
      {
        title: 'Three',
        order: ['hidden', 'a'],
        validations: [
          rule('.form == { c: "x", b: "fixed", a: "x!" }', 'Third'),
          rule('.form.a == .form.b', 'Last'),
        ],
      },
    ];
    const properties = {
      a: { ...TEXT, default: query('.form.c + "!"') },
      b: { ...TEXT, default: 'fixed' },
      c: TEXT,
      hidden: { ...TEXT, visible: false, default: 'x' },
    };
    const form = await evaluate(read(properties, { steps }), { c: 'x' });
    expect(form.rules).toEqual([
      { page: 0, message: 'First', state: 'met' },
      { page: 2, message: 'Third', state: 'met' },
      { page: 2, message: 'Last', state: 'not_met' },
    ]);
  });
});

describe('the filter of a list (010, 3.4)', () => {
  const filtered = (dataset: Json) => read({ a: { type: 'object' }, b: { ...ENTITY, dataset } });

  it.each<[string, unknown]>([
    ['a text', 'gold'],
    ['a number', 0],
    ['a boolean', false],
    ['a list', ['gold', 'silver']],
  ])('has %s of an earlier field in its place', async (_what, value) => {
    const form = await evaluate(filtered(where(query('.form.a.value'))), { a: { value } });
    expect(form.fields[1]).toMatchObject({ failed: [] });
    expect(form.fields[1]?.filter).toEqual(where(value));
    expect(form.failure).toBeNull();
  });

  /** One value above, one at depth, and one that is fixed. */
  const deep = (first: unknown, second: unknown): Json => ({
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

  it('has each value in its place, at depth', async () => {
    const inputs = filtered(deep(query('.form.a.x'), query('.form.a.y')));
    const { fields } = await evaluate(inputs, { a: { x: 'one', y: 'two' } });
    expect(fields[1]?.filter).toEqual(deep('one', 'two'));
  });

  it.each<[string, Json]>([
    ['is missing', {}],
    ['is null', { value: null }],
    ['is an empty list', { value: [] }],
    ['is an object', { value: { x: 1 } }],
    ['looks like a contextual value', { value: { context: 'user', property: '$identifier' } }],
    ['is a list with an object', { value: ['gold', { context: 'user' }] }],
  ])('A filter with no value: nothing can be chosen when it %s', async (_what, a) => {
    const form = await evaluate(filtered(deep('gold', query('.form.a.value'))), { a });
    expect(form.fields[1]).toMatchObject({ filter: null, failed: [] });
    expect(form.failure).toBeNull();
  });

  it('A filter with no value: nothing can be chosen when it could not be worked out', async () => {
    const form = await evaluate(filtered(deep(query('"gold"'), query(`error("${MARKER}")`))));
    expect(form.fields[1]).toMatchObject({ visible: true, filter: null, failed: ['dataset'] });
    expect(form.failure).toBe('error');
    expect(JSON.stringify(form)).not.toContain(MARKER);
  });

  it('with no query comes as it is written', async () => {
    const { fields } = await evaluate(filtered(deep('gold', null)));
    expect(fields[1]).toMatchObject({ failed: [] });
    expect(fields[1]?.filter).toEqual(deep('gold', null));
  });
});

describe('the limits of the whole form (010, 3.2 and 3.5)', () => {
  /** `b` waits for `a`, and the rest for `b`. */
  const chain = (b: string) =>
    read(
      {
        a: { ...NUMBER, default: query('1') },
        b: { ...NUMBER, default: query(`.form.a | ${b}`) },
        c: { ...NUMBER, visible: query('.form.b != 1'), default: query('.form.b') },
        d: { ...ENTITY, dataset: where(query('.form.b')) },
      },
      { validations: [rule('.form.b == 1')] },
    );
  const NOT_EVALUATED = [
    { visible: true, failed: ['default'] },
    { visible: true, failed: expect.arrayContaining(['visible', 'default']) as string[] },
    { visible: true, filter: null, failed: ['dataset'] },
  ];

  it('An expression that fails: one that does not end takes the time of the form once', async () => {
    const runner = await ownRunner();
    const startedAt = performance.now();
    const form = await evaluate(chain(ENDLESS), {}, { runner, timeoutMs: 500 });

    expect(performance.now() - startedAt).toBeLessThan(1_500);
    expect(form.fields).toMatchObject([{ default: 1, failed: [] }, ...NOT_EVALUATED]);
    expect(form.rules).toMatchObject([{ state: 'failed' }]);
    expect(form.failure).toBe('timeout');
  });

  it('the wait for the runner is part of the time', async () => {
    const runner = await ownRunner();
    const before = runner
      .evaluate({
        program: ENDLESS,
        objects: [null],
        timeoutMs: 2_000,
        maxObjectBytes: 100,
        maxTotalBytes: 100,
      })
      .catch(() => undefined);
    const startedAt = performance.now();
    const form = await evaluate(chain('.'), {}, { runner, timeoutMs: 300 });

    expect(performance.now() - startedAt).toBeLessThan(1_300);
    expect(form.failure).toBe('busy');
    expect(form.fields[0]).toMatchObject({ visible: true, failed: ['default'] });
    await runner.close();
    await before;
  });

  it('has 2 seconds by default, and each call gets only what is left', async () => {
    const { calls, runner } = recorded(async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return jq.evaluate(input);
    });
    const inputs = chain('.');
    const form = await evaluateForm({ inputs, given: {}, email: null }, { jq: runner });

    expect(form.failure).toBeNull();
    const times = calls.map(({ timeoutMs }) => timeoutMs);
    expect(times.length).toBeGreaterThanOrEqual(3);
    expect(times[0]).toBeGreaterThan(1_500);
    for (const [index, ms] of times.entries()) {
      // A timer can be a little early.
      expect(ms).toBeLessThanOrEqual(2_000 - index * 195);
      expect(ms).toBeGreaterThan(0);
    }
  });

  it.each([
    ['busy', 'busy'],
    ['timeout', 'timeout'],
    ['failed', 'error'],
    ['out_of_memory', 'error'],
  ] as const)('a runner that fails with %s fails the form with %s', async (code, failure) => {
    const { runner } = recorded(() => Promise.reject(new ExpressionError(code)));
    const form = await evaluate(chain('.'), {}, { runner });
    expect(form.fields).toMatchObject([{ failed: ['default'] }, ...NOT_EVALUATED]);
    expect(form.rules).toMatchObject([{ state: 'failed' }]);
    expect(form.failure).toBe(failure);
  });

  it('the failure is the first one', async () => {
    const answers = vi
      .fn<JqRunner['evaluate']>()
      .mockImplementationOnce((input) => jq.evaluate(input))
      .mockRejectedValue(new ExpressionError('busy'));
    const inputs = read({
      a: { ...TEXT, default: query('error("x")') },
      b: { ...BOOLEAN, default: query('.form.a == null') },
    });
    const form = await evaluate(inputs, {}, { runner: recorded(answers).runner });
    expect(form.fields).toMatchObject([{ failed: ['default'] }, { failed: ['default'] }]);
    expect(form.failure).toBe('error');
  });

  it.each<[string, number, number]>([
    ['one result', 1, 300_000],
    // Each one fits in the 256 KiB, and both do not.
    ['two results together', 150_000, 150_000],
  ])('%s of more than 256 KiB is too large', async (_what, first, second) => {
    const inputs = read({
      a: { ...TEXT, default: query(`"x" * ${String(first)}`) },
      b: { ...TEXT, default: query(`.form.a[0:1] * ${String(second)}`) },
    });
    const form = await evaluate(inputs);
    expect(form.fields).toMatchObject([{ failed: [] }, { failed: ['default'] }]);
    expect(form.fields[1]).not.toHaveProperty('default');
    expect(form.failure).toBe('too_large');
  });
});

describe('what the launch checks (010, 3.1)', () => {
  async function launch(inputs: UserInputs, given: Json) {
    const form = await evaluate(inputs, given);
    return readLaunchInputs(effectiveInputs(inputs, form), given).values;
  }

  it('does not ask for a required field that is hidden or disabled, nor uses its default', async () => {
    const inputs = read(
      {
        env: TEXT,
        reason: { ...TEXT, visible: query('.form.env == "production"') },
        size: { ...NUMBER, disabled: true, default: 3 },
      },
      { required: ['env', 'reason', 'size'] },
    );
    expect(await launch(inputs, { env: 'staging' })).toEqual({ env: 'staging' });
    await expect(launch(inputs, { env: 'production' })).rejects.toMatchObject({
      code: 'WORKFLOW_INPUT_INVALID',
      issues: [{ path: '/inputs/reason' }],
    });
  });

  it('uses a default that was worked out, and what was sent over it', async () => {
    const inputs = read(
      { a: TEXT, b: { ...TEXT, default: query('.form.a + "!"') } },
      { required: ['b'] },
    );
    expect(await launch(inputs, { a: 'x' })).toEqual({ a: 'x', b: 'x!' });
    expect(await launch(inputs, { a: 'x', b: 'y' })).toEqual({ a: 'x', b: 'y' });
  });

  it('gives the same inputs for a form that has nothing of this', async () => {
    const inputs = read(
      { a: { ...TEXT, default: 'x' }, b: ENTITY, c: NUMBER },
      { required: ['b'], order: ['c'] },
    );
    expect(effectiveInputs(inputs, await evaluate(inputs))).toEqual(inputs);
    expect(effectiveInputs(undefined, await evaluate(undefined))).toBeUndefined();
  });
});

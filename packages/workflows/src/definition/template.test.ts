/**
 * Unit tests for task 3.3 of openspec/changes/archive/2026-12-26-006-workflow-engine-core (design D8, D11 and the
 * requirement "Expressions of a workflow are contained"), with the real jq of `@tayzu/expressions`.
 */
import { ExpressionError, createJqRunner, type JqRunner } from '@tayzu/expressions';
import { afterAll, describe, expect, it, vi } from 'vitest';

import {
  OutputTooLargeError,
  compileExpressions,
  evaluateExpressions,
  parseTemplate,
  renderTemplate,
} from './template.js';

const PATH = '/nodes/1/config/body/text';
const LIMITS = { timeoutMs: 30_000, maxBytes: 256 * 1024 };

/** It is in every input that is refused, and never in an error. */
const MARKER = 'marker_7f3a';

const CONTEXT = {
  outputs: {
    trigger: {
      replicas: 3,
      name: 'api "v2"',
      on: false,
      none: null,
      tags: ['a', 1],
      size: { cpu: 2 },
      template: '{{ .workflow.identifier }}',
    },
  },
  workflow: { identifier: 'deploy' },
};

const jq = createJqRunner();
afterAll(() => jq.close());

/** The parts, with no space around the code: how much of it is kept is not decided. */
function partsOf(text: string) {
  return parseTemplate(text, PATH).parts.map((part) =>
    part.type === 'expression' ? { ...part, code: part.code.trim() } : part,
  );
}

function expectRefusal(error: unknown, path: string): void {
  expect(error).toMatchObject({ code: 'CATALOG_VALIDATION_FAILED', issues: [{ path }] });
  const { message, issues } = error as Error & { issues: unknown[] };
  expect(issues).toHaveLength(1);
  expect(JSON.stringify([message, issues])).not.toContain(MARKER);
}

function parseError(text: string): unknown {
  try {
    parseTemplate(text, PATH);
  } catch (error: unknown) {
    return error;
  }
  throw new Error('the template was accepted');
}

/** Parses, evaluates and renders, as a node does. */
async function render(text: string, secrets?: ReadonlyMap<string, string>): Promise<unknown> {
  const template = parseTemplate(text, PATH);
  const codes = template.parts.flatMap((part) => (part.type === 'expression' ? [part.code] : []));
  const values = new Map<string, unknown>();
  for (const [code, result] of await evaluateExpressions(codes, CONTEXT, jq, LIMITS)) {
    if (!result.ok) throw new Error('an expression failed');
    values.set(code, result.value);
  }
  return renderTemplate(template, values, secrets);
}

describe('parseTemplate', () => {
  it('keeps its path', () => {
    expect(parseTemplate('text', PATH).path).toBe(PATH);
  });

  it.each(['plain', 'a }} b', '{ { .a } }', ' '])('reads %j as one text', (text) => {
    expect(partsOf(text)).toEqual([{ type: 'text', text }]);
  });

  it('gives no parts for an empty text', () => {
    expect(partsOf('')).toEqual([]);
  });

  it('reads the text around the expressions', () => {
    expect(partsOf('a {{ .b }} c {{.d}}')).toEqual([
      { type: 'text', text: 'a ' },
      { type: 'expression', code: '.b' },
      { type: 'text', text: ' c ' },
      { type: 'expression', code: '.d' },
    ]);
  });

  it.each([
    '{a: {b: 1}}',
    '{a: {b: {c: 1}}}',
    '"}}"',
    String.raw`"\({a: {b: "}}"}})"`,
    '.a | {b: "{{"}',
  ])('ends an expression where it is complete: %s', (code) => {
    expect(partsOf(`{{${code}}} end`)).toEqual([
      { type: 'expression', code },
      { type: 'text', text: ' end' },
    ]);
  });

  it.each([
    ['.secrets.TOKEN', 'TOKEN'],
    ['.secrets["my-name"]', 'my-name'],
  ])('reads %s as a secret, also with text around', (code, name) => {
    expect(partsOf(`{{ ${code} }}`)).toEqual([{ type: 'secret', name }]);
    expect(partsOf(`Bearer {{${code}}}`)).toEqual([
      { type: 'text', text: 'Bearer ' },
      { type: 'secret', name },
    ]);
  });

  it.each([
    ['with no end', `{{ .${MARKER}`],
    ['with an open text', `{{ "${MARKER} }}`],
    ['with an open part', `{{ {a: .${MARKER} }}`],
    ['that closes what it did not open', `{{ .${MARKER}) | (1 }}`],
    ['with no end after another', `{{ .a }} {{ .${MARKER}`],
    ['with the environment', `{{ env.${MARKER} }}`],
    ['with $ENV', `{{ $ENV.${MARKER} }}`],
    ['that reads another input', `{{ .${MARKER} + input }}`],
    ['with a module', `{{ import "${MARKER}" as m; 1 }}`],
    ['with a secret and an operation', `{{ .secrets.${MARKER} + "x" }}`],
    ['with a secret and a function', `{{ .secrets.${MARKER} | length }}`],
    ['with a secret inside another value', `{{ {a: .secrets.${MARKER}} }}`],
    ['with a secret in a text', `{{ "\\(.secrets.${MARKER})" }}`],
    ['with every secret', `${MARKER} {{ .secrets }}`],
    ['with a calculated secret', `{{ .secrets[.${MARKER}] }}`],
  ])('refuses an expression %s', (_name, text) => {
    expectRefusal(parseError(text), PATH);
  });

  it('accepts an expression of 4,096 characters and refuses a longer one', () => {
    const code = `"${'a'.repeat(4_094)}"`;
    expect(partsOf(`{{${code}}}`)).toEqual([{ type: 'expression', code }]);
    expectRefusal(parseError(`{{"a${code.slice(1)}}}`), PATH);
  });

  it('stops at the limit when no end is the right one', () => {
    // Without the limit, it reads the text again for each `}}`: that is longer than the test has.
    expectRefusal(parseError(`{{ [${'}'.repeat(40_000)}`), PATH);
  });
});

describe('the edges of a template', () => {
  it('refuses an empty expression', () => {
    expectRefusal(parseError('a {{ }}'), PATH);
  });

  it('takes a field of an output with the name of the secrets', () => {
    expect(partsOf('{{ .outputs.trigger.secrets }}')).toEqual([
      { type: 'expression', code: '.outputs.trigger.secrets' },
    ]);
  });

  it('ends before the braces that a comment has', () => {
    expect(partsOf('{{ .a # note }} b')).toEqual([
      { type: 'expression', code: '.a' },
      { type: 'text', text: ' b' },
    ]);
  });

  it('does not render without the value of a secret', () => {
    expect(() => renderTemplate(parseTemplate('{{ .secrets.KEY }}', PATH), new Map())).toThrow();
  });
});

describe('compileExpressions', () => {
  it('accepts what compiles, and does not run it', async () => {
    const codes = ['.a', 'def f: 1; f', '{a: .b}', 'last(repeat(1))', 'error("x")'];
    await expect(
      compileExpressions(
        codes.map((code, index) => ({ path: `/${String(index)}`, code })),
        jq,
      ),
    ).resolves.toBeUndefined();
  });

  it.each([`${MARKER}(1)`, `$${MARKER}`, `def f: ${MARKER}; f`, `.${MARKER} +`])(
    'refuses %s at the path of the first that is wrong',
    async (code) => {
      const error: unknown = await compileExpressions(
        [
          { path: '/a', code: '.a' },
          { path: '/b', code },
          { path: '/c', code: `${MARKER}(2)` },
        ],
        jq,
      ).catch((reason: unknown) => reason);
      expectRefusal(error, '/b');
    },
  );

  it('lets an error of the runner pass', async () => {
    const busy = new ExpressionError('busy');
    const runner: JqRunner = { ...jq, compile: () => Promise.reject(busy) };
    await expect(compileExpressions([{ path: '/a', code: '.a' }], runner)).rejects.toBe(busy);
  });
});

describe('evaluateExpressions', () => {
  it('gives the result of each with one request, and one that fails changes no other', async () => {
    const evaluate = vi.fn<JqRunner['evaluate']>((input) => jq.evaluate(input));
    const expected = {
      '.outputs.trigger.replicas': { ok: true, value: 3 },
      'error("x")': { ok: false },
      'error(null)': { ok: false },
      '.workflow.identifier.x': { ok: false },
      '1, 2': { ok: false },
      'null, null': { ok: false },
      empty: { ok: true, value: null },
      null: { ok: true, value: null },
      false: { ok: true, value: false },
      'def f: 1; f': { ok: true, value: 1 },
      '1 as $x | [$x]': { ok: true, value: [1] },
      '.workflow | .identifier': { ok: true, value: 'deploy' },
    };
    const results = await evaluateExpressions(
      Object.keys(expected),
      CONTEXT,
      { ...jq, evaluate },
      LIMITS,
    );
    expect(Object.fromEntries(results)).toEqual(expected);
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  it('gives nothing for no expressions', async () => {
    expect((await evaluateExpressions([], CONTEXT, jq, LIMITS)).size).toBe(0);
  });

  it('One that never ends', async () => {
    await expect(
      evaluateExpressions(['1', 'last(repeat(1))'], CONTEXT, jq, { ...LIMITS, timeoutMs: 200 }),
    ).rejects.toMatchObject({ name: 'ExpressionError', code: 'timeout' });
  });

  it('An output that is too large, of all the expressions together', async () => {
    const limits = { ...LIMITS, maxBytes: 1_000 };
    const [first, second] = ['"a" * 700', '"b" * 700'] as const;
    const alone = await evaluateExpressions([first], CONTEXT, jq, limits);
    expect(alone.get(first)).toEqual({ ok: true, value: 'a'.repeat(700) });
    await expect(evaluateExpressions([first, second], CONTEXT, jq, limits)).rejects.toBeInstanceOf(
      OutputTooLargeError,
    );
  });
});

describe('renderTemplate', () => {
  it.each<[text: string, expected: unknown]>([
    ['{{ .outputs.trigger.replicas }}', 3],
    ['{{ .outputs.trigger.name }}', 'api "v2"'],
    ['{{ .outputs.trigger.on }}', false],
    ['{{ .outputs.trigger.none }}', null],
    ['{{ .outputs.trigger.missing }}', null],
    ['{{ .outputs.trigger.tags }}', ['a', 1]],
    ['{{ .outputs.trigger.size }}', { cpu: 2 }],
  ])('The type of a value: %s', async (text, expected) => {
    expect(await render(text)).toEqual(expected);
  });

  it.each([
    ['', ''],
    ['plain', 'plain'],
    ['n={{ .outputs.trigger.replicas }}', 'n=3'],
    ['{{ .outputs.trigger.replicas }} ', '3 '],
    ['{{ .outputs.trigger.replicas }}{{ .outputs.trigger.replicas }}', '33'],
    ['<{{ .outputs.trigger.name }}>', '<api "v2">'],
    ['<{{ .outputs.trigger.on }}>', '<false>'],
    ['<{{ .outputs.trigger.none }}>', '<>'],
    ['<{{ .outputs.trigger.tags }}>', '<["a",1]>'],
    ['<{{ .outputs.trigger.size }}>', '<{"cpu":2}>'],
    // A value of the data is not a template.
    ['<{{ .outputs.trigger.template }}>', '<{{ .workflow.identifier }}>'],
  ])('makes a text of %j', async (text, expected) => {
    expect(await render(text)).toBe(expected);
  });

  it('puts a secret in its place, as it is', async () => {
    const secrets = new Map([['TOKEN', '{{ .workflow.identifier }} $& "x"']]);
    expect(await render('{{ .secrets.TOKEN }}', secrets)).toBe(secrets.get('TOKEN'));
    expect(await render('{{ .workflow.identifier }}:{{ .secrets.TOKEN }}', secrets)).toBe(
      `deploy:${secrets.get('TOKEN') ?? ''}`,
    );
  });
});

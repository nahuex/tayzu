/**
 * Unit tests for task 4.4 of 006-workflow-engine-core (design D5, "Manual"): the inputs of a launch
 * against those of the trigger. They cover "An input that is wrong" of `specs/workflows/spec.md`,
 * except for the names that the database checks, which are in `launch.int.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import { MARKER, type Json } from '../definition/__fixtures__/definition.js';
import { readUserInputs } from '../definition/inputs.js';
import { WORKFLOW_LIMITS } from '../definition/limits.js';
import { readLaunchInputs } from './launch-inputs.js';

function read(properties: Json, values: unknown, required: readonly string[] = []) {
  return readLaunchInputs(readUserInputs({ properties, required }, ''), values);
}

/** The error, which never repeats a value. */
function refusal(run: () => unknown): { code: unknown; details: unknown; paths: string[] } {
  try {
    run();
  } catch (error: unknown) {
    const {
      code,
      message,
      details,
      issues = [],
    } = error as {
      code?: unknown;
      message?: unknown;
      details?: unknown;
      issues?: { path: string; message: string }[];
    };
    expect(JSON.stringify([message, details, issues])).not.toContain(MARKER);
    return { code, details, paths: issues.map(({ path }) => path).toSorted() };
  }
  throw new Error('It was accepted');
}

const TEXT = { type: 'string' };
const ENTITY = { type: 'string', format: 'entity', blueprint: 'service' };
const USER = { type: 'string', format: 'user' };
const TEAM = { type: 'string', format: 'team' };

describe('the inputs of a launch', () => {
  it.each<[string, Json, unknown]>([
    ['a text', { ...TEXT, minLength: 1, pattern: '^a' }, 'abc'],
    ['a choice', { ...TEXT, enum: ['test', 'production'] }, 'test'],
    ['a date', { ...TEXT, format: 'date-time' }, '2030-01-01T00:00:00Z'],
    ['a number', { type: 'number', minimum: 1 }, 1.5],
    ['an integer', { type: 'integer', maximum: 3 }, 3],
    ['a boolean', { type: 'boolean' }, false],
    ['a list', { type: 'array', items: TEXT, uniqueItems: true }, ['a', 'b']],
    ['an object', { type: 'object' }, { a: { b: [1, null] } }],
  ])('accepts %s as it is', (_type, definition, value) => {
    expect(read({ one: definition }, { one: value }).values).toEqual({ one: value });
  });

  it.each<[string, Json, unknown, string]>([
    ['a number for a text', TEXT, 7, '/inputs/one'],
    ['null, which is not a missing one', TEXT, null, '/inputs/one'],
    ['a text that is too long', { ...TEXT, maxLength: 3 }, MARKER, '/inputs/one'],
    ['a text without its pattern', { ...TEXT, pattern: '^a' }, MARKER, '/inputs/one'],
    ['not a choice', { ...TEXT, enum: ['test'] }, MARKER, '/inputs/one'],
    ['not a date', { ...TEXT, format: 'date-time' }, MARKER, '/inputs/one'],
    ['a text for an integer', { type: 'integer' }, '3', '/inputs/one'],
    ['a decimal for an integer', { type: 'integer' }, 1.5, '/inputs/one'],
    ['a number that is too small', { type: 'number', minimum: 1 }, 0, '/inputs/one'],
    ['a text for a boolean', { type: 'boolean' }, 'true', '/inputs/one'],
    ['a text for a list', { type: 'array', items: TEXT }, MARKER, '/inputs/one'],
    ['a wrong item', { type: 'array', items: TEXT }, ['a', 7], '/inputs/one/1'],
    ['a list for an object', { type: 'object' }, [], '/inputs/one'],
    ['a number for an entity', ENTITY, 7, '/inputs/one'],
  ])('An input that is wrong: %s', (_what, definition, value, path) => {
    expect(refusal(() => read({ one: definition }, { one: value }))).toMatchObject({
      code: 'WORKFLOW_INPUT_INVALID',
      paths: [path],
    });
  });

  it('An input that is wrong: every one that is missing, unknown or of another type', () => {
    const values = { count: 'x', 'other/one': MARKER };
    const run = () => read({ name: TEXT, count: { type: 'integer' } }, values, ['name']);
    expect(refusal(run)).toMatchObject({
      code: 'WORKFLOW_INPUT_INVALID',
      paths: ['/inputs/count', '/inputs/name', '/inputs/other~1one'],
    });
  });

  it.each([null, [], 'text', 3])('refuses %j in place of the inputs', (values) => {
    expect(refusal(() => read({ one: TEXT }, values))).toMatchObject({
      code: 'WORKFLOW_INPUT_INVALID',
      paths: ['/inputs'],
    });
  });

  it('takes the default of one that is missing, also when it is required', () => {
    const properties = {
      replicas: { type: 'integer', default: 2 },
      ready: { type: 'boolean', default: false },
      note: TEXT,
    };
    const missing = { replicas: 2, ready: false };
    expect(read(properties, undefined, ['replicas']).values).toEqual(missing);
    expect(Object.keys(read(properties, {}).values)).not.toContain('note');
    expect(read(properties, { replicas: 5, ready: true }).values).toEqual({
      replicas: 5,
      ready: true,
    });
  });

  it('of a trigger that has none are none', () => {
    expect(readLaunchInputs(undefined, undefined)).toEqual({ values: {}, references: [] });
    expect(refusal(() => readLaunchInputs(undefined, { one: 1 }))).toMatchObject({
      code: 'WORKFLOW_INPUT_INVALID',
      paths: ['/inputs/one'],
    });
  });

  it('says what must exist and where, with the defaults and each item of a list', () => {
    const properties = {
      service: ENTITY,
      others: { type: 'array', items: ENTITY },
      owner: { ...TEAM, default: 'platform' },
      reviewer: USER,
      unused: USER,
      note: TEXT,
    };
    const values = { service: 'api', others: ['web', 'db'], reviewer: 'ana', note: 'text' };
    const { references } = read(properties, values);

    const reference = { type: 'entity', blueprint: 'service' };
    const expected = [
      { path: '/inputs/service', reference, identifier: 'api' },
      { path: '/inputs/others/0', reference, identifier: 'web' },
      { path: '/inputs/others/1', reference, identifier: 'db' },
      { path: '/inputs/owner', reference: { type: 'team' }, identifier: 'platform' },
      { path: '/inputs/reviewer', reference: { type: 'user' }, identifier: 'ana' },
    ];
    expect(references).toHaveLength(expected.length);
    expect(references).toEqual(expect.arrayContaining(expected));
  });

  it('may have 256 KiB, and with one more byte it is refused before it is validated', () => {
    // In bytes: each letter here has two.
    const room = WORKFLOW_LIMITS.bytes - JSON.stringify({ one: '' }).length;
    const one = 'é'.repeat(room / 2 - 1) + 'a'.repeat(2 + (room % 2));
    expect(Buffer.byteLength(JSON.stringify({ one }))).toBe(WORKFLOW_LIMITS.bytes);

    expect(read({ one: TEXT }, { one }).values).toEqual({ one });
    expect(refusal(() => read({ one: { type: 'integer' } }, { one: `${one}a` }))).toMatchObject({
      code: 'CATALOG_LIMIT_EXCEEDED',
      details: { limit: 'workflow.maxInputBytes' },
    });
  });

  it.each([
    '{"__proto__": {"one": 1}}',
    '{"constructor": 1}',
    '{"one": {"a": [{"__proto__": {"b": 1}}]}}',
    '{"one": {"prototype": 1}}',
  ])('refuses the names of a prototype: %s', (text) => {
    const { code } = refusal(() => read({ one: { type: 'object' } }, JSON.parse(text)));
    expect(['WORKFLOW_INPUT_INVALID', 'CATALOG_VALIDATION_FAILED']).toContain(code);
  });
});

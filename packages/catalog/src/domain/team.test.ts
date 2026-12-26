/**
 * Unit tests for task 4.1 of openspec/changes/archive/2026-12-23-053-teams-and-membership (design D2, D3, D6).
 *
 * Assumed API of `./team.js`, each `(input: unknown, limits: CatalogLimits)`:
 * - `parseCreateTeamInput`: `{ identifier, title, description? }`
 * - `parseUpdateTeamInput`: `{ team, title, description?, expectedVersion }`
 * - `parseDeleteTeamInput`: `{ team }`
 * - `parseTeamMemberInput`: `{ team, user }`, to add and to remove
 *
 * An unknown key is reported at the object that holds it, because its name is the caller's text
 * (`parseObject` of `./customization-document.js`).
 */
import { describe, expect, it } from 'vitest';

import { isCatalogError } from './errors.js';
import { defaultCatalogLimits, type CatalogLimits } from './limits.js';
import {
  parseCreateTeamInput,
  parseDeleteTeamInput,
  parseTeamMemberInput,
  parseUpdateTeamInput,
} from './team.js';

type Input = Record<string, unknown>;
type Parse = (input: unknown, limits: CatalogLimits) => unknown;

/** Tenant text that no error may repeat. */
const MARKER = 'tenant-marker-7f3a';

const CREATE: Input = { identifier: 'payments', title: 'Payments', description: 'Moves money' };
const UPDATE: Input = {
  team: 'payments',
  title: 'Payments',
  description: 'Moves money',
  expectedVersion: 3,
};
const DELETE: Input = { team: 'payments' };
const MEMBER: Input = { team: 'payments', user: 'person@example.test' };

const PARSERS: readonly (readonly [string, Parse, Input])[] = [
  ['create', parseCreateTeamInput, CREATE],
  ['update', parseUpdateTeamInput, UPDATE],
  ['delete', parseDeleteTeamInput, DELETE],
  ['add or remove a member', parseTeamMemberInput, MEMBER],
];

function expectInvalid(parse: Parse, input: unknown, path: string): void {
  let thrown: unknown;
  try {
    parse(input, defaultCatalogLimits);
  } catch (error: unknown) {
    thrown = error;
  }
  if (!isCatalogError(thrown)) throw new Error(`expected a CatalogError, got ${String(thrown)}`);
  expect(thrown.code).toBe('CATALOG_VALIDATION_FAILED');
  expect(thrown.issues?.map((issue) => issue.path)).toEqual([path]);
  expect(JSON.stringify([thrown.message, thrown.issues, thrown.details])).not.toContain(MARKER);
}

describe.each(PARSERS)('the input to %s (4.1)', (_name, parse, valid) => {
  it('is returned when it is valid', () => {
    expect(parse(valid, defaultCatalogLimits)).toEqual(valid);
  });

  it('has no unknown key', () => {
    expectInvalid(parse, { ...valid, [MARKER]: 1 }, '');
  });

  it.each(['__proto__', 'constructor', 'prototype'])('has no unsafe key %s', (key) => {
    const input: unknown = JSON.parse(`{"${key}":{},${JSON.stringify(valid).slice(1)}`);

    expectInvalid(parse, input, `/${key}`);
  });

  it.each([[null], [undefined], [MARKER], [[MARKER]]])('is an object, not %j', (input) => {
    expectInvalid(parse, input, '');
  });
});

describe.each<[string, Parse, Input, string]>([
  ['create', parseCreateTeamInput, CREATE, 'identifier'],
  ['update', parseUpdateTeamInput, UPDATE, 'team'],
  ['delete', parseDeleteTeamInput, DELETE, 'team'],
  ['member', parseTeamMemberInput, MEMBER, 'team'],
  ['member', parseTeamMemberInput, MEMBER, 'user'],
])('%s: an identifier (4.1)', (_name, parse, valid, field) => {
  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['a number', 7],
    ['an empty text', ''],
    ['a text with a space', `${MARKER} x`],
    ['257 characters', 'a'.repeat(257)],
    ['a path with ..', `${MARKER}/../x`],
    ['an unsafe key', 'constructor'],
  ])(`${field} is not %s`, (_case, value) => {
    expectInvalid(parse, { ...valid, [field]: value }, `/${field}`);
  });
});

it('a new team is not named `_`, the fixed owner that nobody belongs to (D6)', () => {
  expectInvalid(parseCreateTeamInput, { ...CREATE, identifier: '_' }, '/identifier');
});

it.each(['a/b', '.', '..', '...'])(
  'a new team is not named %j, which no address could name (D2)',
  (identifier) => {
    expectInvalid(parseCreateTeamInput, { ...CREATE, identifier }, '/identifier');
  },
);

it.each(['a.b', '.a', 'a..'])('a new team can be named %j (D2)', (identifier) => {
  const input = { ...CREATE, identifier };

  expect(parseCreateTeamInput(input, defaultCatalogLimits)).toEqual(input);
});

describe.each<[string, Parse, Input]>([
  ['create', parseCreateTeamInput, CREATE],
  ['update', parseUpdateTeamInput, UPDATE],
])('%s: the title and the description (4.1)', (_name, parse, valid) => {
  it('take 256 and 500 characters', () => {
    const input = { ...valid, title: 't'.repeat(256), description: 'd'.repeat(500) };

    expect(parse(input, defaultCatalogLimits)).toEqual(input);
  });

  it('need no description', () => {
    const input = { ...valid };
    delete input['description'];

    expect(parse(input, defaultCatalogLimits)).toEqual(input);
  });

  it.each<[string, unknown]>([
    ['title', undefined],
    ['title', ''],
    ['title', 7],
    ['title', MARKER.repeat(20)],
    ['description', 7],
    ['description', null],
    ['description', MARKER.repeat(30)],
  ])('%s is not %j', (field, value) => {
    expectInvalid(parse, { ...valid, [field]: value }, `/${field}`);
  });
});

it.each([[undefined], [null], ['3'], [1.5]])('the expected version is not %j (4.1)', (value) => {
  expectInvalid(parseUpdateTeamInput, { ...UPDATE, expectedVersion: value }, '/expectedVersion');
});

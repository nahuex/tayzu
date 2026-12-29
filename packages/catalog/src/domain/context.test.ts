/**
 * Assumed API of `./context.js` (task 2.2):
 *
 * ```ts
 * type ActorType = 'user' | 'agent' | 'integration' | 'system';
 * interface Principal { type: ActorType; id: string }
 * interface CatalogContext { tenantId: string; actor: Principal & { onBehalfOf?: Principal } }
 *
 * function parseCatalogContext(input: unknown): CatalogContext;
 * ```
 *
 * `parseCatalogContext` fails closed: any deviation from the spec Conventions
 * rules throws `CatalogError('CATALOG_CONTEXT_REQUIRED', ..., { details: {
 * reason: 'missing_tenant' | 'invalid_actor' } })`. `reason` is
 * `'missing_tenant'` whenever `tenantId` is absent or does not match
 * `^[A-Za-z0-9_-]{1,64}$`, and `'invalid_actor'` whenever `actor` (or a given
 * `actor.onBehalfOf`) is absent, has an unknown `type`, or has an `id` that
 * does not match `^[A-Za-z0-9_.:-]{1,128}$`. This mirrors the
 * `tayzu.catalog.context.reason` metric attribute in design D3 / the
 * Observability contract.
 *
 * On success the function returns the parsed `CatalogContext`, unchanged in
 * shape (no defaulting, no extra fields invented).
 */
import { describe, expect, it } from 'vitest';
import { parseCatalogContext } from './context.js';
import { isCatalogError } from './errors.js';

function expectContextRejected(input: unknown, reason: 'missing_tenant' | 'invalid_actor'): void {
  try {
    parseCatalogContext(input);
    expect.unreachable('parseCatalogContext should have thrown');
  } catch (error) {
    expect(isCatalogError(error)).toBe(true);
    if (!isCatalogError(error)) throw error;
    expect(error.code).toBe('CATALOG_CONTEXT_REQUIRED');
    expect(error.details).toMatchObject({ reason });
  }
}

const VALID_TENANT_ID = 't1';
const VALID_ACTOR = { type: 'user', id: 'alice' };

describe('parseCatalogContext', () => {
  it('accepts a well-formed context unchanged', () => {
    const input = { tenantId: VALID_TENANT_ID, actor: VALID_ACTOR };

    const context = parseCatalogContext(input);

    expect(context).toEqual({ tenantId: VALID_TENANT_ID, actor: VALID_ACTOR });
  });

  it('accepts a well-formed onBehalfOf principal', () => {
    const input = {
      tenantId: VALID_TENANT_ID,
      actor: { type: 'agent', id: 'agent-1', onBehalfOf: { type: 'user', id: 'alice' } },
    };

    const context = parseCatalogContext(input);

    expect(context.actor.onBehalfOf).toEqual({ type: 'user', id: 'alice' });
  });

  it('"Operation without tenant context is rejected": fails with CATALOG_CONTEXT_REQUIRED, reason missing_tenant', () => {
    expectContextRejected({ actor: VALID_ACTOR }, 'missing_tenant');
  });

  it('"Unknown actor type is rejected": fails with CATALOG_CONTEXT_REQUIRED, reason invalid_actor', () => {
    expectContextRejected(
      { tenantId: VALID_TENANT_ID, actor: { type: 'robot', id: 'x' } },
      'invalid_actor',
    );
  });

  it('"Malformed tenant or actor ID is rejected": a malformed tenantId is missing_tenant', () => {
    expectContextRejected({ tenantId: "x'; --", actor: VALID_ACTOR }, 'missing_tenant');
  });

  it('"Malformed tenant or actor ID is rejected": a malformed actor id is invalid_actor', () => {
    expectContextRejected(
      { tenantId: VALID_TENANT_ID, actor: { type: 'user', id: 'alice@example.com' } },
      'invalid_actor',
    );
  });

  it('rejects an empty actor id', () => {
    expectContextRejected(
      { tenantId: VALID_TENANT_ID, actor: { type: 'user', id: '' } },
      'invalid_actor',
    );
  });

  it('rejects a 65-character tenantId', () => {
    const tenantId = 'a'.repeat(65);

    expectContextRejected({ tenantId, actor: VALID_ACTOR }, 'missing_tenant');
  });

  it('accepts a 64-character tenantId', () => {
    const tenantId = 'a'.repeat(64);

    const context = parseCatalogContext({ tenantId, actor: VALID_ACTOR });

    expect(context.tenantId).toBe(tenantId);
  });

  it('rejects an invalid onBehalfOf principal', () => {
    expectContextRejected(
      {
        tenantId: VALID_TENANT_ID,
        actor: { type: 'agent', id: 'agent-1', onBehalfOf: { type: 'robot', id: 'x' } },
      },
      'invalid_actor',
    );
  });

  it('rejects a missing actor entirely', () => {
    expectContextRejected({ tenantId: VALID_TENANT_ID }, 'invalid_actor');
  });

  it('rejects a null or undefined context with CATALOG_CONTEXT_REQUIRED', () => {
    for (const input of [null, undefined]) {
      try {
        parseCatalogContext(input);
        expect.unreachable('parseCatalogContext should have thrown');
      } catch (error) {
        expect(isCatalogError(error)).toBe(true);
        if (!isCatalogError(error)) throw error;
        expect(error.code).toBe('CATALOG_CONTEXT_REQUIRED');
      }
    }
  });
});

/**
 * 005 task 5.1 (design D4; spec auth-and-rbac, "The context names the caller's user
 * entity"): `principal.userIdentifier?: string` names the caller's `_user` entity. It is
 * kept when it matches `ENTITY_IDENTIFIER_PATTERN`; a malformed one drops only itself.
 */
describe('parseCatalogContext: principal.userIdentifier (005 task 5.1)', () => {
  const GRANTS = {
    roles: ['member'],
    teams: ['team-a'],
    moderatedBlueprints: ['service'],
  };

  function parsePrincipal(principal: unknown): unknown {
    return parseCatalogContext({ tenantId: VALID_TENANT_ID, actor: VALID_ACTOR, principal })
      .principal;
  }

  it.each([
    ['an email', 'alice@example.com'],
    ['one character', 'a'],
    ['256 characters', 'a'.repeat(256)],
  ])('keeps a well-formed userIdentifier: %s', (_label, userIdentifier) => {
    expect(parsePrincipal({ ...GRANTS, userIdentifier })).toEqual({ ...GRANTS, userIdentifier });
  });

  it('keeps a userIdentifier next to roles alone', () => {
    const principal = { roles: ['member'], userIdentifier: 'alice@example.com' };

    expect(parsePrincipal(principal)).toEqual(principal);
  });

  it.each([
    ['a number', 42],
    ['null', null],
    ['a list', ['alice@example.com']],
    ['an object', { identifier: 'alice@example.com' }],
    ['an empty string', ''],
    ['257 characters', 'a'.repeat(257)],
    ['a space', 'alice smith@example.com'],
    ['a quote', "alice'@example.com"],
    ['a line break', 'alice@example.com\n'],
  ])('drops only a malformed userIdentifier: %s', (_label, userIdentifier) => {
    const context = parseCatalogContext({
      tenantId: VALID_TENANT_ID,
      actor: VALID_ACTOR,
      principal: { ...GRANTS, userIdentifier },
    });

    expect(context).toEqual({
      tenantId: VALID_TENANT_ID,
      actor: VALID_ACTOR,
      principal: GRANTS,
    });
  });

  it('invents no userIdentifier when none is given', () => {
    expect(parsePrincipal(GRANTS)).toEqual(GRANTS);
  });

  it('a valid userIdentifier does not save a principal without roles', () => {
    expect(parsePrincipal({ userIdentifier: 'alice@example.com' })).toBeUndefined();
  });

  it('still drops an unknown key and keeps the rest', () => {
    expect(
      parsePrincipal({
        ...GRANTS,
        userIdentifier: 'alice@example.com',
        userEmail: 'x@example.com',
      }),
    ).toEqual({ ...GRANTS, userIdentifier: 'alice@example.com' });
  });
});

/** 006 task 2.5 (design D7; spec catalog-core, "A workflow is a type of actor"). */
describe('parseCatalogContext: the actor `workflow` (006 task 2.5)', () => {
  const RUN_ID = '3f2b8c1e-5d47-4a9b-8e60-1c2d3e4f5a6b';
  const WORKFLOW = { type: 'workflow', id: `deploy-service:${RUN_ID}` };

  it.each([
    { name: 'launched by nobody', actor: WORKFLOW },
    {
      name: 'with the longest identifier',
      actor: { ...WORKFLOW, id: `${'a'.repeat(64)}:${RUN_ID}` },
    },
    ...['user', 'agent', 'integration', 'system'].map((type) => ({
      name: `on behalf of the type ${type}`,
      actor: { ...WORKFLOW, onBehalfOf: { type, id: 'launcher-1' } },
    })),
  ])('accepts it, $name', ({ actor }) => {
    const input = { tenantId: VALID_TENANT_ID, actor };

    expect(parseCatalogContext(input)).toEqual(input);
  });

  it.each(['user', 'agent', 'integration', 'system', 'workflow'])(
    'is never who is behind a %s',
    (type) => {
      expectContextRejected(
        { tenantId: VALID_TENANT_ID, actor: { type, id: 'actor-1', onBehalfOf: WORKFLOW } },
        'invalid_actor',
      );
    },
  );
});

/** 060 task 3.6 (design D3, D9): who caused the run whose workflow makes the change. */
describe('parseCatalogContext: the cause (060 task 3.6)', () => {
  const BASE = {
    tenantId: VALID_TENANT_ID,
    actor: { type: 'workflow', id: 'deploy-service:3f2b8c1e-5d47-4a9b-8e60-1c2d3e4f5a6b' },
  };
  const ANA = { type: 'user', id: 'ana' };

  it.each([
    { name: 'a person', cause: { by: [ANA], unknown: false } },
    {
      name: 'every type of actor',
      cause: {
        by: ['user', 'agent', 'integration', 'system', 'workflow'].map((type) => ({
          type,
          id: 'actor-1',
        })),
        unknown: false,
      },
    },
    { name: 'nobody, for a schedule', cause: { by: null, unknown: false } },
    { name: 'a person and somebody not known', cause: { by: [ANA], unknown: true } },
    { name: 'nobody known', cause: { by: null, unknown: true } },
  ])('keeps it: $name', ({ cause }) => {
    expect(parseCatalogContext({ ...BASE, cause })).toEqual({ ...BASE, cause });
  });

  it('gives a fresh copy, with only the references of the actors', () => {
    const person = { ...ANA, name: 'Ana Example' };
    const cause = { by: [person], unknown: false, note: 'other' };

    const context = parseCatalogContext({ ...BASE, cause });
    person.id = 'eva';
    cause.by.push({ ...person });
    cause.unknown = true;

    expect(context).toEqual({ ...BASE, cause: { by: [ANA], unknown: false } });
  });

  it.each([
    ['null', null],
    ['a text', 'ana'],
    ['a list', [ANA]],
    ['an empty object', {}],
    ['no `by`', { unknown: false }],
    ['no `unknown`', { by: [ANA] }],
    ['an `unknown` that is not a boolean', { by: [ANA], unknown: 'false' }],
    ['a `by` that is not a list', { by: ANA, unknown: false }],
    ['a type that does not exist', { by: [{ type: 'robot', id: 'x' }], unknown: false }],
    ['a malformed id', { by: [{ type: 'user', id: 'ana@example.com' }], unknown: false }],
    ['one that is wrong among others', { by: [ANA, { type: 'user' }], unknown: false }],
  ])('a malformed one is of somebody who is not known: %s', (_label, cause) => {
    expect(parseCatalogContext({ ...BASE, cause })).toEqual({
      ...BASE,
      cause: { by: null, unknown: true },
    });
  });

  it('invents none when none is given', () => {
    expect(parseCatalogContext(BASE)).not.toHaveProperty('cause');
  });
});

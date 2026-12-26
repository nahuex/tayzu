/**
 * Unit test for task 2.5 of 004-integrations-sdk-core (design D8): "Its principal has the role
 * `integration`, no teams, and moderates the blueprints that its mapping names. One function of
 * the worker builds it, from the stored row."
 */
import { describe, expect, it } from 'vitest';

import { KINDS, mappingInput } from '../mapping/__fixtures__/mapping.js';
import { parseMapping } from '../mapping/parse.js';
import { integrationPrincipal } from './principal.js';

const ID = '0193f5a0-0000-7000-8000-000000000001';

/** What the entity service reads of it, whatever the function declares. */
interface Context {
  readonly tenantId: string;
  readonly actor: unknown;
  readonly principal?: {
    readonly roles: readonly string[];
    readonly teams?: readonly string[];
    readonly moderatedBlueprints?: readonly string[];
  };
}

function principalFor(...blueprints: string[]): Context {
  const input = mappingInput(
    ...blueprints.map((blueprint) => ({ blueprint: JSON.stringify(blueprint) })),
  );
  return integrationPrincipal({
    id: ID,
    tenantId: 'tenant-1',
    mapping: parseMapping(input, { kinds: KINDS }),
  });
}

describe('integrationPrincipal (design D8)', () => {
  it('acts in the tenant of the row, as the integration, for nobody else', () => {
    const { tenantId, actor } = principalFor('service');

    expect(tenantId).toBe('tenant-1');
    expect(actor).toEqual({ type: 'integration', id: ID });
  });

  it('has the role integration only, and no teams', () => {
    const { principal } = principalFor('service');

    expect(principal?.roles).toEqual(['integration']);
    expect(principal?.teams ?? []).toEqual([]);
  });

  it('moderates the blueprints that its mapping names, once each', () => {
    const { principal } = principalFor('service', 'pull_request', 'service');

    expect([...(principal?.moderatedBlueprints ?? [])].sort()).toEqual(['pull_request', 'service']);
  });
});

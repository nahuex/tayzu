/**
 * The properties that Tayzu works out (011 design D6), over any fake API of the catalog: the
 * blueprint `service` gets them, and `entities.computed` gives their values.
 */
import type { CatalogContractClient } from '@tayzu/catalog/contract';
import { act } from '@testing-library/react';
import { vi } from 'vitest';

type Client = CatalogContractClient;
type Blueprint = Awaited<ReturnType<Client['blueprints']['get']>>;
type ComputedItem = Awaited<ReturnType<Client['entities']['computed']>>['items'][number];
export type ComputedValues = ComputedItem['values'];

export interface ComputedCall {
  readonly identifiers: readonly string[];
  /** Sorted, because their order says nothing. */
  readonly properties: readonly string[];
  readonly at: number;
}

const path = { path: 'system' };

/** One of each kind and type. Neither the lists nor `computed` are in the order to show. */
export const COMPUTED = {
  aggregationProperties: {
    deploys: { title: { en: 'Deploys', es: 'Despliegues' }, target: 'deployment' },
  },
  calculationProperties: {
    risk: { title: { en: 'Risk' }, calculation: '"high"' },
    reviewed: { title: { en: 'Reviewed' }, calculation: '.updatedAt' },
  },
  mirrorProperties: {
    contacts: { title: { en: 'Contacts' }, ...path },
    runbook: { title: { en: 'Runbook' }, ...path },
  },
  computed: {
    deploys: { kind: 'aggregation', property: { type: 'number' }, restricted: false },
    reviewed: {
      kind: 'calculation',
      property: { type: 'string', format: 'date-time' },
      restricted: false,
    },
    risk: {
      kind: 'calculation',
      property: { type: 'string', enumColors: { high: 'red', low: 'green' } },
      restricted: false,
    },
    runbook: { kind: 'mirror', property: { type: 'string', format: 'url' }, restricted: false },
    contacts: {
      kind: 'mirror',
      property: { type: 'array', items: { type: 'string' } },
      restricted: false,
    },
  },
} satisfies Partial<Blueprint>;

/** Mirrors, calculations, aggregations. */
export const COMPUTED_IDS = [
  'computed:contacts',
  'computed:runbook',
  'computed:risk',
  'computed:reviewed',
  'computed:deploys',
];
export const COMPUTED_TITLES = ['Contacts', 'Runbook', 'Risk', 'Reviewed', 'Deploys'];
export const COMPUTED_NAMES = ['contacts', 'deploys', 'reviewed', 'risk', 'runbook'];

export const REVIEWED_AT = '2026-11-03T09:15:00.000Z';
export const VALUES: ComputedValues = {
  contacts: { value: ['ana', 'bo'] },
  runbook: { value: 'https://wiki.example.com/api' },
  risk: { value: 'high' },
  reviewed: { value: REVIEWED_AT },
  deploys: { value: 1234 },
};

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

/** `values` gets the entity and the number of the call, from 1. `respond` answers before it. */
export function withComputed<
  T extends { fetch: (input: Request, init?: RequestInit) => Promise<Response> },
>(
  base: T,
  options: {
    readonly values?: (entity: string, call: number) => ComputedValues;
    readonly respond?: () => Response | Promise<Response>;
  } = {},
) {
  const computedCalls: ComputedCall[] = [];
  const fetch = async (input: Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (pathname === '/v1/blueprints/service' && request.method === 'GET') {
      const blueprint = (await (await base.fetch(request)).json()) as object;
      return json({ ...blueprint, ...COMPUTED });
    }
    if (pathname !== '/v1/blueprints/service/entities/computed') return base.fetch(request);
    const { identifiers, properties } = (await request.json()) as {
      identifiers: string[];
      properties: string[];
    };
    computedCalls.push({ identifiers, properties: properties.toSorted(), at: Date.now() });
    const call = computedCalls.length;
    if (options.respond !== undefined) return options.respond();
    const items = identifiers.map((identifier): ComputedItem => {
      const known = Object.entries(options.values?.(identifier, call) ?? VALUES);
      const asked = known.filter(([name]) => properties.includes(name));
      return { identifier, values: Object.fromEntries(asked) };
    });
    return json({ items });
  };
  return { ...base, fetch, computedCalls };
}

/** With fake timers that also advance by themselves: `ms` go by, and what they started ends. */
export async function pass(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
  await act(() => new Promise((resolve) => setTimeout(resolve, 40)));
}

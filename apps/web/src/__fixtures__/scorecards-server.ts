/**
 * The fake API of `catalog-app.tsx` with scorecards, for the tests of 012 tasks 5.3 and 5.5
 * (design D8).
 *
 * Every answer goes through the contract, so it cannot drift. It keeps the versions as the API
 * does. It computes no level: a test gives what an entity has (`ofEntity`) and the numbers of a
 * scorecard (`summary`).
 */
import { catalogContract, type CatalogContractClient } from '@tayzu/catalog/contract';

import { blueprintFixture, createCatalogServer, entityFixture } from './catalog-app.js';
import { SERVER_TEXT } from './customization-server.js';

export type Json = Readonly<Record<string, unknown>>;
type Scorecards = CatalogContractClient['scorecards'];

export type ScorecardDetail = Awaited<ReturnType<Scorecards['get']>>;
export type SummaryFixture = Awaited<ReturnType<Scorecards['summary']>>;
export type EntityScorecard = Awaited<ReturnType<Scorecards['ofEntity']>>['items'][number];
export type ScorecardFixture = Omit<ScorecardDetail, 'canUpdate'>;

export interface Failure {
  readonly status: number;
  readonly code: string;
  readonly data?: unknown;
}

export interface ScorecardCall {
  /** `METHOD /path`. */
  readonly call: string;
  readonly search: URLSearchParams;
  readonly body: Json | undefined;
}

const TIME = '2026-11-01T10:00:00.000Z';

export const LIST_PATH = '/scorecards';
export const SCORECARD_PATH = '/scorecards/service/production-readiness';
export const NEW_PATH = '/new-scorecard';
export const ENTITY_PATH = '/catalog/service/payments';

export const ROUTES = {
  list: 'GET /v1/scorecards',
  create: 'POST /v1/blueprints/service/scorecards',
  get: 'GET /v1/blueprints/service/scorecards/production-readiness',
  update: 'PUT /v1/blueprints/service/scorecards/production-readiness',
  delete: 'DELETE /v1/blueprints/service/scorecards/production-readiness',
  summary: 'GET /v1/blueprints/service/scorecards/production-readiness/summary',
  ofEntity: 'GET /v1/blueprints/service/entities/payments/scorecards',
} as const;

export const LEVELS: ScorecardDetail['levels'] = [
  { title: 'Basic', color: 'paleBlue' },
  { title: 'Bronze', color: 'bronze' },
  { title: 'Silver', color: 'silver' },
  { title: 'Gold', color: 'gold' },
];

const isNotEmpty = (property: string): ScorecardDetail['rules'][number]['query'] => ({
  combinator: 'and',
  conditions: [{ property, operator: 'isNotEmpty' }],
});

/** What the editor shows, and nothing else. */
export const DEFINITION = {
  identifier: 'production-readiness',
  title: 'Production readiness',
  levels: LEVELS,
  rules: [
    { identifier: 'has-owner', title: 'Has an owner', level: 'Bronze', query: isNotEmpty('$team') },
    { identifier: 'has-docs', title: 'Has docs', level: 'Silver', query: isNotEmpty('docs') },
  ],
} satisfies Partial<ScorecardDetail>;

export function scorecardFixture(change: Partial<ScorecardFixture> = {}): ScorecardFixture {
  const by = { type: 'user', id: 'u_1' } as const;
  return {
    blueprint: 'service',
    ...DEFINITION,
    version: 3,
    ...{ createdAt: TIME, createdBy: by, updatedAt: TIME, updatedBy: by },
    ...change,
  };
}

/** 40 entities: 10%, 57.5%, 0% and 32.5%. */
export function summaryFixture(change: Partial<SummaryFixture> = {}): SummaryFixture {
  const counts = [4, 23, 0, 13];
  return {
    blueprint: 'service',
    identifier: 'production-readiness',
    title: 'Production readiness',
    filterCanBeChecked: true,
    total: 40,
    levels: LEVELS.map((level, index) => ({ ...level, count: counts[index] ?? 0 })),
    rules: [
      ruleCount('has-owner', 'Has an owner', 'Bronze', 28),
      ruleCount('has-docs', 'Has docs', 'Silver', 40),
    ],
    ...change,
  };
}

export const ruleCount = (
  identifier: string,
  title: string,
  level: string,
  passed: number,
  canBeChecked = true,
): SummaryFixture['rules'][number] => ({ identifier, title, level, passed, canBeChecked });

export function entityScorecardFixture(change: Partial<EntityScorecard> = {}): EntityScorecard {
  return {
    scorecard: 'production-readiness',
    title: 'Production readiness',
    filterCanBeChecked: true,
    level: 'Basic',
    levels: LEVELS,
    rules: [],
    ...change,
  };
}

/** What the API answers for a part of what was sent. */
export const refusedAt = (path: string): Failure => ({
  status: 400,
  code: 'CATALOG_VALIDATION_FAILED',
  data: { issues: [{ path, message: SERVER_TEXT }] },
});

export const limited = (limit: string): Failure => ({
  status: 422,
  code: 'CATALOG_LIMIT_EXCEEDED',
  data: { details: { limit } },
});

export const NOT_FOUND: Failure = { status: 404, code: 'CATALOG_NOT_FOUND' };
export const BROKEN: Failure = { status: 500, code: 'INTERNAL_SERVER_ERROR' };
export const FORBIDDEN: Failure = { status: 403, code: 'AUTH_FORBIDDEN' };
export const RATE_LIMITED: Failure = { status: 429, code: 'AUTH_RATE_LIMITED' };

export function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export const failed = ({ status, code, data }: Failure): Response =>
  answer(status, { defined: false, code, status, message: SERVER_TEXT, data });

const outputs = {
  list: catalogContract.scorecards.list['~orpc'].outputSchema,
  detail: catalogContract.scorecards.get['~orpc'].outputSchema,
  summary: catalogContract.scorecards.summary['~orpc'].outputSchema,
  ofEntity: catalogContract.scorecards.ofEntity['~orpc'].outputSchema,
  levels: catalogContract.scorecards.levels['~orpc'].outputSchema,
} as const;

/** An answer that the contract has. */
function answerAs(output: keyof typeof outputs, body: unknown): Response {
  const schema = outputs[output];
  if (schema === undefined) throw new Error(`The contract has no output for ${output}`);
  return answer(200, schema.parse(body));
}

/** The properties of `service`, in the order of its schema. */
const PROPERTIES = {
  tier: { type: 'string', title: { en: 'Tier', es: 'Nivel de servicio' } },
  docs: { type: 'string', title: { en: 'Docs' } },
  on_call: { type: 'string', title: { en: 'On call' } },
  language: { type: 'string', title: { en: 'Language' } },
};

export function createScorecardsServer(
  options: {
    readonly scorecards?: readonly ScorecardFixture[];
    readonly summary?: SummaryFixture;
    /** What `payments` has. */
    readonly ofEntity?: readonly EntityScorecard[];
    /** The caller may write scorecards. */
    readonly canWrite?: boolean;
    /** The only blueprint where the caller may write them. */
    readonly moderates?: string;
    /** The most items of a page. */
    readonly pageCap?: number;
    /** Answers before the rest, unless it gives `undefined`. */
    readonly first?: (method: string, url: URL, body: Json) => Response | undefined;
  } = {},
) {
  const canWrite = options.canWrite ?? true;
  const pageCap = options.pageCap ?? 25;
  let scorecards = [...(options.scorecards ?? [scorecardFixture()])];
  const calls: ScorecardCall[] = [];
  const failures = new Map<string, Failure>();
  const held = new Map<string, Promise<void>>();
  const base = createCatalogServer({
    // In the order of the API: the ones of the system come first.
    blueprints: [
      blueprintFixture('_team', 'Team'),
      blueprintFixture('library', 'Library'),
      blueprintFixture('service', 'Service', { properties: PROPERTIES }),
    ],
    entities: [entityFixture('service', 'payments', 'Payments')],
  });

  const me = {
    user: { id: 'u_1', name: 'Mia Moreno', email: 'mia@example.com' },
    organization: { id: 'org_1', name: 'Acme' },
    role: canWrite ? 'admin' : 'member',
    signInMethod: 'password',
    mfa: { enrolled: true },
    gate: 'none',
  };

  const detail = (stored: ScorecardFixture): Response =>
    answerAs('detail', {
      ...stored,
      // The API gives it so: only the group writes it.
      canUpdate: canWrite && stored.group === undefined,
    });

  function list(search: URLSearchParams): Response {
    const only = search.get('blueprint');
    const found = scorecards.filter(({ blueprint }) => only === null || blueprint === only);
    const from = Number(search.get('cursor') ?? 0);
    const to = from + pageCap;
    return answerAs('list', {
      items: found.slice(from, to).map((item) => ({ ...item, ruleCount: item.rules.length })),
      ...(to < found.length && { cursor: String(to) }),
      canCreate:
        canWrite && (options.moderates === undefined || [null, options.moderates].includes(only)),
    });
  }

  function create(blueprint: string, body: Json): Response {
    const isTaken = scorecards.some(
      (item) => item.blueprint === blueprint && item.identifier === body['identifier'],
    );
    if (isTaken) return failed({ status: 409, code: 'CATALOG_ALREADY_EXISTS' });
    const created = {
      ...scorecardFixture({ version: 1 }),
      ...(body as Partial<ScorecardFixture>),
      blueprint,
    };
    scorecards = [...scorecards, created];
    return detail(created);
  }

  function update(stored: ScorecardFixture, body: Json): Response {
    const { expectedVersion, ...definition } = body;
    if (expectedVersion !== stored.version) {
      return failed({ status: 409, code: 'CATALOG_VERSION_CONFLICT' });
    }
    const next = {
      ...stored,
      ...(definition as Partial<ScorecardFixture>),
      version: stored.version + 1,
    };
    scorecards = scorecards.map((item) => (item === stored ? next : item));
    return detail(next);
  }

  function oneRoute(method: string, pathname: string, body: Json): Response | undefined {
    const match = /^\/v1\/blueprints\/([^/]+)\/scorecards(?:\/([^/]+)(\/summary)?)?$/.exec(
      pathname,
    );
    const blueprint = match?.[1];
    if (match === null || blueprint === undefined) return undefined;
    if (match[2] === undefined) return create(blueprint, body);
    const stored = scorecards.find(
      (item) => item.blueprint === blueprint && item.identifier === match[2],
    );
    if (stored === undefined) return failed(NOT_FOUND);
    if (match[3] !== undefined) {
      const { identifier, title } = stored;
      return answerAs(
        'summary',
        options.summary ?? summaryFixture({ blueprint, identifier, title }),
      );
    }
    if (method === 'GET') return detail(stored);
    if (method === 'PUT') return update(stored, body);
    scorecards = scorecards.filter((item) => item !== stored);
    return new Response(null, { status: 204 });
  }

  function respond(method: string, url: URL, body: Json): Response | undefined {
    const { pathname, searchParams } = url;
    if (pathname === '/v1/me') return answer(200, me);
    if (pathname === '/v1/scorecards') return list(searchParams);
    if (`${method} ${pathname}` === ROUTES.ofEntity) {
      return answerAs('ofEntity', { items: options.ofEntity ?? [] });
    }
    if (/^\/v1\/blueprints\/[^/]+\/entities\/scorecards$/.test(pathname)) {
      return answerAs('levels', { items: [] });
    }
    return oneRoute(method, pathname, body);
  }

  const fetch = async (input: Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const call = `${request.method} ${url.pathname}`;
    const text = request.method === 'GET' ? '' : await request.clone().text();
    const body = text === '' ? undefined : (JSON.parse(text) as Json);
    calls.push({ call, search: url.searchParams, body });
    await held.get(call);
    const failure = failures.get(call);
    if (failure !== undefined) return failed(failure);
    return (
      options.first?.(request.method, url, body ?? {}) ??
      respond(request.method, url, body ?? {}) ??
      base.fetch(request)
    );
  };

  return {
    fetch,
    /** Every request to `call` (`METHOD /path`), refused ones included. */
    callsTo: (call: string): readonly ScorecardCall[] => calls.filter((item) => item.call === call),
    /** What was sent to `call`. */
    sentTo: (call: string): readonly (Json | undefined)[] =>
      calls.filter((item) => item.call === call).map(({ body }) => body),
    /** From now on `call` fails, or answers again. */
    fail(call: string, failure: Failure | undefined): void {
      if (failure === undefined) failures.delete(call);
      else failures.set(call, failure);
    },
    /** From now on `call` waits for its answer, until the test calls what this gives. */
    hold(call: string): () => void {
      let release = (): void => undefined;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      held.set(call, wait);
      return () => {
        held.delete(call);
        release();
      };
    },
    /** Someone else's change of the first scorecard. */
    change(next: Partial<ScorecardFixture>): void {
      scorecards = scorecards.map((item, index) =>
        index === 0 ? { ...item, ...next, version: item.version + 1 } : item,
      );
    },
  };
}

export type ScorecardsServer = ReturnType<typeof createScorecardsServer>;

/** The filter in the link of `link`, as JSON says it, and the table that it opens. */
export function filterOf(link: HTMLElement): { readonly table: string; readonly filter: unknown } {
  const { pathname, hash } = new URL(link.getAttribute('href') ?? '', 'https://app.example.com');
  const [name, value] = hash.slice(1).split('=');
  if (name !== 'filter' || value === undefined) throw new Error(`No filter in ${hash}`);
  return { table: pathname, filter: JSON.parse(decodeURIComponent(value)) as unknown };
}

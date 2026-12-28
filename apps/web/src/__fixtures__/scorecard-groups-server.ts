/**
 * The fake API of `scorecards-server.ts` with groups of scorecards, for the tests of 013 task 6.3
 * (design D4, D5 and D9).
 *
 * Every answer goes through the contract. The members of a group are computed as the API does:
 * `<blueprint>_<group>`. Each blueprint has its own numbers, and the server counts how many of them
 * are read at the same time.
 */
import { catalogContract, type CatalogContractClient } from '@tayzu/catalog/contract';

import {
  DEFINITION,
  LEVELS,
  NOT_FOUND,
  answer,
  createScorecardsServer,
  failed,
  summaryFixture,
  type Failure,
  type Json,
} from './scorecards-server.js';
import { SERVER_TEXT } from './customization-server.js';

type GroupDetail = Awaited<ReturnType<CatalogContractClient['scorecardGroups']['get']>>;

/** What a person writes. */
export type GroupDefinition = Pick<
  GroupDetail,
  'identifier' | 'title' | 'levels' | 'blueprints' | 'rules' | 'filters' | 'scorecards'
>;
type StoredGroup = GroupDefinition & { readonly version: number };

const TIME = '2026-11-01T10:00:00.000Z';
const BY = { type: 'user', id: 'u_1' } as const;

export const GROUPS_PATH = '/scorecards?tab=groups';
export const GROUP_PATH = '/scorecard-groups/readiness';
export const NEW_GROUP_PATH = '/new-scorecard-group';

export const GROUP_ROUTES = {
  list: 'GET /v1/scorecard-groups',
  create: 'POST /v1/scorecard-groups',
  get: 'GET /v1/scorecard-groups/readiness',
  update: 'PUT /v1/scorecard-groups/readiness',
  delete: 'DELETE /v1/scorecard-groups/readiness',
} as const;

/** The numbers of the scorecard that `readiness` has in `blueprint`. */
export const summaryRoute = (blueprint: string): string =>
  `GET /v1/blueprints/${blueprint}/scorecards/${blueprint}_readiness/summary`;

/** With the same rules for each blueprint. */
export const SHARED = {
  identifier: 'readiness',
  title: 'Readiness',
  levels: LEVELS,
  blueprints: ['service', 'library'],
  rules: DEFINITION.rules,
} satisfies GroupDefinition;

/** The filter of the ones that have one. */
export const FILTER: NonNullable<GroupDefinition['filters']>[string] = {
  combinator: 'and',
  conditions: [{ property: '$title', operator: 'isNotEmpty' }],
};

/** With the rules of each blueprint. */
export const EACH_OWN = {
  identifier: 'readiness',
  title: 'Readiness',
  levels: LEVELS,
  scorecards: {
    service: { rules: DEFINITION.rules, filter: FILTER },
    library: { rules: DEFINITION.rules.slice(0, 1) },
  },
} satisfies GroupDefinition;

/** How many entities of a blueprint have each level: 40 of `service`, and 10 of the others. */
const COUNTS: Readonly<Record<string, readonly number[]>> = { service: [4, 23, 0, 13] };
const OTHER_COUNTS = [1, 2, 3, 4];

/** What the API answers when `blueprint` does not accept what is at `path`. */
export const refusedBy = (blueprint: string | undefined, path: string): Failure => ({
  status: 400,
  code: 'CATALOG_VALIDATION_FAILED',
  data: {
    issues: [{ path, message: SERVER_TEXT }],
    ...(blueprint !== undefined && { details: { blueprint } }),
  },
});

export const failureWith = (
  status: number,
  code: string,
  details?: Readonly<Record<string, string>>,
): Failure => ({ status, code, ...(details !== undefined && { data: { details } }) });

const blueprintsOf = ({ blueprints, scorecards }: GroupDefinition): readonly string[] =>
  blueprints ?? Object.keys(scorecards ?? {});

const outputs = {
  list: catalogContract.scorecardGroups.list['~orpc'].outputSchema,
  detail: catalogContract.scorecardGroups.get['~orpc'].outputSchema,
  summary: catalogContract.scorecards.summary['~orpc'].outputSchema,
} as const;

/** An answer that the contract has. */
function answerAs(output: keyof typeof outputs, body: unknown): Response {
  const schema = outputs[output];
  if (schema === undefined) throw new Error(`The contract has no output for ${output}`);
  return answer(200, schema.parse(body));
}

export function createGroupsServer(
  options: Omit<NonNullable<Parameters<typeof createScorecardsServer>[0]>, 'first'> & {
    readonly groups?: readonly GroupDefinition[];
    /** How many entities of a blueprint have each level. */
    readonly counts?: Readonly<Record<string, readonly number[]>>;
  } = {},
) {
  const canWrite = options.canWrite ?? true;
  const counts = { ...COUNTS, ...options.counts };
  let groups: readonly StoredGroup[] = (options.groups ?? [SHARED]).map((group) => ({
    ...group,
    version: 3,
  }));
  let reading = 0;
  let mostReading = 0;

  const detail = (group: StoredGroup): Response =>
    answerAs('detail', {
      ...group,
      // The API always has them when the rules are the same ones.
      ...(group.rules !== undefined && { filters: group.filters ?? {} }),
      members: blueprintsOf(group).map((blueprint) => ({
        blueprint,
        scorecard: `${blueprint}_${group.identifier}`,
      })),
      ...{ createdAt: TIME, createdBy: BY, updatedAt: TIME, updatedBy: BY },
      canUpdate: canWrite,
    });

  const list = (): Response =>
    answerAs('list', {
      items: groups.map((group) => ({
        identifier: group.identifier,
        title: group.title,
        levels: group.levels,
        blueprints: blueprintsOf(group),
        version: group.version,
        updatedAt: TIME,
      })),
      canCreate: canWrite,
    });

  function create(body: Json): Response {
    const created = { ...(body as unknown as GroupDefinition), version: 1 };
    groups = [...groups, created];
    return detail(created);
  }

  function update(stored: StoredGroup, body: Json): Response {
    const { expectedVersion, ...definition } = body;
    if (expectedVersion !== stored.version) {
      return failed({ status: 409, code: 'CATALOG_VERSION_CONFLICT' });
    }
    const next = {
      ...(definition as unknown as GroupDefinition),
      version: stored.version + 1,
    };
    groups = groups.map((group) => (group === stored ? next : group));
    return detail(next);
  }

  /** The numbers of the scorecard of a group. `undefined` for the other scorecards. */
  function summary(blueprint: string, scorecard: string): Response | undefined {
    const group = groups.find(
      (item) =>
        blueprintsOf(item).includes(blueprint) && scorecard === `${blueprint}_${item.identifier}`,
    );
    if (group === undefined) return undefined;
    const own = counts[blueprint] ?? OTHER_COUNTS;
    return answerAs('summary', {
      ...summaryFixture({ blueprint, identifier: scorecard, title: group.title, rules: [] }),
      total: own.reduce((sum, count) => sum + count, 0),
      levels: group.levels.map((level, index) => ({ ...level, count: own[index] ?? 0 })),
    });
  }

  function first(method: string, { pathname }: URL, body: Json): Response | undefined {
    const numbers = /^\/v1\/blueprints\/([^/]+)\/scorecards\/([^/]+)\/summary$/.exec(pathname);
    if (numbers !== null) return summary(numbers[1] ?? '', numbers[2] ?? '');
    const match = /^\/v1\/scorecard-groups(?:\/([^/]+))?$/.exec(pathname);
    if (match === null) return undefined;
    if (match[1] === undefined) return method === 'GET' ? list() : create(body);
    const stored = groups.find(({ identifier }) => identifier === match[1]);
    if (stored === undefined) return failed(NOT_FOUND);
    if (method === 'GET') return detail(stored);
    if (method === 'PUT') return update(stored, body);
    groups = groups.filter((group) => group !== stored);
    return new Response(null, { status: 204 });
  }

  const base = createScorecardsServer({ ...options, first });

  return {
    ...base,
    async fetch(input: Request, init?: RequestInit): Promise<Response> {
      if (!new URL(input.url).pathname.endsWith('/summary')) return base.fetch(input, init);
      reading += 1;
      mostReading = Math.max(mostReading, reading);
      try {
        return await base.fetch(input, init);
      } finally {
        reading -= 1;
      }
    },
    /** The most numbers that were read at the same time. */
    mostReading: (): number => mostReading,
    /** Someone else's change of the first group. */
    changeGroup(next: Partial<GroupDefinition>): void {
      groups = groups.map((group, index) =>
        index === 0 ? { ...group, ...next, version: group.version + 1 } : group,
      );
    },
  };
}

export type GroupsServer = ReturnType<typeof createGroupsServer>;

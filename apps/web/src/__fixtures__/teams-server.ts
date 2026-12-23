/**
 * The fake API of `catalog-app.tsx` with teams and their members, for an administrator with a
 * second factor, for the tests of 053 tasks 8.1 to 8.7 (design D2 to D5).
 *
 * It answers as the API does: a change of members or a deletion needs a verification, a `PUT`
 * must be based on the stored version, and `entities.query` applies the filter it is sent,
 * after the parser of the API has accepted it.
 */
import { isCatalogError, parseFilter } from '@tayzu/catalog/filter';

import { blueprintFixture, createCatalogServer, entityFixture } from './catalog-app.js';
import { SERVER_TEXT } from './customization-server.js';

type Json = Readonly<Record<string, unknown>>;

export interface TeamFixture {
  readonly identifier: string;
  readonly title: string;
  readonly description?: string;
}

export interface PersonFixture {
  /** The identifier of the `_user` entity, which is an email. */
  readonly email: string;
  readonly name: string;
  readonly status: 'Staged' | 'Invited' | 'Active' | 'Disabled';
  readonly teams: readonly string[];
  readonly accountKind?: 'standard' | 'service';
}

interface Failure {
  readonly status: number;
  readonly code: string;
  readonly data?: unknown;
}

export interface TeamCall {
  /** `METHOD /path`. */
  readonly call: string;
  readonly body: Json | undefined;
}

export const PAYMENTS: TeamFixture = {
  identifier: 'payments',
  title: 'Payments',
  description: 'Everything about money.',
};

/** The caller, who is in no team. */
export const MIA: PersonFixture = {
  email: 'mia@example.com',
  name: 'Mia Moreno',
  status: 'Active',
  teams: [],
};

/** The code that the step-up accepts. */
export const VALID_CODE = '246810';

/** The title of the one entity that the table of services and the search show. */
export const VISIBLE_TITLE = 'Checkout API';

const TEAM_ENTITIES = '/v1/blueprints/_team/entities';
const USER_SEARCH = '/v1/blueprints/_user/entities/search';

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const failed = ({ status, code, data }: Failure): Response =>
  answer(status, { defined: false, code, status, message: SERVER_TEXT, data });

const refusedAt = (path: string): Response =>
  failed({
    status: 400,
    code: 'CATALOG_VALIDATION_FAILED',
    data: { issues: [{ path, message: SERVER_TEXT }] },
  });

const NOT_FOUND: Failure = { status: 404, code: 'CATALOG_NOT_FOUND' };

/** The values that a rule of a filter compares. */
function valuesOf(person: PersonFixture, rule: Json): readonly string[] {
  if (rule['relation'] === 'teams') return person.teams;
  switch (rule['property']) {
    case '$title':
      return [person.name];
    case '$identifier':
      return [person.email];
    case 'status':
      return [person.status];
    case 'accountKind':
      return [person.accountKind ?? 'standard'];
    default:
      throw new Error(`The fake API has no field for ${JSON.stringify(rule)}`);
  }
}

/** The meaning of the operators in 005 design D1: text ignores case, except in `=` and `in`. */
function matches(person: PersonFixture, rule: Json): boolean {
  if ('combinator' in rule) {
    const rules = rule['rules'] as readonly Json[];
    return rule['combinator'] === 'and'
      ? rules.every((item) => matches(person, item))
      : rules.some((item) => matches(person, item));
  }
  const values = valuesOf(person, rule);
  const wanted = [rule['value']].flat().map(String);
  const isOneOf = values.some((value) => wanted.includes(value));
  switch (rule['operator']) {
    case '=':
    case 'in':
      return isOneOf;
    case '!=':
    case 'notIn':
      return !isOneOf;
    case 'contains':
      return values.some((value) => value.toLowerCase().includes(wanted.join().toLowerCase()));
    default:
      throw new Error(`The fake API has no operator for ${JSON.stringify(rule)}`);
  }
}

export function createTeamsServer(
  options: {
    readonly role?: 'owner' | 'admin' | 'member';
    readonly teams?: readonly TeamFixture[];
    readonly people?: readonly PersonFixture[];
    /** The caller verified their identity a moment ago. */
    readonly verified?: boolean;
    /** The most rows of a page, whatever the size that is asked for. */
    readonly pageCap?: number;
  } = {},
) {
  let teams = (options.teams ?? [PAYMENTS]).map((team) => ({ ...team, version: 1 }));
  let people = [...(options.people ?? [MIA])];
  let verified = options.verified ?? false;
  const calls: TeamCall[] = [];
  const urls: string[] = [];
  const failures = new Map<string, Failure>();
  const holds = new Map<string, Promise<void>>();

  const visible = (title: string) => ({
    entities: [entityFixture('service', 'svc', title)],
    searchItems: [{ blueprint: 'service', identifier: 'svc', title, match: 'title' as const }],
  });
  const catalog = {
    blueprints: [
      blueprintFixture('service', 'Service'),
      blueprintFixture('_team', 'Team'),
      blueprintFixture('_user', 'User'),
    ],
    ...visible(VISIBLE_TITLE),
  };
  const base = createCatalogServer(catalog);

  const me = {
    user: { id: 'u_1', name: MIA.name, email: MIA.email },
    organization: { id: 'org_1', name: 'Acme' },
    role: options.role ?? 'admin',
    signInMethod: 'password',
    mfa: { enrolled: true },
    gate: 'none',
  };

  const teamEntity = ({ identifier, title, description, version }: (typeof teams)[number]) => ({
    ...entityFixture('_team', identifier, title, {
      properties: description === undefined ? {} : { description },
    }),
    version,
  });

  const userEntity = ({ email, name, status, accountKind, teams: memberOf }: PersonFixture) => ({
    ...entityFixture('_user', email, name),
    spec: {
      properties: { accountKind: accountKind ?? 'standard', status },
      relations: { teams: memberOf },
    },
  });

  /** One page of `rows`, in the order asked for. The cursor is the place of the next row. */
  function page(
    rows: readonly { readonly identifier: string; readonly title: string }[],
    input: { sort: unknown; pageSize: unknown; cursor: unknown },
  ): Response {
    const sort = input.sort === 'title' ? 'title' : 'identifier';
    const sorted = [...rows].sort((a, b) => a[sort].localeCompare(b[sort]));
    const from = Number(input.cursor ?? 0);
    const to = from + Math.min(Number(input.pageSize ?? 50), options.pageCap ?? 500);
    return answer(200, {
      items: sorted.slice(from, to),
      ...(to < sorted.length && { cursor: String(to) }),
    });
  }

  function createTeam({ identifier, title, description }: Json): Response {
    if (teams.some((team) => team.identifier === identifier)) {
      return failed({ status: 409, code: 'CATALOG_ALREADY_EXISTS' });
    }
    const created = {
      ...({ identifier, title, ...(description !== undefined && { description }) } as TeamFixture),
      version: 1,
    };
    teams = [...teams, created];
    return answer(200, teamEntity(created));
  }

  function updateTeam(stored: (typeof teams)[number], body: Json): Response {
    const { expectedVersion, ...texts } = body;
    if (expectedVersion !== stored.version) {
      return failed({ status: 409, code: 'CATALOG_VERSION_CONFLICT' });
    }
    const updated = {
      ...(texts as unknown as TeamFixture),
      identifier: stored.identifier,
      version: stored.version + 1,
    };
    teams = teams.map((team) => (team === stored ? updated : team));
    return answer(200, teamEntity(updated));
  }

  function changeMembers(team: string, { user }: Json, isRemoval: boolean): Response {
    const person = people.find(({ email }) => email === user);
    if (person === undefined) return failed(NOT_FOUND);
    if (!isRemoval && (person.status === 'Disabled' || person.accountKind === 'service')) {
      return refusedAt('/user');
    }
    const others = person.teams.filter((name) => name !== team);
    const next = isRemoval ? others : [...others, team];
    people = people.map((item) => (item === person ? { ...person, teams: next } : item));
    return answer(200, { changed: next.length !== person.teams.length });
  }

  function deleteTeam(team: string): Response {
    teams = teams.filter(({ identifier }) => identifier !== team);
    people = people.map((person) => ({
      ...person,
      teams: person.teams.filter((name) => name !== team),
    }));
    return new Response(null, { status: 204 });
  }

  function teamRoute(method: string, pathname: string, body: Json): Response | undefined {
    if (method === 'POST' && pathname === '/v1/teams') return createTeam(body);
    const match = /^\/v1\/teams\/([^/]+)(\/members(?:\/remove)?)?$/.exec(pathname);
    if (match === null) return undefined;
    const team = teams.find(({ identifier }) => identifier === decodeURIComponent(match[1] ?? ''));
    if (team === undefined) return failed(NOT_FOUND);
    if (method === 'PUT' && match[2] === undefined) return updateTeam(team, body);
    if (!verified) return failed({ status: 403, code: 'AUTH_STEP_UP_REQUIRED' });
    if (method === 'DELETE') return deleteTeam(team.identifier);
    return changeMembers(team.identifier, body, match[2] === '/members/remove');
  }

  function searchPeople(body: Json): Response {
    try {
      const filter = parseFilter(body['query']) as unknown as Json;
      const found = people.filter((person) => matches(person, filter)).map(userEntity);
      return page(found, {
        sort: body['sort'],
        pageSize: body['pageSize'],
        cursor: body['cursor'],
      });
    } catch (error) {
      if (isCatalogError(error)) return refusedAt('/query');
      throw error;
    }
  }

  function respond(request: Request, body: Json): Response | undefined {
    const { pathname, searchParams } = new URL(request.url);
    const call = `${request.method} ${pathname}`;
    if (call === 'GET /v1/me') return answer(200, me);
    if (call === 'POST /api/auth/sign-out') return answer(200, { success: true });
    if (call === 'POST /api/auth/two-factor/verify-totp') {
      verified = body['code'] === VALID_CODE;
      return verified
        ? answer(200, { token: 'session-token', user: me.user })
        : answer(401, { code: 'INVALID_CODE', message: SERVER_TEXT });
    }
    if (call === `GET ${TEAM_ENTITIES}`) {
      return page(teams.map(teamEntity), {
        sort: searchParams.get('sort'),
        pageSize: searchParams.get('pageSize'),
        cursor: searchParams.get('cursor'),
      });
    }
    if (call.startsWith(`GET ${TEAM_ENTITIES}/`)) {
      const identifier = decodeURIComponent(pathname.slice(TEAM_ENTITIES.length + 1));
      const team = teams.find((item) => item.identifier === identifier);
      return team === undefined ? failed(NOT_FOUND) : answer(200, teamEntity(team));
    }
    if (call === `POST ${USER_SEARCH}`) return searchPeople(body);
    return teamRoute(request.method, pathname, body);
  }

  const fetch = async (input: Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    urls.push(request.url);
    const call = `${request.method} ${new URL(request.url).pathname}`;
    const text = request.method === 'GET' ? '' : await request.clone().text();
    const body = text === '' ? undefined : (JSON.parse(text) as Json);
    calls.push({ call, body });
    await holds.get(call);
    const failure = failures.get(call);
    if (failure !== undefined) return failed(failure);
    return respond(request, body ?? {}) ?? base.fetch(request);
  };

  return {
    fetch,
    urls: (): readonly string[] => urls,
    /** Every request to `call` (`METHOD /path`), refused ones included. */
    callsTo: (call: string): readonly TeamCall[] => calls.filter((item) => item.call === call),
    membersOf: (team: string): readonly string[] =>
      people.filter((person) => person.teams.includes(team)).map(({ email }) => email),
    /** From now on `call` fails. */
    fail(call: string, failure: Failure): void {
      failures.set(call, failure);
    },
    /** From now on `call` is answered only after the function returned here runs. */
    hold(call: string): () => void {
      let release: () => void = () => undefined;
      holds.set(
        call,
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      return () => {
        holds.delete(call);
        release();
      };
    },
    /** Someone else's change of a team. */
    changeTeam(identifier: string, texts: Omit<TeamFixture, 'identifier'>): void {
      teams = teams.map((team) =>
        team.identifier === identifier ? { identifier, ...texts, version: team.version + 1 } : team,
      );
    },
    /** What the caller sees in the table of services and in the search from now on. */
    show(title: string): void {
      Object.assign(catalog, visible(title));
    },
  };
}

/**
 * The fake API of `catalog-app.tsx` with integrations and their runs, for an administrator with
 * a second factor, for the tests of 004 tasks 10.1 to 10.5 (design D2, D9 and D12).
 *
 * It answers as the API does: to connect, to change a mapping, to accept the deletions and to
 * disconnect need a verification, a mapping must be based on the stored version, and a sync joins the active run.
 * No worker runs: a test moves the newest run with `setRun`.
 */
import { blueprintFixture, createCatalogServer } from './catalog-app.js';
import { SERVER_TEXT } from './customization-server.js';
import { MIA, VALID_CODE } from './teams-server.js';

type Json = Readonly<Record<string, unknown>>;

export interface ProblemFixture {
  readonly kind: string;
  readonly blueprint?: string;
  readonly object?: string;
  readonly field?: string;
  readonly reason: string;
}

/** A run, as the contract answers it. */
export interface RunFixture {
  readonly id: string;
  readonly type: 'full';
  readonly state: 'queued' | 'running' | 'succeeded' | 'with_problems' | 'failed' | 'aborted';
  readonly acceptDeletions: boolean;
  readonly counts: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly problems: readonly ProblemFixture[];
  readonly reason: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

export interface IntegrationFixture {
  readonly id: string;
  readonly title: string;
  readonly accountName: string;
  readonly state: 'active' | 'suspended' | 'needs_attention';
  readonly version: number;
  readonly mapping: unknown;
  /** The newest first. */
  readonly runs: readonly RunFixture[];
}

interface Failure {
  readonly status: number;
  readonly code: string;
  readonly data?: unknown;
}

export interface IntegrationCall {
  /** `METHOD /path`. */
  readonly call: string;
  readonly body: Json | undefined;
  /** When it was sent, in milliseconds. */
  readonly at: number;
}

/** When a run of `runFixture` was created, started and finished. */
export const RUN_TIME = '2026-11-01T10:00:00.000Z';

export const INTEGRATION_ID = '7b1f0a52-3c55-4f0e-9d0a-5a1f6f2f9c11';

export const INSTALL_URL = 'https://github.com/apps/tayzu/installations/new?state=signed';

export const LIST_PATH = '/settings/integrations';
export const DETAIL_PATH = `${LIST_PATH}/${INTEGRATION_ID}`;
export const CONNECTED_PATH = `${LIST_PATH}/github/connected`;

/** Every route, as `METHOD /path`. */
export const ROUTES = {
  list: 'GET /v1/integrations',
  get: `GET /v1/integrations/${INTEGRATION_ID}`,
  start: 'POST /v1/integrations/github/connection',
  finish: 'POST /v1/integrations/github/connection/finish',
  updateMapping: `PUT /v1/integrations/${INTEGRATION_ID}/mapping`,
  sync: `POST /v1/integrations/${INTEGRATION_ID}/runs`,
  acceptDeletions: `POST /v1/integrations/${INTEGRATION_ID}/runs/accept-deletions`,
  listRuns: `GET /v1/integrations/${INTEGRATION_ID}/runs`,
  disconnect: `DELETE /v1/integrations/${INTEGRATION_ID}`,
} as const;

export const MAPPING = {
  resources: [
    {
      kind: 'repository',
      selector: { query: 'true' },
      port: {
        entity: {
          mappings: {
            identifier: '.owner.login + ":" + .name',
            title: '.name',
            blueprint: '"githubRepository"',
            properties: { url: '.html_url' },
          },
        },
      },
    },
  ],
} as const;

export function runFixture(change: Partial<RunFixture> = {}): RunFixture {
  return {
    id: 'run-1',
    type: 'full',
    state: 'succeeded',
    acceptDeletions: false,
    counts: {},
    problems: [],
    reason: null,
    createdAt: RUN_TIME,
    startedAt: RUN_TIME,
    finishedAt: RUN_TIME,
    ...change,
  };
}

/** One that nobody took yet, created now. */
export function queuedRun(change: Partial<RunFixture> = {}): RunFixture {
  const createdAt = new Date().toISOString();
  return runFixture({ state: 'queued', createdAt, startedAt: null, finishedAt: null, ...change });
}

export function integrationFixture(change: Partial<IntegrationFixture> = {}): IntegrationFixture {
  return {
    id: INTEGRATION_ID,
    title: 'GitHub',
    accountName: 'acme-corp',
    state: 'active',
    version: 3,
    mapping: MAPPING,
    runs: [runFixture()],
    ...change,
  };
}

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const failed = ({ status, code, data }: Failure): Response =>
  answer(status, { defined: false, code, status, message: SERVER_TEXT, data });

/** What the API answers for a part of a mapping that it refuses. */
export const refusalAt = (path: string): Failure => ({
  status: 400,
  code: 'CATALOG_VALIDATION_FAILED',
  data: { issues: [{ path, message: SERVER_TEXT }] },
});

export const NOT_AVAILABLE: Failure = { status: 409, code: 'INTEGRATION_NOT_AVAILABLE' };

/** The path of a key that the API refuses at any depth, or `undefined`. */
function unsafeKey(value: unknown, path: string): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  for (const [key, child] of Object.entries(value)) {
    const at = `${path}/${key}`;
    if (['__proto__', 'constructor', 'prototype'].includes(key)) return at;
    const found = unsafeKey(child, at);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function createIntegrationsServer(
  options: {
    readonly role?: 'owner' | 'admin' | 'member';
    readonly integrations?: readonly IntegrationFixture[];
    /** This environment has the App of GitHub. */
    readonly available?: boolean;
    /** The caller verified their identity a moment ago. */
    readonly verified?: boolean;
    /** The address that starting a connection answers. */
    readonly installUrl?: string;
    /** The most runs of a page, whatever the size that is asked for. */
    readonly pageCap?: number;
    /** Runs when a request is sent, before its answer. */
    readonly onCall?: (call: string) => void;
  } = {},
) {
  const available = options.available ?? true;
  let integrations = [...(options.integrations ?? [integrationFixture()])];
  let verified = options.verified ?? false;
  let created = 0;
  const calls: IntegrationCall[] = [];
  const urls: string[] = [];
  const failures = new Map<string, Failure>();
  const holds = new Map<string, Promise<void>>();
  const base = createCatalogServer({
    blueprints: [blueprintFixture('service', 'Service')],
    entities: [],
  });

  const me = {
    user: { id: 'u_1', name: MIA.name, email: MIA.email },
    organization: { id: 'org_1', name: 'Acme' },
    role: options.role ?? 'admin',
    signInMethod: 'password',
    mfa: { enrolled: true },
    gate: 'none',
  };

  const summary = ({ id, title, accountName, state, version, runs }: IntegrationFixture) => ({
    id,
    kind: 'github',
    title,
    accountName,
    state,
    version,
    createdAt: RUN_TIME,
    updatedAt: RUN_TIME,
    lastRun: runs[0] ?? null,
  });
  const detail = (integration: IntegrationFixture) => ({
    ...summary(integration),
    mapping: integration.mapping,
  });

  function change(id: string, next: Partial<IntegrationFixture>): IntegrationFixture {
    integrations = integrations.map((item) => (item.id === id ? { ...item, ...next } : item));
    const changed = integrations.find((item) => item.id === id);
    if (changed === undefined) throw new Error('The fake API has no such integration');
    return changed;
  }

  /** The active run, or a new one. One that waits can start to accept the deletions. */
  function withRun({ runs }: IntegrationFixture, acceptDeletions = false): readonly RunFixture[] {
    const [newest, ...older] = runs;
    if (newest?.state === 'running') return runs;
    if (newest?.state === 'queued') {
      return acceptDeletions ? [{ ...newest, acceptDeletions }, ...older] : runs;
    }
    created += 1;
    return [queuedRun({ id: `run-new-${String(created)}`, acceptDeletions }), ...runs];
  }

  function finish(): Response {
    const connected = integrationFixture({ version: 1, runs: [queuedRun()] });
    integrations = [...integrations, connected];
    return answer(200, detail(connected));
  }

  function updateMapping(stored: IntegrationFixture, { mapping, expectedVersion }: Json): Response {
    const unsafe = unsafeKey(mapping, '/mapping');
    if (unsafe !== undefined) return failed(refusalAt(unsafe));
    if (typeof mapping !== 'object' || mapping === null) return failed(refusalAt('/mapping'));
    if (expectedVersion !== stored.version) {
      return failed({ status: 409, code: 'CATALOG_VERSION_CONFLICT' });
    }
    const version = stored.version + 1;
    return answer(200, detail(change(stored.id, { mapping, version, runs: withRun(stored) })));
  }

  function listRuns({ runs }: IntegrationFixture, search: URLSearchParams): Response {
    const from = Number(search.get('cursor') ?? 0);
    const to = from + Math.min(Number(search.get('pageSize') ?? 20), options.pageCap ?? 100);
    return answer(200, {
      items: runs.slice(from, to),
      ...(to < runs.length && { cursor: String(to) }),
    });
  }

  function sync(stored: IntegrationFixture, acceptDeletions: boolean): Response {
    const runs = withRun(stored, acceptDeletions);
    return answer(200, change(stored.id, { state: 'active', runs }).runs[0]);
  }

  function integrationRoute(method: string, url: URL, body: Json): Response | undefined {
    const match = /^\/v1\/integrations\/([^/]+)(?:\/(mapping|runs|runs\/accept-deletions))?$/.exec(
      url.pathname,
    );
    if (match === null) return undefined;
    const stored = integrations.find(({ id }) => id === match[1]);
    if (stored === undefined) return failed({ status: 404, code: 'CATALOG_NOT_FOUND' });
    switch (`${method} ${match[2] ?? ''}`) {
      case 'GET ':
        return answer(200, detail(stored));
      case 'GET runs':
        return listRuns(stored, url.searchParams);
      case 'POST runs':
        // It has no input, so that nothing else can accept the deletions.
        return Object.keys(body).length > 0 ? failed(refusalAt('')) : sync(stored, false);
      default:
        break;
    }
    if (!verified) return failed({ status: 403, code: 'AUTH_STEP_UP_REQUIRED' });
    if (method === 'POST') return sync(stored, true);
    if (method === 'PUT') return updateMapping(stored, body);
    integrations = integrations.filter((item) => item !== stored);
    return new Response(null, { status: 204 });
  }

  function respond(request: Request, body: Json): Response | undefined {
    const url = new URL(request.url);
    switch (`${request.method} ${url.pathname}`) {
      case 'GET /v1/me':
        return answer(200, me);
      case 'POST /api/auth/sign-out':
        return answer(200, { success: true });
      case 'POST /api/auth/two-factor/verify-totp':
        verified = body['code'] === VALID_CODE;
        return verified
          ? answer(200, { token: 'session-token', user: me.user })
          : answer(401, { code: 'INVALID_CODE', message: SERVER_TEXT });
      case ROUTES.list:
        return answer(200, {
          items: integrations.map(summary),
          sources: [{ kind: 'github', available }],
        });
      case ROUTES.start:
        if (!verified) return failed({ status: 403, code: 'AUTH_STEP_UP_REQUIRED' });
        return available
          ? answer(200, { url: options.installUrl ?? INSTALL_URL })
          : failed(NOT_AVAILABLE);
      case ROUTES.finish:
        return available ? finish() : failed(NOT_AVAILABLE);
      default:
        return integrationRoute(request.method, url, body);
    }
  }

  const fetch = async (input: Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    urls.push(request.url);
    const call = `${request.method} ${new URL(request.url).pathname}`;
    options.onCall?.(call);
    const text = request.method === 'GET' ? '' : await request.clone().text();
    const body = text === '' ? undefined : (JSON.parse(text) as Json);
    calls.push({ call, body, at: Date.now() });
    await holds.get(call);
    const failure = failures.get(call);
    if (failure !== undefined) return failed(failure);
    return respond(request, body ?? {}) ?? base.fetch(request);
  };

  return {
    fetch,
    urls: (): readonly string[] => urls,
    /** Every request to `call` (`METHOD /path`), refused ones included. */
    callsTo: (call: string): readonly IntegrationCall[] =>
      calls.filter((item) => item.call === call),
    /** Every read of the integration of `DETAIL_PATH` and of its runs. */
    reads: (): readonly IntegrationCall[] =>
      calls.filter(({ call }) => call === ROUTES.get || call === ROUTES.listRuns),
    /** Every request to the integrations. */
    integrationCalls: (): readonly IntegrationCall[] =>
      calls.filter(({ call }) => call.includes(' /v1/integrations')),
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
    /** What the worker did with the newest run of the integration of `DETAIL_PATH`. */
    setRun(next: Partial<RunFixture>): void {
      const [newest, ...older] = change(INTEGRATION_ID, {}).runs;
      if (newest === undefined) throw new Error('The fake API has no run');
      change(INTEGRATION_ID, { runs: [{ ...newest, ...next }, ...older] });
    },
    /** Someone else's change of the mapping. */
    changeMapping(mapping: unknown): void {
      const { version } = change(INTEGRATION_ID, {});
      change(INTEGRATION_ID, { mapping, version: version + 1 });
    },
  };
}

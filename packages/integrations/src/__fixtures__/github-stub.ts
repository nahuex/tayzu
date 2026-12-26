/**
 * Local stub of GitHub (004 task 5.1, design D2, D5, D6 and D11). No test ever
 * calls the real GitHub: the client is pointed at `stub.url`, which plays both
 * `https://api.github.com` and `https://github.com`.
 *
 * It has a mutable `world` (accounts, installations, repositories with their
 * pull requests, teams, personas): a test changes the objects directly and the
 * next request sees it. Everything in it is invented. The App's key pair, the
 * client secret, the webhook secret and every token are generated for each run.
 *
 * It keeps the behaviors of GitHub that a client can get wrong:
 * - The list of teams has no `members_count`; only the single team has it.
 * - `Link` addresses use ids (`/repositories/{id}/pulls`), not names, and so
 *   does the `301` that answers the old name of a renamed repository.
 * - A code that is used twice answers `200` with an `error` in the body.
 * - Without `accept: application/json` the token exchange answers a form.
 * - An installation without a permission gets `403`; an object out of its reach
 *   gets `404`.
 *
 * By default it listens on a random port of 127.0.0.1. For the end-to-end stack,
 * `port` fixes the port and `publicUrl` is the https address of the TLS proxy
 * in front of it, with or without a path.
 */
import {
  createHash,
  createHmac,
  createPublicKey,
  createVerify,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

type Json = Record<string, unknown>;

export interface StubAccount {
  id: number;
  login: string;
  type: 'Organization' | 'User';
}

export interface StubInstallation {
  id: number;
  account: StubAccount;
  /** Remove a key to play an App that lost that permission. */
  permissions: Record<string, string>;
  /** `null`: every repository of the account. */
  selectedRepositoryIds: number[] | null;
  suspended_at: string | null;
}

export interface StubPull {
  id: number;
  number: number;
  title: string;
  state: 'open' | 'closed';
  draft: boolean;
  /** The author's login. */
  author: string;
  headRef: string;
  baseRef: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  merged_at: string | null;
}

export interface StubRepository {
  id: number;
  name: string;
  owner: StubAccount;
  description: string | null;
  visibility: 'public' | 'private' | 'internal';
  default_branch: string;
  language: string | null;
  archived: boolean;
  topics: string[];
  created_at: string;
  updated_at: string;
  pushed_at: string;
  pulls: StubPull[];
}

export interface StubTeam {
  id: number;
  organization: StubAccount;
  name: string;
  slug: string;
  description: string | null;
  privacy: 'closed' | 'secret';
  members_count: number;
  repos_count: number;
}

export interface StubPersona {
  id: number;
  login: string;
  name: string;
  /** What `GET /user/installations` lists. */
  installationIds: number[];
  /** By the organization's login. */
  memberships: Record<string, { state: 'active' | 'pending'; role: 'admin' | 'member' }>;
}

export type StubPersonaName = 'owner' | 'member' | 'outsider' | 'personalOwner';

export interface StubWorld {
  installations: StubInstallation[];
  repositories: StubRepository[];
  teams: StubTeam[];
  personas: Record<StubPersonaName, StubPersona>;
}

export interface StubRateLimit {
  limit: number;
  remaining: number;
  /** Epoch seconds. Once it passes, the whole limit is available again. */
  reset: number;
  /** The answer when nothing remains. */
  exhaustedStatus: 403 | 429;
  /** Seconds, or `null` to send no `retry-after`. */
  retryAfter: number | null;
}

export type StubFailure =
  | { kind: 'status'; status: number; message?: string; headers?: Record<string, string> }
  /** Waits, then answers as usual. */
  | { kind: 'slow'; delayMs: number }
  /** Waits until the rule is removed, then answers as usual. */
  | { kind: 'held' }
  /** Sends the headers at once and ends the body after the wait. */
  | { kind: 'slow-body'; delayMs: number }
  | { kind: 'redirect'; location: string; status?: number }
  /** Valid JSON of exactly `bytes`; `content-length` only when `declared`. */
  | { kind: 'large'; bytes: number; declared?: boolean }
  | { kind: 'broken-json' };

export interface StubFailureRule {
  method?: string;
  /** A string is the exact path; a RegExp also sees the query (`/pulls?page=2`). */
  path: string | RegExp;
  failure: StubFailure;
  /** How many requests fail. Omitted: all, until the rule is removed. */
  times?: number;
}

export interface StubRequest {
  method: string;
  path: string;
  /** Empty for the user flow, whose query and body carry a `code` or a `state`. */
  query: Record<string, string>;
  auth: 'none' | 'app' | 'installation' | 'user' | 'unknown';
}

export interface StubEvent {
  /** The value of `x-github-event`. */
  event: string;
  /** The exact text to sign and send. */
  body: string;
}

export interface StubBrowser {
  persona: StubPersonaName;
  /** Omitted: the first one that the persona reaches, or the organization's. */
  installationId?: number;
  /** `request`: a person who may only ask for the App, so there is no installation. */
  setupAction?: 'install' | 'request';
}

export interface GithubStubOptions {
  /** A fixed port on 127.0.0.1 (1 to 65535). Omitted: a random free port. */
  port?: number;
  /** The https address of the proxy in front. Omitted: `http://127.0.0.1:<port>`. */
  publicUrl?: string;
  /** Where the App sends the browser back. It can be set later. */
  callbackUrl?: string;
  /** PEM of an RSA key, when somebody else makes the key of the App. */
  privateKeyPem?: string;
  clientId?: string;
  clientSecret?: string;
  webhookSecret?: string;
}

export interface GithubStub {
  /** The base of both the API and the site. */
  readonly url: string;
  /** Where the stub itself listens: the proxy's upstream. */
  readonly localUrl: string;
  readonly appId: string;
  readonly appSlug: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly webhookSecret: string;
  /** PKCS#1 PEM, the format that GitHub gives, unless the options had another one. */
  readonly privateKeyPem: string;
  readonly world: StubWorld;
  /** The installation of the organization, and the one of the personal account. */
  readonly organization: StubInstallation;
  readonly personal: StubInstallation;
  /** Another organization with the App, which no persona reaches. */
  addOrganization: (login: string) => StubInstallation;
  addRepository: (
    owner: StubAccount,
    values?: Partial<Omit<StubRepository, 'owner'>>,
  ) => StubRepository;
  addPull: (repository: StubRepository, values?: Partial<StubPull>) => StubPull;
  addTeam: (
    organization: StubAccount,
    values?: Partial<Omit<StubTeam, 'organization'>>,
  ) => StubTeam;
  /** The old name then answers `301`, as in GitHub. */
  renameRepository: (repository: StubRepository, name: string) => void;
  /** Uninstalls the App: its tokens stop working. */
  removeInstallation: (id: number) => void;
  /** Every token given until now is refused with `401`. */
  revokeTokens: () => void;
  setCallbackUrl: (url: string) => void;
  /** Who is in front of the browser in the next installation. */
  setBrowser: (browser: StubBrowser) => void;
  setRateLimit: (installationId: number, values: Partial<StubRateLimit>) => void;
  /** Adds a failure, and gives the function that removes it. */
  fail: (rule: StubFailureRule) => () => void;
  /** The requests received, oldest first, without any secret. */
  readonly requests: readonly StubRequest[];
  countRequests: (method: string, path: string | RegExp) => number;
  clearRequests: () => void;
  signWebhook: (
    body: string,
    event: string,
    options?: { deliveryId?: string; secret?: string },
  ) => Record<string, string>;
  pullRequestEvent: (
    action: string,
    repository: StubRepository,
    pull: StubPull,
    extra?: Json,
  ) => StubEvent;
  repositoryEvent: (action: string, repository: StubRepository, extra?: Json) => StubEvent;
  teamEvent: (action: string, team: StubTeam, extra?: Json) => StubEvent;
  installationEvent: (action: string, installation: StubInstallation, extra?: Json) => StubEvent;
  close: () => Promise<void>;
}

const APP_ID = '900100';
const APP_SLUG = 'tayzu-stub';
const MAX_JWT_SECONDS = 600;
const TOKEN_MS = 60 * 60 * 1000;
const CODE_MS = 10 * 60 * 1000;
const DOCS = 'https://docs.github.com/rest';

const nowSeconds = (): number => Math.floor(Date.now() / 1000);
/** GitHub's times have no milliseconds. */
const isoTime = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const fakeSha = (seed: string): string => createHash('sha1').update(seed).digest('hex');
const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const fullName = (repo: StubRepository): string => `${repo.owner.login}/${repo.name}`;

function parsePublicUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.search !== '' || url.hash !== '' || url.username !== '') {
    throw new Error('GitHub stub: publicUrl must be a plain https URL.');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function parsePort(port: number): number {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('GitHub stub: port must be an integer between 1 and 65535.');
  }
  return port;
}

/** An answer that is not a success, thrown from anywhere in a handler. */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}
const notFound = (): HttpError => new HttpError(404, 'Not Found');
const badCredentials = (): HttpError => new HttpError(401, 'Bad credentials');

export async function startGithubStub(options: GithubStubOptions = {}): Promise<GithubStub> {
  const listenPort = options.port === undefined ? 0 : parsePort(options.port);
  const publicUrl = options.publicUrl === undefined ? undefined : parsePublicUrl(options.publicUrl);
  const publicPath = publicUrl === undefined ? '' : new URL(publicUrl).pathname.replace(/\/$/, '');
  const clientId = options.clientId ?? `stub-client-${randomBytes(4).toString('hex')}`;
  const clientSecret = options.clientSecret ?? randomBytes(20).toString('hex');
  const webhookSecret = options.webhookSecret ?? randomBytes(20).toString('hex');
  const privateKeyPem =
    options.privateKeyPem ??
    generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    }).privateKey;
  const publicKey = createPublicKey(privateKeyPem);

  let url = '';
  let callbackUrl = options.callbackUrl;
  let browser: StubBrowser = { persona: 'owner' };
  let sequence = 7000;
  const nextId = (): number => ++sequence;

  const installationTokens = new Map<string, { installationId: number; expiresAt: number }>();
  const userTokens = new Map<string, StubPersona>();
  const codes = new Map<string, { persona: StubPersona; expiresAt: number }>();
  const oldNames = new Map<string, StubRepository>();
  const rateLimits = new Map<string, StubRateLimit>();
  interface ActiveRule {
    readonly rule: StubFailureRule;
    left: number;
    /** Ends when the rule is removed. */
    readonly removed: Promise<void>;
  }
  const rules = new Set<ActiveRule>();
  const requests: StubRequest[] = [];
  const timers = new Set<NodeJS.Timeout>();

  // --- The world -----------------------------------------------------------

  const newInstallation = (account: StubAccount): StubInstallation => ({
    id: nextId(),
    account,
    permissions: { metadata: 'read', pull_requests: 'read', members: 'read' },
    selectedRepositoryIds: null,
    suspended_at: null,
  });
  const organization = newInstallation({
    id: nextId(),
    login: 'aurora-example',
    type: 'Organization',
  });
  const personalAccount: StubAccount = { id: nextId(), login: 'petra-example', type: 'User' };
  const personal = newInstallation(personalAccount);
  const persona = (login: string, values: Partial<StubPersona> = {}): StubPersona => ({
    id: nextId(),
    login,
    name: `Invented ${login}`,
    installationIds: [],
    memberships: {},
    ...values,
  });
  const world: StubWorld = {
    installations: [organization, personal],
    repositories: [],
    teams: [],
    personas: {
      owner: persona('olivia-example', {
        installationIds: [organization.id],
        memberships: { [organization.account.login]: { state: 'active', role: 'admin' } },
      }),
      member: persona('marco-example', {
        installationIds: [organization.id],
        memberships: { [organization.account.login]: { state: 'active', role: 'member' } },
      }),
      outsider: persona('nadia-example'),
      personalOwner: persona(personalAccount.login, {
        id: personalAccount.id,
        installationIds: [personal.id],
      }),
    },
  };

  const addRepository: GithubStub['addRepository'] = (owner, values = {}) => {
    const id = nextId();
    const time = isoTime(Date.now());
    const repository: StubRepository = {
      id,
      name: `repository-${String(id)}`,
      owner,
      description: 'An invented repository',
      visibility: 'private',
      default_branch: 'main',
      language: 'TypeScript',
      archived: false,
      topics: [],
      created_at: time,
      updated_at: time,
      pushed_at: time,
      pulls: [],
      ...values,
    };
    world.repositories.push(repository);
    return repository;
  };

  const addPull: GithubStub['addPull'] = (repository, values = {}) => {
    const number = Math.max(0, ...repository.pulls.map((pull) => pull.number)) + 1;
    const time = isoTime(Date.now());
    const closed = values.state === 'closed' ? (values.updated_at ?? time) : null;
    const pull: StubPull = {
      id: nextId(),
      number,
      title: `Invented change ${String(number)}`,
      state: 'open',
      draft: false,
      author: world.personas.member.login,
      headRef: `change-${String(number)}`,
      baseRef: repository.default_branch,
      created_at: time,
      updated_at: time,
      closed_at: closed,
      merged_at: null,
      ...values,
    };
    repository.pulls.push(pull);
    return pull;
  };

  const addTeam: GithubStub['addTeam'] = (account, values = {}) => {
    const id = nextId();
    const name = values.name ?? `Team ${String(id)}`;
    const team: StubTeam = {
      id,
      organization: account,
      name,
      slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      description: 'An invented team',
      privacy: 'closed',
      members_count: 1,
      repos_count: 0,
      ...values,
    };
    world.teams.push(team);
    return team;
  };

  // --- GitHub's shapes -----------------------------------------------------

  const accountJson = (account: { id: number; login: string; type?: string }): Json => ({
    login: account.login,
    id: account.id,
    node_id: `stub_A_${String(account.id)}`,
    avatar_url: `${url}/avatars/${String(account.id)}`,
    url: `${url}/users/${account.login}`,
    html_url: `${url}/${account.login}`,
    type: account.type ?? 'User',
    site_admin: false,
  });

  const organizationJson = (account: StubAccount): Json => ({
    login: account.login,
    id: account.id,
    node_id: `stub_O_${String(account.id)}`,
    url: `${url}/orgs/${account.login}`,
    avatar_url: `${url}/avatars/${String(account.id)}`,
    description: null,
  });

  const loginJson = (login: string): Json => {
    const known = Object.values(world.personas).find((one) => one.login === login);
    return accountJson({ login, id: known?.id ?? 1 });
  };

  const repositoryJson = (repo: StubRepository): Json => ({
    id: repo.id,
    node_id: `stub_R_${String(repo.id)}`,
    name: repo.name,
    full_name: fullName(repo),
    private: repo.visibility !== 'public',
    owner: accountJson(repo.owner),
    html_url: `${url}/${fullName(repo)}`,
    description: repo.description,
    fork: false,
    url: `${url}/repos/${fullName(repo)}`,
    created_at: repo.created_at,
    updated_at: repo.updated_at,
    pushed_at: repo.pushed_at,
    homepage: null,
    size: 1,
    stargazers_count: 0,
    watchers_count: 0,
    language: repo.language,
    forks_count: 0,
    archived: repo.archived,
    disabled: false,
    open_issues_count: repo.pulls.filter((pull) => pull.state === 'open').length,
    topics: repo.topics,
    visibility: repo.visibility,
    default_branch: repo.default_branch,
  });

  const pullJson = (repo: StubRepository, pull: StubPull): Json => {
    const branch = (ref: string): Json => ({
      label: `${repo.owner.login}:${ref}`,
      ref,
      sha: fakeSha(`${String(pull.id)}:${ref}`),
      user: accountJson(repo.owner),
      repo: repositoryJson(repo),
    });
    const api = `${url}/repos/${fullName(repo)}/pulls/${String(pull.number)}`;
    return {
      url: api,
      id: pull.id,
      node_id: `stub_PR_${String(pull.id)}`,
      html_url: `${url}/${fullName(repo)}/pull/${String(pull.number)}`,
      number: pull.number,
      state: pull.state,
      locked: false,
      title: pull.title,
      user: loginJson(pull.author),
      body: null,
      created_at: pull.created_at,
      updated_at: pull.updated_at,
      closed_at: pull.closed_at,
      merged_at: pull.merged_at,
      assignees: [],
      requested_reviewers: [],
      requested_teams: [],
      labels: [],
      milestone: null,
      draft: pull.draft,
      head: branch(pull.headRef),
      base: branch(pull.baseRef),
      author_association: 'MEMBER',
      auto_merge: null,
    };
  };

  /** What only the single pull request and the event have. */
  const fullPullJson = (repo: StubRepository, pull: StubPull): Json => ({
    ...pullJson(repo, pull),
    merged: pull.merged_at !== null,
    mergeable: null,
    merged_by: null,
    comments: 0,
    commits: 1,
    additions: 1,
    deletions: 0,
    changed_files: 1,
  });

  const teamJson = (team: StubTeam): Json => {
    const api = `${url}/organizations/${String(team.organization.id)}/team/${String(team.id)}`;
    return {
      id: team.id,
      node_id: `stub_T_${String(team.id)}`,
      name: team.name,
      slug: team.slug,
      description: team.description,
      privacy: team.privacy,
      notification_setting: 'notifications_enabled',
      permission: 'pull',
      url: api,
      html_url: `${url}/orgs/${team.organization.login}/teams/${team.slug}`,
      members_url: `${api}/members{/member}`,
      repositories_url: `${api}/repos`,
      parent: null,
    };
  };

  const installationJson = (one: StubInstallation): Json => ({
    id: one.id,
    account: accountJson(one.account),
    repository_selection: one.selectedRepositoryIds === null ? 'all' : 'selected',
    access_tokens_url: `${url}/app/installations/${String(one.id)}/access_tokens`,
    repositories_url: `${url}/installation/repositories`,
    html_url: `${url}/settings/installations/${String(one.id)}`,
    app_id: Number(APP_ID),
    app_slug: APP_SLUG,
    target_id: one.account.id,
    target_type: one.account.type,
    permissions: one.permissions,
    events: ['pull_request', 'repository', 'team'],
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    single_file_name: null,
    suspended_by: null,
    suspended_at: one.suspended_at,
  });

  // --- Who asks ------------------------------------------------------------

  const credential = (req: IncomingMessage): string =>
    /^(?:Bearer|token) (.+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';

  const authKind = (req: IncomingMessage): StubRequest['auth'] => {
    const value = credential(req);
    if (value === '') return req.headers.authorization === undefined ? 'none' : 'unknown';
    if (installationTokens.has(value)) return 'installation';
    if (userTokens.has(value)) return 'user';
    return value.split('.').length === 3 ? 'app' : 'unknown';
  };

  const decodePart = (part: string | undefined): Json => {
    try {
      const value: unknown = JSON.parse(Buffer.from(part ?? '', 'base64url').toString('utf8'));
      if (typeof value === 'object' && value !== null) return value as Json;
    } catch {
      // Falls through to the answer that GitHub gives.
    }
    throw new HttpError(401, 'A JSON web token could not be decoded');
  };

  const requireApp = (req: IncomingMessage): void => {
    const [head, payload, signature] = credential(req).split('.');
    const header = decodePart(head);
    const claims = decodePart(payload);
    const signed = createVerify('RSA-SHA256').update(`${head ?? ''}.${payload ?? ''}`);
    if (
      header['alg'] !== 'RS256' ||
      !signed.verify(publicKey, Buffer.from(signature ?? '', 'base64url'))
    ) {
      throw new HttpError(401, 'A JSON web token could not be decoded');
    }
    const { iss, iat, exp } = claims;
    if (String(iss) !== APP_ID && iss !== clientId) {
      throw new HttpError(401, "'Issuer' claim ('iss') must be the App");
    }
    if (!Number.isInteger(iat) || (iat as number) > nowSeconds()) {
      throw new HttpError(401, "'Issued at' claim ('iat') must be an Integer in the past");
    }
    if (!Number.isInteger(exp) || (exp as number) <= nowSeconds()) {
      throw new HttpError(401, "'Expiration time' claim ('exp') must be in the future");
    }
    if ((exp as number) > nowSeconds() + MAX_JWT_SECONDS) {
      throw new HttpError(401, "'Expiration time' claim ('exp') is too far in the future");
    }
  };

  const spend = (res: ServerResponse, key: string, who: string): void => {
    let bucket = rateLimits.get(key);
    if (bucket === undefined) {
      bucket = {
        limit: 5000,
        remaining: 5000,
        reset: nowSeconds() + 3600,
        exhaustedStatus: 403,
        retryAfter: 60,
      };
      rateLimits.set(key, bucket);
    }
    if (bucket.reset <= nowSeconds()) {
      bucket.remaining = bucket.limit;
      bucket.reset = nowSeconds() + 3600;
    }
    const exhausted = bucket.remaining <= 0;
    if (!exhausted) bucket.remaining -= 1;
    res.setHeader('x-ratelimit-limit', String(bucket.limit));
    res.setHeader('x-ratelimit-remaining', String(bucket.remaining));
    res.setHeader('x-ratelimit-used', String(bucket.limit - bucket.remaining));
    res.setHeader('x-ratelimit-reset', String(bucket.reset));
    res.setHeader('x-ratelimit-resource', 'core');
    if (exhausted) {
      throw new HttpError(
        bucket.exhaustedStatus,
        `API rate limit exceeded for ${who}.`,
        bucket.retryAfter === null ? {} : { 'retry-after': String(bucket.retryAfter) },
      );
    }
  };

  const requireInstallation = (
    req: IncomingMessage,
    res: ServerResponse,
    permission: string,
  ): StubInstallation => {
    const token = installationTokens.get(credential(req));
    const found = world.installations.find((one) => one.id === token?.installationId);
    if (token === undefined || token.expiresAt <= Date.now() || found === undefined) {
      throw badCredentials();
    }
    if (found.suspended_at !== null) {
      throw new HttpError(403, 'This installation has been suspended');
    }
    spend(res, `installation:${String(found.id)}`, `installation ID ${String(found.id)}`);
    if (found.permissions[permission] === undefined) {
      throw new HttpError(403, 'Resource not accessible by integration');
    }
    return found;
  };

  const requireUser = (req: IncomingMessage, res: ServerResponse): StubPersona => {
    const found = userTokens.get(credential(req));
    if (found === undefined) throw badCredentials();
    spend(res, `user:${String(found.id)}`, `user ID ${String(found.id)}`);
    return found;
  };

  const inInstallation = (one: StubInstallation, repo: StubRepository): boolean =>
    repo.owner.id === one.account.id &&
    (one.selectedRepositoryIds === null || one.selectedRepositoryIds.includes(repo.id));

  // --- Answers -------------------------------------------------------------

  const send = (
    res: ServerResponse,
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ): void => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
    res.end(JSON.stringify(body));
  };

  /** One page of `items`, and the `Link` header when there are more. */
  const paginate = <T>(res: ServerResponse, query: URLSearchParams, path: string, items: T[]) => {
    const positive = (name: string, fallback: number): number => {
      const value = Number(query.get(name));
      return Number.isInteger(value) && value > 0 ? value : fallback;
    };
    const perPage = Math.min(positive('per_page', 30), 100);
    const page = positive('page', 1);
    const last = Math.max(1, Math.ceil(items.length / perPage));
    const link = (target: number, rel: string): string => {
      const params = new URLSearchParams(query);
      params.set('page', String(target));
      return `<${url}${path}?${params.toString()}>; rel="${rel}"`;
    };
    const links: string[] = [];
    if (page > 1) links.push(link(page - 1, 'prev'));
    if (page < last) links.push(link(page + 1, 'next'), link(last, 'last'));
    if (page > 1) links.push(link(1, 'first'));
    if (links.length > 0) res.setHeader('link', links.join(', '));
    return items.slice((page - 1) * perPage, page * perPage);
  };

  const listPulls = (repo: StubRepository, query: URLSearchParams): StubPull[] => {
    const state = query.get('state') ?? 'open';
    const key = query.get('sort') === 'updated' ? 'updated_at' : 'created_at';
    const direction = query.get('direction') ?? (key === 'created_at' ? 'desc' : 'asc');
    const sign = direction === 'asc' ? 1 : -1;
    return repo.pulls
      .filter((pull) => state === 'all' || pull.state === state)
      .sort((a, b) => sign * (Date.parse(a[key]) - Date.parse(b[key]) || a.number - b.number));
  };

  const handleRepository = (
    req: IncomingMessage,
    res: ServerResponse,
    query: URLSearchParams,
    match: RegExpExecArray,
  ): void => {
    const [, owner = '', name = '', id, pulls, number] = match;
    const one = requireInstallation(req, res, pulls === undefined ? 'metadata' : 'pull_requests');
    const wanted = `${owner}/${name}`;
    const repo = world.repositories.find((candidate) =>
      id === undefined ? sameName(fullName(candidate), wanted) : candidate.id === Number(id),
    );
    const visible = (candidate: StubRepository): boolean =>
      candidate.visibility === 'public' || inInstallation(one, candidate);
    if (repo === undefined) {
      const renamed = oldNames.get(wanted.toLowerCase());
      if (renamed === undefined || !world.repositories.includes(renamed) || !visible(renamed)) {
        throw notFound();
      }
      const search = query.size === 0 ? '' : `?${query.toString()}`;
      const rest = `${pulls ?? ''}${number === undefined ? '' : `/${number}`}`;
      const location = `${url}/repositories/${String(renamed.id)}${rest}${search}`;
      send(res, 301, { message: 'Moved Permanently', url: location }, { location });
      return;
    }
    if (!visible(repo)) throw notFound();
    if (pulls === undefined) {
      send(res, 200, repositoryJson(repo));
      return;
    }
    if (number === undefined) {
      const path = `/repositories/${String(repo.id)}/pulls`;
      const page = paginate(res, query, path, listPulls(repo, query));
      send(
        res,
        200,
        page.map((pull) => pullJson(repo, pull)),
      );
      return;
    }
    const pull = repo.pulls.find((candidate) => candidate.number === Number(number));
    if (pull === undefined) throw notFound();
    send(res, 200, fullPullJson(repo, pull));
  };

  const handleTeams = (
    req: IncomingMessage,
    res: ServerResponse,
    query: URLSearchParams,
    isOrganization: (account: StubAccount) => boolean,
  ): void => {
    const { account } = requireInstallation(req, res, 'members');
    if (account.type !== 'Organization' || !isOrganization(account)) throw notFound();
    const teams = world.teams.filter((team) => team.organization.id === account.id);
    const page = paginate(res, query, `/organizations/${String(account.id)}/teams`, teams);
    send(res, 200, page.map(teamJson));
  };

  const handleTeam = (
    req: IncomingMessage,
    res: ServerResponse,
    organizationId: number,
    teamId: number,
  ): void => {
    const { account } = requireInstallation(req, res, 'members');
    const team = world.teams.find(
      (one) => one.id === teamId && one.organization.id === organizationId,
    );
    if (team === undefined || account.id !== organizationId) throw notFound();
    send(res, 200, {
      ...teamJson(team),
      members_count: team.members_count,
      repos_count: team.repos_count,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      organization: { ...organizationJson(account), type: 'Organization' },
    });
  };

  const handleInstall = (res: ServerResponse, query: URLSearchParams): void => {
    if (callbackUrl === undefined) throw new HttpError(500, 'GitHub stub: no callbackUrl');
    const person = world.personas[browser.persona];
    const code = randomBytes(10).toString('hex');
    codes.set(code, { persona: person, expiresAt: Date.now() + CODE_MS });
    const target = new URL(callbackUrl);
    const setupAction = browser.setupAction ?? 'install';
    target.searchParams.set('code', code);
    if (setupAction === 'install') {
      const id = browser.installationId ?? person.installationIds[0] ?? organization.id;
      target.searchParams.set('installation_id', String(id));
    }
    target.searchParams.set('setup_action', setupAction);
    const state = query.get('state');
    if (state !== null) target.searchParams.set('state', state);
    res.writeHead(302, { location: target.toString() });
    res.end();
  };

  const handleExchange = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const form =
      req.headers['content-type']?.includes('json') === true
        ? new URLSearchParams(JSON.parse(text) as Record<string, string>)
        : new URLSearchParams(text);
    const answer = (body: Record<string, string>): void => {
      if (req.headers.accept?.includes('application/json') === true) {
        send(res, 200, body);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' });
      res.end(new URLSearchParams(body).toString());
    };
    if (form.get('client_id') !== clientId || form.get('client_secret') !== clientSecret) {
      answer({
        error: 'incorrect_client_credentials',
        error_description: 'The client_id and/or client_secret passed are incorrect.',
      });
      return;
    }
    const code = form.get('code') ?? '';
    const issued = codes.get(code);
    codes.delete(code); // works once
    if (issued === undefined || issued.expiresAt <= Date.now()) {
      answer({
        error: 'bad_verification_code',
        error_description: 'The code passed is incorrect or expired.',
      });
      return;
    }
    const token = `stub-user-${randomBytes(20).toString('hex')}`;
    userTokens.set(token, issued.persona);
    answer({ access_token: token, scope: '', token_type: 'bearer' });
  };

  const handleMembership = (req: IncomingMessage, res: ServerResponse, login: string): void => {
    const person = requireUser(req, res);
    const one = world.installations.find((candidate) => sameName(candidate.account.login, login));
    const membership = Object.entries(person.memberships).find(([key]) =>
      sameName(key, login),
    )?.[1];
    if (one === undefined || membership === undefined) throw notFound();
    if (one.permissions['members'] === undefined) {
      throw new HttpError(403, 'Resource not accessible by integration');
    }
    send(res, 200, {
      url: `${url}/orgs/${one.account.login}/memberships/${person.login}`,
      state: membership.state,
      role: membership.role,
      organization_url: `${url}/orgs/${one.account.login}`,
      organization: organizationJson(one.account),
      user: accountJson(person),
    });
  };

  const handleApp = (
    req: IncomingMessage,
    res: ServerResponse,
    id: number,
    wantsToken: boolean,
  ): void => {
    requireApp(req);
    const one = world.installations.find((candidate) => candidate.id === id);
    if (one === undefined) throw notFound();
    if (!wantsToken) {
      send(res, 200, installationJson(one));
      return;
    }
    if (one.suspended_at !== null) {
      throw new HttpError(403, 'This installation has been suspended');
    }
    const token = `stub-installation-${randomBytes(20).toString('hex')}`;
    const expiresAt = Date.now() + TOKEN_MS;
    installationTokens.set(token, { installationId: id, expiresAt });
    send(res, 201, {
      token,
      expires_at: isoTime(expiresAt),
      permissions: one.permissions,
      repository_selection: one.selectedRepositoryIds === null ? 'all' : 'selected',
    });
  };

  const route = async (
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    query: URLSearchParams,
  ): Promise<void> => {
    const key = `${req.method ?? ''} ${path}`;
    let match: RegExpExecArray | null;

    if (key === 'POST /login/oauth/access_token') {
      await handleExchange(req, res);
      return;
    }
    if (key === `GET /apps/${APP_SLUG}/installations/new`) {
      handleInstall(res, query);
      return;
    }
    if ((match = /^POST \/app\/installations\/(\d+)\/access_tokens$/.exec(key)) !== null) {
      handleApp(req, res, Number(match[1]), true);
      return;
    }
    if ((match = /^GET \/app\/installations\/(\d+)$/.exec(key)) !== null) {
      handleApp(req, res, Number(match[1]), false);
      return;
    }
    if (key === 'GET /installation/repositories') {
      const one = requireInstallation(req, res, 'metadata');
      const all = world.repositories.filter((repo) => inInstallation(one, repo));
      const page = paginate(res, query, path, all);
      send(res, 200, {
        total_count: all.length,
        repository_selection: one.selectedRepositoryIds === null ? 'all' : 'selected',
        repositories: page.map(repositoryJson),
      });
      return;
    }
    match =
      /^GET \/(?:repos\/([^/]+)\/([^/]+)|repositories\/(\d+))(?:(\/pulls)(?:\/(\d+))?)?$/.exec(key);
    if (match !== null) {
      handleRepository(req, res, query, match);
      return;
    }
    if ((match = /^GET \/orgs\/([^/]+)\/teams$/.exec(key)) !== null) {
      const login = match[1] ?? '';
      handleTeams(req, res, query, (account) => sameName(account.login, login));
      return;
    }
    if ((match = /^GET \/organizations\/(\d+)\/teams$/.exec(key)) !== null) {
      const id = Number(match[1]);
      handleTeams(req, res, query, (account) => account.id === id);
      return;
    }
    if ((match = /^GET \/organizations\/(\d+)\/team\/(\d+)$/.exec(key)) !== null) {
      handleTeam(req, res, Number(match[1]), Number(match[2]));
      return;
    }
    if (key === 'GET /user') {
      const person = requireUser(req, res);
      send(res, 200, { ...accountJson(person), name: person.name, email: null });
      return;
    }
    if ((match = /^GET \/users\/([^/]+)$/.exec(key)) !== null) {
      requireInstallation(req, res, 'metadata');
      const login = match[1] ?? '';
      const accounts = [
        ...world.installations.map((one) => one.account),
        ...Object.values(world.personas),
      ];
      const account = accounts.find((one) => sameName(one.login, login));
      if (account === undefined) throw notFound();
      send(res, 200, accountJson(account));
      return;
    }
    if (key === 'GET /user/installations') {
      const person = requireUser(req, res);
      const all = world.installations.filter((one) => person.installationIds.includes(one.id));
      const page = paginate(res, query, path, all);
      send(res, 200, { total_count: all.length, installations: page.map(installationJson) });
      return;
    }
    if ((match = /^GET \/user\/memberships\/orgs\/([^/]+)$/.exec(key)) !== null) {
      handleMembership(req, res, match[1] ?? '');
      return;
    }
    throw notFound();
  };

  // --- Failures ------------------------------------------------------------

  const matches = (wanted: string | RegExp, path: string, search: string): boolean =>
    typeof wanted === 'string' ? wanted === path : path.concat(search).search(wanted) !== -1;

  const wait = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        resolve();
      }, ms);
      timers.add(timer);
    });

  const sendLarge = async (res: ServerResponse, bytes: number, declared: boolean) => {
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      ...(declared ? { 'content-length': String(bytes) } : {}),
    });
    res.write('"');
    for (let left = bytes - 2; left > 0 && !res.destroyed; left -= 65536) {
      if (!res.write('x'.repeat(Math.min(left, 65536)))) {
        await new Promise<void>((resolve) => {
          const done = (): void => {
            res.off('drain', done);
            res.off('close', done);
            resolve();
          };
          res.on('drain', done);
          res.on('close', done);
        });
      }
    }
    res.end('"');
  };

  /** True when the failure already answered. */
  const applyFailure = async (
    res: ServerResponse,
    { rule: { failure }, removed }: ActiveRule,
  ): Promise<boolean> => {
    switch (failure.kind) {
      case 'held':
        await removed;
        return false;
      case 'status':
        throw new HttpError(failure.status, failure.message ?? 'Stub failure', failure.headers);
      case 'slow':
        await wait(failure.delayMs);
        return false;
      case 'slow-body':
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.write('[');
        await wait(failure.delayMs);
        res.end(']');
        return true;
      case 'redirect':
        res.writeHead(failure.status ?? 302, { location: failure.location });
        res.end();
        return true;
      case 'large':
        await sendLarge(res, failure.bytes, failure.declared ?? false);
        return true;
      case 'broken-json':
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end('{"id": 1, "name": ');
        return true;
    }
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path =
      publicPath !== '' && parsed.pathname.startsWith(`${publicPath}/`)
        ? parsed.pathname.slice(publicPath.length)
        : parsed.pathname;
    const method = req.method ?? '';
    const isUserFlow = /^\/(?:apps|login)\//.test(path);
    requests.push({
      method,
      path,
      query: isUserFlow ? {} : Object.fromEntries(parsed.searchParams),
      auth: authKind(req),
    });
    const active = [...rules].find(
      ({ rule }) =>
        (rule.method === undefined || rule.method === method) &&
        matches(rule.path, path, parsed.search),
    );
    if (active !== undefined) {
      active.left -= 1;
      if (active.left <= 0) rules.delete(active);
      if (await applyFailure(res, active)) return;
    }
    await route(req, res, path, parsed.searchParams);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const known =
        error instanceof HttpError ? error : new HttpError(500, `GitHub stub: ${String(error)}`);
      const body = {
        message: known.message,
        documentation_url: DOCS,
        status: String(known.status),
      };
      send(res, known.status, body, known.headers);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenPort, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const localUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  url = publicUrl ?? localUrl;

  // --- Webhooks ------------------------------------------------------------

  /** What every event of an App has. */
  const eventBase = (account: StubAccount): Json => {
    const one = world.installations.find((candidate) => candidate.account.id === account.id);
    return {
      ...(account.type === 'Organization' ? { organization: organizationJson(account) } : {}),
      sender: accountJson(world.personas.owner),
      ...(one === undefined
        ? {}
        : { installation: { id: one.id, node_id: `stub_I_${String(one.id)}` } }),
    };
  };

  return {
    url,
    localUrl,
    appId: APP_ID,
    appSlug: APP_SLUG,
    clientId,
    clientSecret,
    webhookSecret,
    privateKeyPem,
    world,
    organization,
    personal,
    addOrganization: (login) => {
      const added = newInstallation({ id: nextId(), login, type: 'Organization' });
      world.installations.push(added);
      return added;
    },
    addRepository,
    addPull,
    addTeam,
    renameRepository: (repository, name) => {
      oldNames.set(fullName(repository).toLowerCase(), repository);
      repository.name = name;
    },
    removeInstallation: (id) => {
      world.installations = world.installations.filter((one) => one.id !== id);
    },
    revokeTokens: () => {
      installationTokens.clear();
      userTokens.clear();
    },
    setCallbackUrl: (next) => {
      callbackUrl = next;
    },
    setBrowser: (next) => {
      browser = next;
    },
    setRateLimit: (installationId, values) => {
      const key = `installation:${String(installationId)}`;
      rateLimits.set(key, {
        limit: 5000,
        remaining: 5000,
        reset: nowSeconds() + 3600,
        exhaustedStatus: 403,
        retryAfter: 60,
        ...rateLimits.get(key),
        ...values,
      });
    },
    fail: (rule) => {
      let endHold = (): void => undefined;
      const removed = new Promise<void>((resolve) => {
        endHold = resolve;
      });
      const entry: ActiveRule = { rule, left: rule.times ?? Infinity, removed };
      rules.add(entry);
      return () => {
        rules.delete(entry);
        endHold();
      };
    },
    requests,
    countRequests: (method, path) =>
      requests.filter((one) => {
        const query = new URLSearchParams(one.query).toString();
        return one.method === method && matches(path, one.path, query === '' ? '' : `?${query}`);
      }).length,
    clearRequests: () => {
      requests.length = 0;
    },
    signWebhook: (body, event, { deliveryId = randomUUID(), secret = webhookSecret } = {}) => ({
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': deliveryId,
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    }),
    pullRequestEvent: (action, repository, pull, extra = {}) => ({
      event: 'pull_request',
      body: JSON.stringify({
        action,
        number: pull.number,
        pull_request: fullPullJson(repository, pull),
        repository: repositoryJson(repository),
        ...eventBase(repository.owner),
        ...extra,
      }),
    }),
    repositoryEvent: (action, repository, extra = {}) => ({
      event: 'repository',
      body: JSON.stringify({
        action,
        repository: repositoryJson(repository),
        ...eventBase(repository.owner),
        ...extra,
      }),
    }),
    teamEvent: (action, team, extra = {}) => ({
      event: 'team',
      body: JSON.stringify({
        action,
        team: teamJson(team),
        ...eventBase(team.organization),
        ...extra,
      }),
    }),
    installationEvent: (action, installation, extra = {}) => ({
      event: 'installation',
      body: JSON.stringify({
        action,
        installation: installationJson(installation),
        repositories: world.repositories
          .filter((repo) => inInstallation(installation, repo))
          .map((repo) => ({
            id: repo.id,
            node_id: `stub_R_${String(repo.id)}`,
            name: repo.name,
            full_name: fullName(repo),
            private: repo.visibility !== 'public',
          })),
        sender: accountJson(world.personas.owner),
        ...extra,
      }),
    }),
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const timer of timers) clearTimeout(timer);
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      }),
  };
}

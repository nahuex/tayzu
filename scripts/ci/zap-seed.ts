/**
 * CI seed for the OWASP ZAP baseline job (task 15.1, design D16, resolved
 * decision Q30). Creates one organization and its first admin through
 * `apps/api/scripts/bootstrap-admin.ts`, signs in over HTTP against the
 * already-running `apps/api` (started by the workflow with `main.ts`) and
 * writes the session cookie header ZAP replays (`ZAP_AUTH_HEADER`). It never
 * prints the one-time password, the secret or the cookie.
 */
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { generateTemporaryPassword } from '../../packages/auth/src/identity/temporary-password.js';

type Env = Readonly<Record<string, string | undefined>>;

export interface ZapSeedConfig {
  databaseUrl: string;
  /** `BETTER_AUTH_SECRETS` (048 D4), forwarded unparsed to `bootstrap-admin`. */
  betterAuthSecrets: string;
  /** http(s) origin of the running API, without a trailing slash. */
  baseUrl: string;
  /** The browser origin the seed claims, one of ALLOWED_ORIGINS; defaults to the target's. */
  origin: string;
  organizationName: string;
  organizationSlug: string;
  adminName: string;
  adminEmail: string;
  /** Seed mode only (the moved bootstrap CLI, task 4.6b): the `tayzu_auth` URL. */
  authDatabaseUrl: string;
  cerbosAddress: string;
  allowedOrigins: string;
  /** The operator's opaque id (Resolved decision Q116): the catalog id pattern, never an email. */
  operatorId: string;
}

const OPERATOR_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

/** Fails closed naming the variable only, never its value. */
function required(env: Env, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`${name} is not set: zap-seed needs it to run.`);
  }
  return value;
}

function withDefault(env: Env, name: string, fallback: string): string {
  const value = env[name];
  return value === undefined || value.trim() === '' ? fallback : value;
}

function parseTargetUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('ZAP_TARGET_URL is malformed (an http or https URL is required).');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('ZAP_TARGET_URL is malformed (an http or https URL is required).');
  }
  return raw.trim().replace(/\/+$/, '');
}

/**
 * `refresh` (the default) only renews tokens, so the variables of the
 * bootstrap CLI are required in `seed` mode only.
 */
export function parseZapSeedConfig(
  env: Env,
  options: { readonly mode?: 'seed' | 'refresh' } = {},
): ZapSeedConfig {
  const seed = options.mode === 'seed';
  const operatorId = seed ? required(env, 'TAYZU_OPERATOR_ID') : '';
  if (seed && !OPERATOR_ID_PATTERN.test(operatorId)) {
    throw new Error('TAYZU_OPERATOR_ID is malformed (1 to 128 of A-Z a-z 0-9 _ . : -).');
  }
  return {
    authDatabaseUrl: seed ? required(env, 'AUTH_DATABASE_URL') : '',
    cerbosAddress: seed ? required(env, 'CERBOS_ADDRESS') : '',
    allowedOrigins: seed ? required(env, 'ALLOWED_ORIGINS') : '',
    operatorId,
    databaseUrl: required(env, 'DATABASE_URL'),
    betterAuthSecrets: required(env, 'BETTER_AUTH_SECRETS'),
    baseUrl: parseTargetUrl(required(env, 'ZAP_TARGET_URL')),
    origin: new URL(withDefault(env, 'ZAP_SEED_ORIGIN', required(env, 'ZAP_TARGET_URL'))).origin,
    organizationName: withDefault(env, 'ZAP_SEED_ORGANIZATION_NAME', 'ZAP Scan Organization'),
    organizationSlug: withDefault(env, 'ZAP_SEED_ORGANIZATION_SLUG', 'zap-scan'),
    adminName: withDefault(env, 'ZAP_SEED_ADMIN_NAME', 'ZAP Scan Admin'),
    adminEmail: withDefault(env, 'ZAP_SEED_ADMIN_EMAIL', 'zap-admin@example.test'),
  };
}

/** Keeps each `name=value` pair of the Set-Cookie values and drops attributes. */
export function buildZapAuthHeader(setCookie: readonly string[]): {
  name: 'Cookie';
  value: string;
} {
  const pairs = setCookie
    .map((entry) => (entry.split(';')[0] ?? '').trim())
    .filter((pair) => pair.includes('='));
  if (pairs.length === 0) {
    throw new Error('Sign-in returned no session cookie.');
  }
  return { name: 'Cookie', value: pairs.join('; ') };
}

export async function signInForSessionCookie(params: {
  baseUrl: string;
  email: string;
  password: string;
  fetch: typeof fetch;
  /** Defaults to the origin of `baseUrl`. */
  origin?: string;
}): Promise<string> {
  // Node's fetch sends `Sec-Fetch-Mode`, so Better Auth's form CSRF check
  // requires a trusted `Origin`, exactly as for a same-origin browser request.
  const response = await params.fetch(`${params.baseUrl}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: params.origin ?? new URL(params.baseUrl).origin,
    },
    body: JSON.stringify({ email: params.email, password: params.password }),
  });
  if (!response.ok) {
    const code = await readErrorCode(response);
    throw new Error(
      `Sign-in failed with status ${String(response.status)}${code === undefined ? '' : ` (${code})`}.`,
    );
  }
  return buildZapAuthHeader(response.headers.getSetCookie()).value;
}

/**
 * Better Auth's stable error code (for example `EMAIL_NOT_VERIFIED`), so a
 * failed seed names its cause. Only an upper-case identifier is kept: never
 * a message, never anything echoed from the request.
 */
async function readErrorCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { code?: unknown } | null;
    const code = body?.code;
    return typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Appends `ZAP_AUTH_HEADER=Cookie: ...` (and a masking directive) to the
 * file GitHub Actions exposes as `GITHUB_ENV`, or `ZAP_ENV_FILE` when set.
 */
function publishHeader(env: Env, cookie: string): void {
  const file = env['ZAP_ENV_FILE'] ?? env['GITHUB_ENV'];
  if (file === undefined || file === '') {
    throw new Error('GITHUB_ENV or ZAP_ENV_FILE is required to hand the header to ZAP.');
  }
  process.stdout.write(`::add-mask::${cookie}\n`);
  appendFileSync(file, `ZAP_AUTH_HEADER=Cookie\nZAP_AUTH_HEADER_VALUE=${cookie}\n`);
}

/**
 * Runs `apps/api/scripts/bootstrap-admin.ts` through `@tayzu/api` as the operator would (it
 * resolves its own workspace dependencies) and reads the one-time password
 * from its output. The output is never echoed.
 */
function bootstrapFirstAdmin(config: ZapSeedConfig): string {
  const script = fileURLToPath(
    new URL('../../apps/api/scripts/bootstrap-admin.ts', import.meta.url),
  );
  const output = execFileSync('pnpm', ['--filter', '@tayzu/api', 'exec', 'tsx', script], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env,
      DATABASE_URL: config.databaseUrl,
      AUTH_DATABASE_URL: config.authDatabaseUrl,
      CERBOS_ADDRESS: config.cerbosAddress,
      ALLOWED_ORIGINS: config.allowedOrigins,
      TAYZU_OPERATOR_ID: config.operatorId,
      BETTER_AUTH_SECRETS: config.betterAuthSecrets,
      BOOTSTRAP_ORGANIZATION_NAME: config.organizationName,
      BOOTSTRAP_ORGANIZATION_SLUG: config.organizationSlug,
      BOOTSTRAP_ADMIN_NAME: config.adminName,
      BOOTSTRAP_ADMIN_EMAIL: config.adminEmail,
    },
  });
  const password = /temporary password and change it immediately: (\S+)/.exec(output)?.[1];
  if (password === undefined) {
    throw new Error('The seed organization already exists: use a fresh database.');
  }
  return password;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_STEP_SECONDS = 30;

function decodeBase32(encoded: string): Buffer {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of encoded.replace(/=+$/, '').toUpperCase()) {
    const value = BASE32_ALPHABET.indexOf(char);
    if (value === -1) {
      throw new Error('The TOTP secret is not base32.');
    }
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s), as an authenticator app computes it. */
export function totpCode(base32Secret: string, unixSeconds: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(unixSeconds / TOTP_STEP_SECONDS)));
  const digest = createHmac('sha1', decodeBase32(base32Secret)).update(counter).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return (binary % 1_000_000).toString().padStart(6, '0');
}

interface SeedClient {
  readonly baseUrl: string;
  readonly origin: string;
  readonly fetch: typeof fetch;
}

/** A same-origin JSON POST to a Better Auth route; fails naming only the status and code. */
async function postAuth(
  client: SeedClient,
  path: string,
  body: unknown,
  cookie: string | undefined,
): Promise<Response> {
  const response = await client.fetch(`${client.baseUrl}/api/auth${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: client.origin,
      ...(cookie === undefined ? {} : { cookie }),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const code = await readErrorCode(response);
    throw new Error(
      `${path} failed with status ${String(response.status)}${code === undefined ? '' : ` (${code})`}.`,
    );
  }
  return response;
}

function cookiesOf(response: Response, previous: string): string {
  const set = response.headers.getSetCookie();
  return set.length === 0 ? previous : buildZapAuthHeader(set).value;
}

async function waitForNextTotpStep(): Promise<number> {
  const now = Date.now() / 1000;
  const next = (Math.floor(now / TOTP_STEP_SECONDS) + 1) * TOTP_STEP_SECONDS;
  await new Promise((resolve) => setTimeout(resolve, (next - now) * 1000 + 250));
  return Date.now() / 1000;
}

/**
 * Enrolls a TOTP factor over HTTP exactly as the user would: signs in with the
 * temporary password, replaces it (until then the session reaches only
 * `/change-password`, 043 task 13.5) and enables and verifies TOTP. Returns
 * the new password and the factor's secret; neither is ever printed.
 */
async function enrollTotp(
  client: SeedClient,
  credentials: { readonly email: string; readonly password: string },
): Promise<{ readonly password: string; readonly secret: string }> {
  const temporarySession = await signInForSessionCookie({ ...client, ...credentials });
  // The new password satisfies the password policy.
  const password = generateTemporaryPassword();
  const changed = await postAuth(
    client,
    '/change-password',
    { currentPassword: credentials.password, newPassword: password },
    temporarySession,
  );
  const enrollment = cookiesOf(changed, temporarySession);
  const enabled = await postAuth(client, '/two-factor/enable', { password }, enrollment);
  const { totpURI } = (await enabled.json()) as { totpURI?: unknown };
  const secret = typeof totpURI === 'string' ? new URL(totpURI).searchParams.get('secret') : null;
  if (secret === null) {
    throw new Error('/two-factor/enable returned no TOTP secret.');
  }
  await postAuth(
    client,
    '/two-factor/verify-totp',
    { code: totpCode(secret, Date.now() / 1000) },
    cookiesOf(enabled, enrollment),
  );
  return { password, secret };
}

/**
 * Task 24.9 (design Q56, Q43): an organization admin without MFA only gets a
 * session limited to MFA enrollment, so the scan would see nothing but
 * `AUTH_STEP_UP_REQUIRED`. The seed enrolls a TOTP factor over HTTP, as the
 * admin would, then signs in again with it and returns that fresh MFA
 * session's cookie.
 */
export async function mfaSessionCookie(
  client: SeedClient,
  credentials: { readonly email: string; readonly password: string },
): Promise<{ readonly cookie: string; readonly secret: string }> {
  const { password, secret } = await enrollTotp(client, credentials);

  const challenge = await postAuth(
    client,
    '/sign-in/email',
    { email: credentials.email, password },
    undefined,
  );
  // A fresh time step, so the sign-in code is never the enrollment code.
  const now = await waitForNextTotpStep();
  const verified = await postAuth(
    client,
    '/two-factor/verify-totp',
    { code: totpCode(secret, now) },
    cookiesOf(challenge, ''),
  );
  return { cookie: cookiesOf(verified, ''), secret };
}

/** Fails the seed unless the cookie really reaches the catalog, as the scan will. */
async function assertCatalogReachable(client: SeedClient, cookie: string): Promise<void> {
  const response = await client.fetch(`${client.baseUrl}/v1/blueprints`, {
    headers: { cookie },
  });
  if (response.status !== 200) {
    const code = await readErrorCode(response);
    throw new Error(
      `The seeded session cannot read /v1/blueprints: status ${String(response.status)}${code === undefined ? '' : ` (${code})`}.`,
    );
  }
}

/**
 * ZAP's OpenAPI import fills each path parameter with its own name
 * (`{blueprint}` becomes `blueprint`), so the seed creates, through the real
 * API as the seeded admin, the blueprint and the entity those names address.
 * Without them every generated request would answer 404 and the scan could
 * never reach an operation that succeeds (`002` VCDM M18). Idempotent: a 409
 * means the resource already exists.
 */
const ZAP_BLUEPRINT = 'blueprint';
const ZAP_ENTITY = 'entity';

/** One request to the API as the seeded admin. A 409 is for the caller; any other refusal fails. */
async function requestApi(
  client: SeedClient,
  cookie: string,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
): Promise<Response> {
  const response = await client.fetch(`${client.baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-csrf-token': 'orpc', cookie },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!response.ok && response.status !== 409) {
    const code = await readErrorCode(response);
    throw new Error(
      `${path} failed with status ${String(response.status)}${code === undefined ? '' : ` (${code})`}.`,
    );
  }
  return response;
}

async function seedPlaceholderResources(client: SeedClient, cookie: string): Promise<void> {
  await requestApi(client, cookie, 'POST', '/v1/blueprints', {
    identifier: ZAP_BLUEPRINT,
    title: { en: 'ZAP blueprint' },
    schema: { properties: { note: { type: 'string', title: { en: 'Note' } } } },
  });
  await requestApi(client, cookie, 'POST', `/v1/blueprints/${ZAP_BLUEPRINT}/entities`, {
    identifier: ZAP_ENTITY,
    title: 'ZAP entity',
    spec: { properties: { note: 'seed' } },
  });
}

const ZAP_VIEW_NAME = 'ZAP view';
const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * 047 design SEC12: a layout, a shared view and an appearance, so the scan reaches the
 * customization routes with something to answer. Returns the id of the view, which the
 * server chooses. Idempotent: a 409 means the resource already exists.
 */
export async function seedCustomization(client: SeedClient, cookie: string): Promise<string> {
  const columns = [
    { id: 'identifier', hidden: false },
    { id: 'property:note', hidden: false },
  ];
  await requestApi(client, cookie, 'PUT', `/v1/blueprints/${ZAP_BLUEPRINT}/layout`, {
    layout: { table: { columns } },
  });
  await requestApi(client, cookie, 'PUT', '/v1/appearance', {
    displayName: 'ZAP organization',
    banner: { text: { en: 'ZAP announcement' }, level: 'info' },
  });

  const viewsPath = `/v1/blueprints/${ZAP_BLUEPRINT}/views`;
  const created = await requestApi(client, cookie, 'POST', viewsPath, {
    visibility: 'shared',
    name: ZAP_VIEW_NAME,
    config: { formatVersion: 1, columns },
  });
  const id =
    created.status === 409
      ? await findSharedViewId(client, cookie, viewsPath)
      : ((await created.json()) as { id?: unknown } | null)?.id;
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
    throw new Error(`${viewsPath} returned no usable view id.`);
  }
  return id;
}

/** The names of the shared views of a blueprint are unique, so at most one matches. */
async function findSharedViewId(
  client: SeedClient,
  cookie: string,
  viewsPath: string,
): Promise<unknown> {
  const response = await requestApi(client, cookie, 'GET', viewsPath);
  const list = (await response.json()) as {
    items?: readonly { id?: unknown; name?: unknown; visibility?: unknown }[];
  } | null;
  return list?.items?.find(
    ({ name, visibility }) => name === ZAP_VIEW_NAME && visibility === 'shared',
  )?.id;
}

/** The DAST target user (046 design D13, N17): a second, non-admin human of the organization. */
const ZAP_TARGET_EMAIL = 'zap-target@example.test';
const ZAP_TARGET_NAME = 'ZAP Scan Target';
/** A user id as the env file may carry it: never blank, never a line break. */
const USER_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** The seeded target user; its temporary password only ever reaches `enrollAndDisableTargetUser`. */
export interface TargetUser {
  readonly userId: string;
  readonly email: string;
  readonly temporaryPassword: string;
}

/**
 * Creates the target user through the real API as the seeded admin, so the
 * identity scan's `{user}` operations hit it and never the scanning admin.
 * Returns its id, its email and the temporary password the creation answered
 * (046 Q112), which is never printed.
 */
export async function seedTargetUser(
  client: SeedClient,
  cookie: string,
  adminEmail: string,
): Promise<TargetUser> {
  if (adminEmail.trim().toLowerCase() === ZAP_TARGET_EMAIL) {
    throw new Error('The seed admin email must differ from the DAST target user email.');
  }
  const response = await client.fetch(`${client.baseUrl}/v1/users`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': 'orpc', cookie },
    body: JSON.stringify({ email: ZAP_TARGET_EMAIL, name: ZAP_TARGET_NAME, role: 'member' }),
  });
  if (!response.ok) {
    const code = await readErrorCode(response);
    throw new Error(
      `/v1/users failed with status ${String(response.status)}${code === undefined ? '' : ` (${code})`}.`,
    );
  }
  let answer: { userId?: unknown; temporaryPassword?: unknown } | null;
  try {
    answer = (await response.json()) as { userId?: unknown; temporaryPassword?: unknown } | null;
  } catch {
    answer = null;
  }
  const userId = answer?.userId;
  if (typeof userId !== 'string' || !USER_ID_PATTERN.test(userId)) {
    throw new Error('/v1/users returned no usable user id.');
  }
  const temporaryPassword = answer?.temporaryPassword;
  if (typeof temporaryPassword !== 'string' || temporaryPassword.trim() === '') {
    throw new Error('/v1/users returned no usable temporary password.');
  }
  return { userId, email: ZAP_TARGET_EMAIL, temporaryPassword };
}

/**
 * 046 Q112: makes the target a user every identity operation can act on. It
 * enrolls TOTP as the target (the admin's path), so `mfa/reset` has a factor
 * to reset, and only then disables it as the admin, so the scan's
 * `{"status":"Active"}` is an `admin_enable` from `Disabled` (spec `043`).
 * A target that could not be enrolled is never disabled.
 */
export async function enrollAndDisableTargetUser(
  client: SeedClient,
  adminCookie: string,
  target: TargetUser,
): Promise<void> {
  await enrollTotp(client, { email: target.email, password: target.temporaryPassword });
  const path = `/v1/users/${encodeURIComponent(target.userId)}/status`;
  const response = await client.fetch(`${client.baseUrl}${path}`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      'x-csrf-token': 'orpc',
      cookie: adminCookie,
    },
    body: JSON.stringify({ status: 'Disabled' }),
  });
  if (!response.ok) {
    const code = await readErrorCode(response);
    throw new Error(
      `Disabling the DAST target user failed with status ${String(response.status)}${code === undefined ? '' : ` (${code})`}.`,
    );
  }
}

/** Appends `ZAP_TARGET_USER_ID=<id>` to `ZAP_ENV_FILE`, else `GITHUB_ENV`, for `dast.sh`. */
export function publishTargetUser(env: Env, userId: string): void {
  if (!USER_ID_PATTERN.test(userId)) {
    throw new Error('The DAST target user id is malformed.');
  }
  publishTarget(env, 'ZAP_TARGET_USER_ID', userId);
}

/** Appends `ZAP_TARGET_VIEW_ID=<id>` to the same file (047 design SEC12). */
export function publishTargetView(env: Env, viewId: string): void {
  if (!UUID_PATTERN.test(viewId)) {
    throw new Error('The DAST target view id is malformed.');
  }
  publishTarget(env, 'ZAP_TARGET_VIEW_ID', viewId);
}

function publishTarget(env: Env, name: string, id: string): void {
  const file = env['ZAP_ENV_FILE'] ?? env['GITHUB_ENV'];
  if (file === undefined || file === '') {
    throw new Error(`GITHUB_ENV or ZAP_ENV_FILE is required to hand ${name} to ZAP.`);
  }
  appendFileSync(file, `${name}=${id}\n`);
}

/**
 * Task 28.3 (design Q82): the TOTP secret of the throwaway seed admin is kept
 * in the stack's private state directory (mode 0700, deleted with the stack),
 * so `--refresh` can renew the step-up marker right before the API scan.
 */
function secretFile(env: Env): string {
  return required(env, 'ZAP_TOTP_SECRET_FILE');
}

async function main(): Promise<void> {
  const config = parseZapSeedConfig(process.env, { mode: 'seed' });
  const client: SeedClient = { baseUrl: config.baseUrl, origin: config.origin, fetch };
  const { cookie, secret } = await mfaSessionCookie(client, {
    email: config.adminEmail,
    password: bootstrapFirstAdmin(config),
  });
  await assertCatalogReachable(client, cookie);
  await seedPlaceholderResources(client, cookie);
  const viewId = await seedCustomization(client, cookie);
  const target = await seedTargetUser(client, cookie, config.adminEmail);
  await enrollAndDisableTargetUser(client, cookie, target);
  writeFileSync(secretFile(process.env), secret, { mode: 0o600 });
  publishHeader(process.env, cookie);
  publishTargetUser(process.env, target.userId);
  publishTargetView(process.env, viewId);
  console.log(
    'ZAP session seeded (MFA-enrolled admin, catalog reachable, placeholder blueprint and entity, its customization, enrolled and disabled DAST target user).',
  );
}

/** Renews the seeded session's MFA step-up marker (a fresh TOTP verification). */
async function refresh(): Promise<void> {
  const config = parseZapSeedConfig(process.env);
  const client: SeedClient = { baseUrl: config.baseUrl, origin: config.origin, fetch };
  const cookie = required(process.env, 'ZAP_AUTH_HEADER_VALUE');
  const secret = readFileSync(secretFile(process.env), 'utf8').trim();
  const now = await waitForNextTotpStep();
  await postAuth(client, '/two-factor/verify-totp', { code: totpCode(secret, now) }, cookie);
  console.log('ZAP session step-up renewed.');
}

const isDirectlyExecuted =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectlyExecuted) {
  await (process.argv.includes('--refresh') ? refresh() : main());
}

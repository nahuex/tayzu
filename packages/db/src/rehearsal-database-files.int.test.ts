/**
 * Integration test for task 3.5 of 049-sandbox-rehearsal-and-first-release (design D11, Q28).
 *
 * Spec `platform-deployment`, Scenario "A migrator without superuser applies every migration":
 * - WHEN the database is prepared with the committed role files and no superuser is used
 * - THEN the migration role applies every migration to the empty database, and the runtime
 *   roles exist before the first apply that creates the API
 *
 * Both files run through the real `psql`, as in the operator path. Roles belong to the whole
 * cluster and other tests use the runtime roles at the same time, so:
 * - `database-admin.sql` runs as a random administrator without superuser, with a random
 *   database and migrator name (its psql variables). The migrations then only grant objects
 *   of that database to the shared roles, which needs no right over the roles themselves.
 * - `database-roles.sql` has fixed names, so a copy runs with each name replaced by a random
 *   one. The random migrator has no right over the shared roles in any case.
 *
 * Task 3.6 (Q29): the files take verifiers from `scripts/rehearsal/scram-verifier.mjs`, so
 * `psql` never holds a password it could send. Each role then signs in with the clear one.
 *
 * The migrations run through `runMigrationCommand(pool)`, as in `run-migrations.int.test.ts`:
 * the test cluster has no TLS, which `createPool` requires.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client, escapeIdentifier, escapeLiteral, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getTestDatabase } from './harness.js';
import { RUNTIME_DATABASE_ROLES } from './index.js';
import { runMigrationCommand } from './run-migrations.js';

const repoFile = (path: string): string =>
  fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const ADMIN_FILE = repoFile('scripts/rehearsal/database-admin.sql');
const ROLES_FILE = repoFile('scripts/rehearsal/database-roles.sql');
const VERIFIER_SCRIPT = repoFile('scripts/rehearsal/scram-verifier.mjs');
const MIGRATIONS_DIR = repoFile('packages/db/migrations');

const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
const ADMIN = `rehearsal_admin_${suffix}`;
/** One database and migrator per case: the full grants, no schema grant, no password. */
const names = (kind: string) => ({
  database: `rehearsal_${kind}_${suffix}`,
  migrator: `rehearsal_${kind}_migrator_${suffix}`,
});
const GRANTED = names('granted');
const UNGRANTED = names('ungranted');
const REFUSED = names('refused');

const copyOf = (role: string): string => role.replace(/^tayzu/, `rehearsal_${suffix}`);
const envOf = (role: string): string => `${role.toUpperCase()}_VERIFIER`;
/** A quote in the value proves that the files quote it. */
const newPassword = (): string => `it's-${randomUUID()}`;

const adminPassword = newPassword();
const migratorPassword = newPassword();
const rolePasswords = new Map(RUNTIME_DATABASE_ROLES.map((role) => [role, newPassword()]));

/** The verifier of a password, from the committed script, as the operator's shell gets it. */
function verifierOf(password: string): Promise<string> {
  expect(existsSync(VERIFIER_SCRIPT), 'scripts/rehearsal/scram-verifier.mjs exists').toBe(true);
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [VERIFIER_SCRIPT, 'TAYZU_TEST_PASSWORD'],
      { env: { TAYZU_TEST_PASSWORD: password }, timeout: 30_000 },
      (error, stdout) => {
        if (error) reject(new Error('scram-verifier.mjs failed'));
        else resolve(stdout.trimEnd());
      },
    );
  });
}

const migratorEnv = async (): Promise<Record<string, string>> => ({
  TAYZU_MIGRATOR_VERIFIER: await verifierOf(migratorPassword),
});
const roleEnv = async (): Promise<Record<string, string>> =>
  Object.fromEntries(
    await Promise.all(
      [...rolePasswords].map(
        async ([role, password]) => [envOf(role), await verifierOf(password)] as const,
      ),
    ),
  );

/** What a file must refuse; PostgreSQL takes a malformed verifier for a password in clear. */
const CANARY = randomUUID();
const KEY = Buffer.alloc(32, 1).toString('base64');
const SALT = Buffer.alloc(16, 1).toString('base64');
const WRONG_VALUES: readonly (readonly [string, string | undefined])[] = [
  ['missing', undefined],
  ['empty', ''],
  ['a password', CANARY],
];
const MALFORMED_VALUES: readonly (readonly [string, string])[] = [
  ['an MD5 hash', `md5${CANARY.replaceAll('-', '')}`],
  ['a verifier without its keys', `SCRAM-SHA-256$4096:${SALT}$${CANARY}`],
  ['a verifier without its iterations', `SCRAM-SHA-256$${SALT}$${KEY}:${KEY}${CANARY}`],
  ['a verifier after other text', `${CANARY} SCRAM-SHA-256$4096:${SALT}$${KEY}:${KEY}`],
  ['a verifier before other text', `SCRAM-SHA-256$4096:${SALT}$${KEY}:${KEY} ${CANARY}`],
  ['a verifier before another line', `SCRAM-SHA-256$4096:${SALT}$${KEY}:${KEY}\n${CANARY}`],
];
const withValue = (
  env: Readonly<Record<string, string>>,
  variable: string,
  value: string | undefined,
): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(env).filter(([name]) => name !== variable)),
  ...(value === undefined ? {} : { [variable]: value }),
});

interface Login {
  readonly user: string;
  readonly password: string;
  readonly database?: string;
}

function server() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  return {
    host: url.hostname,
    port: Number(url.port || '5432'),
    database: decodeURIComponent(url.pathname.slice(1)),
  };
}

async function withClient<T>(
  config: Login | { readonly connectionString: string | undefined },
  use: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client('user' in config ? { ...server(), ...config } : config);
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

const asHarness = <T>(use: (client: Client) => Promise<T>): Promise<T> =>
  withClient({ connectionString: process.env.DATABASE_URL }, use);
const asAdmin = <T>(use: (client: Client) => Promise<T>, database?: string): Promise<T> =>
  withClient(
    { user: ADMIN, password: adminPassword, ...(database === undefined ? {} : { database }) },
    use,
  );

interface PsqlResult {
  readonly ok: boolean;
  readonly output: string;
}

/** Runs `psql` with only the given secrets in its environment, and none in its arguments. */
function psql(
  args: readonly string[],
  login?: Login,
  secrets: Readonly<Record<string, string>> = {},
): Promise<PsqlResult> {
  const { host, port, database } = server();
  const env = {
    PATH: process.env.PATH,
    ...(login === undefined
      ? {}
      : {
          PGHOST: host,
          PGPORT: String(port),
          PGUSER: login.user,
          PGPASSWORD: login.password,
          PGDATABASE: login.database ?? database,
        }),
    ...secrets,
  };
  return new Promise((resolve, reject) => {
    execFile('psql', ['-X', '-w', ...args], { env, timeout: 30_000 }, (error, stdout, stderr) => {
      if (error?.code === 'ENOENT') {
        reject(
          new Error(
            'psql is not on the PATH. This test runs the committed SQL files with it: install the PostgreSQL client (postgresql-client).',
          ),
        );
        return;
      }
      resolve({ ok: error === null, output: `${stdout}\n${stderr}` });
    });
  });
}

const runAdminFile = (
  { database, migrator }: { readonly database: string; readonly migrator: string },
  secrets: Readonly<Record<string, string>>,
): Promise<PsqlResult> => {
  expect(existsSync(ADMIN_FILE), 'scripts/rehearsal/database-admin.sql exists').toBe(true);
  return psql(
    ['-v', `database=${database}`, '-v', `migrator=${migrator}`, '-f', ADMIN_FILE],
    { user: ADMIN, password: adminPassword },
    secrets,
  );
};

/** Runs a copy of the role file with random role names, as the migrator of `GRANTED`. */
async function runRoleFile(secrets: Readonly<Record<string, string>>): Promise<PsqlResult> {
  expect(existsSync(ROLES_FILE), 'scripts/rehearsal/database-roles.sql exists').toBe(true);
  const shared = new RegExp(`\\b(?:${RUNTIME_DATABASE_ROLES.join('|')})\\b`, 'g');
  const text = readFileSync(ROLES_FILE, 'utf8').replace(shared, copyOf);
  const directory = await mkdtemp(join(tmpdir(), 'tayzu-rehearsal-'));
  try {
    const file = join(directory, 'database-roles.sql');
    await writeFile(file, text);
    return await psql(
      ['-f', file],
      { user: GRANTED.migrator, password: migratorPassword, database: GRANTED.database },
      secrets,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function migrate(target: typeof GRANTED): Promise<void> {
  const pool = new Pool({
    ...server(),
    user: target.migrator,
    password: migratorPassword,
    database: target.database,
    max: 1,
  });
  try {
    await runMigrationCommand(pool);
  } finally {
    await pool.end();
  }
}

/** The error of `promise` and its causes, outermost first. */
async function errorChain(promise: Promise<unknown>): Promise<Error[]> {
  const chain: Error[] = [];
  try {
    await promise;
  } catch (error) {
    let current: unknown = error;
    while (current instanceof Error) {
      chain.push(current);
      current = current.cause;
    }
  }
  return chain;
}

function expectNoPassword(output: string): void {
  for (const password of [adminPassword, migratorPassword, ...rolePasswords.values()]) {
    // A boolean, so that a failure prints no value. The UUID survives any quoting.
    expect(output.includes(password.slice(5)), 'psql prints a password').toBe(false);
  }
  for (const value of [CANARY, CANARY.replaceAll('-', '')]) {
    expect(output.includes(value), 'psql prints a refused value').toBe(false);
  }
}

const existingRoles = (roles: readonly string[]): Promise<string[]> =>
  asHarness(async (client) => {
    const { rows } = await client.query<{ rolname: string }>(
      'select rolname from pg_roles where rolname = any($1::text[]) order by 1',
      [[...roles]],
    );
    return rows.map(({ rolname }) => rolname);
  });

beforeAll(async () => {
  await psql(['--version']);
  // The shared runtime roles exist from here on, so the migrations only grant to them.
  await getTestDatabase();
  await asHarness((client) =>
    client.query(
      `create role ${escapeIdentifier(ADMIN)} login createrole createdb nosuperuser password ${escapeLiteral(adminPassword)}`,
    ),
  );
});

afterAll(async () => {
  const failures: unknown[] = [];
  const attempt = async (step: () => Promise<unknown>): Promise<void> => {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  };
  if ((await existingRoles([ADMIN])).length === 0) return;
  for (const { database } of [GRANTED, UNGRANTED, REFUSED]) {
    await attempt(() =>
      asAdmin((client) => client.query(`drop database if exists ${escapeIdentifier(database)}`)),
    );
  }
  // The roles a migrator created go before it, and the administrator goes last.
  for (const role of [
    ...RUNTIME_DATABASE_ROLES.map(copyOf),
    ...[GRANTED, UNGRANTED, REFUSED].map(({ migrator }) => migrator),
    ADMIN,
  ]) {
    await attempt(() =>
      asHarness((client) => client.query(`drop role if exists ${escapeIdentifier(role)}`)),
    );
  }
  if (failures.length > 0) throw new AggregateError(failures, 'the cleanup left something behind');
});

describe('A migrator without superuser applies every migration (049 D11)', () => {
  it('A migrator without superuser applies every migration', async () => {
    // GIVEN an administrator without superuser that runs the committed admin file.
    const prepared = await runAdminFile(GRANTED, await migratorEnv());
    expect(prepared.ok, prepared.output).toBe(true);
    expectNoPassword(prepared.output);
    const { rows: roles } = await asHarness((client) =>
      client.query(
        `select rolname, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin, rolreplication, rolbypassrls
           from pg_roles where rolname = any($1::text[]) order by rolname`,
        [[ADMIN, GRANTED.migrator]],
      ),
    );
    const flags = { rolsuper: false, rolreplication: false, rolbypassrls: false };
    expect(roles).toEqual([
      { rolname: ADMIN, ...flags, rolcreatedb: true, rolcreaterole: true, rolcanlogin: true },
      {
        rolname: GRANTED.migrator,
        ...flags,
        rolcreatedb: false,
        rolcreaterole: true,
        rolcanlogin: true,
      },
    ]);

    // WHEN the migrator migrates the empty database, THEN every migration applies.
    await migrate(GRANTED);
    const files = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql'));
    const migrator = { user: GRANTED.migrator, password: migratorPassword };
    const { journal, usage } = await withClient(
      { ...migrator, database: GRANTED.database },
      async (client) => ({
        journal: await client.query('select hash from drizzle.__drizzle_migrations'),
        usage: await client.query<{ grantee: string }>(
          `select a.grantee::regrole::text as grantee
             from pg_namespace n, aclexplode(n.nspacl) a
            where n.nspname = 'public' and a.privilege_type = 'USAGE'
              and a.grantor::regrole::text = current_user`,
        ),
      }),
    );
    expect(files.length).toBeGreaterThan(0);
    expect(journal.rows).toHaveLength(files.length);
    // Without the grant option, PostgreSQL only warns and grants nothing.
    expect(usage.rows.map(({ grantee }) => grantee)).toContain('tayzu_app');
  });

  it('fails with a permission error without the grant on the schema public (B7)', async () => {
    const prepared = await runAdminFile(UNGRANTED, await migratorEnv());
    expect(prepared.ok, prepared.output).toBe(true);
    await asAdmin(
      (client) =>
        client.query(
          `revoke all on schema public from ${escapeIdentifier(UNGRANTED.migrator)} cascade`,
        ),
      UNGRANTED.database,
    );

    const chain = await errorChain(migrate(UNGRANTED));

    expect(chain.map((error) => error.message)).toContain('permission denied for schema public');
    expect(chain.some((error) => 'code' in error && error.code === '42501')).toBe(true);
  });

  it.each([...WRONG_VALUES, ...MALFORMED_VALUES])(
    'the admin file changes nothing when the verifier is %s',
    async (_state, value) => {
      const result = await runAdminFile(REFUSED, withValue({}, 'TAYZU_MIGRATOR_VERIFIER', value));

      expect(result.ok).toBe(false);
      expect(result.output).toContain('TAYZU_MIGRATOR_VERIFIER');
      expectNoPassword(result.output);
      expect(await existingRoles([REFUSED.migrator])).toEqual([]);
      const { rows } = await asHarness((client) =>
        client.query('select 1 from pg_database where datname = $1', [REFUSED.database]),
      );
      expect(rows).toEqual([]);
    },
  );
});

describe('The migrator creates the runtime roles with their verifiers (049 D11, Q29)', () => {
  const copies = RUNTIME_DATABASE_ROLES.map(copyOf);

  it.each([
    ...RUNTIME_DATABASE_ROLES.flatMap((role) =>
      WRONG_VALUES.map(([state, value]) => [envOf(role), state, value] as const),
    ),
    ...MALFORMED_VALUES.map(([state, value]) => ['TAYZU_APP_VERIFIER', state, value] as const),
  ])('creates no role when %s is %s', async (variable, _state, value) => {
    const secrets = withValue(await roleEnv(), variable, value);

    const result = await runRoleFile(secrets);

    expect(result.ok).toBe(false);
    expect(result.output).toContain(variable);
    expectNoPassword(result.output);
    expect(await existingRoles(copies)).toEqual([]);
  });

  it('The server never receives a password in clear: each role signs in with the password of its verifier only', async () => {
    const result = await runRoleFile(await roleEnv());

    expect(result.ok, result.output).toBe(true);
    expectNoPassword(result.output);
    expect(await existingRoles(copies)).toEqual([...copies].sort());
    for (const [role, password] of rolePasswords) {
      const user = copyOf(role);
      const { rows } = await withClient({ user, password }, (client) =>
        client.query('select current_user::text as name'),
      );
      expect(rows).toEqual([{ name: user }]);
      const [refusal] = await errorChain(
        withClient({ user, password: migratorPassword }, () => Promise.resolve()),
      );
      expect(refusal, `${role} with another password`).toMatchObject({ code: '28P01' });
    }
  });
});

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { RUNTIME_DATABASE_ROLES } from './index.js';

/**
 * Drift test for `RUNTIME_DATABASE_ROLES` (change 048, task 12.1a; design D1).
 * A unit test: it reads the migration SQL files, it never connects.
 *
 * Task 12.1a: "`RUNTIME_DATABASE_ROLES` cannot drift from the roles the
 * migrations create (design D1). Verify:
 * `packages/db/src/runtime-database-roles.test.ts` reads the migrations under
 * `packages/db/migrations/` and asserts that every role they create with
 * `LOGIN`, other than `tayzu_migrator`, is in `RUNTIME_DATABASE_ROLES`; it
 * fails for `tayzu_purge_warning` (created by `0017`) until the constant gains
 * it."
 *
 * D1: "`assertMigrationRole(pool)` runs `select current_user` and refuses when
 * it is in `RUNTIME_DATABASE_ROLES`, a constant exported by `@tayzu/db`:
 * `tayzu_app`, `tayzu_auth`, `tayzu_purge`, `tayzu_deletion_admin` and
 * `tayzu_purge_warning` (D14). [...] The list is hand-kept, so a drift test
 * (task 12.1a) asserts that every role the migrations under
 * `packages/db/migrations/` create with `LOGIN`, other than `tayzu_migrator`,
 * is in it: a future job role cannot migrate by being forgotten."
 *
 * Only the forward migrations (`migrations/*.sql`) are read, never the down
 * scripts under `migrations/down/`.
 */

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

/** The migration role: created with `LOGIN` by `0006`, never a runtime role. */
const MIGRATION_ROLE = 'tayzu_migrator';

interface CreatedRole {
  readonly name: string;
  readonly login: boolean;
  readonly file: string;
}

/** Removes `--` line comments and `/* *\/` block comments. */
function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

/**
 * Finds every `CREATE ROLE` / `CREATE USER` statement in `sql`, including the
 * ones inside `DO $$ ... $$` blocks, and reports whether each creates a login
 * role. Identifiers may be quoted (`"Name"`, case kept) or unquoted (folded to
 * lower case); keywords are case-insensitive; options may come in any order,
 * with or without `WITH`. `CREATE USER` implies `LOGIN` unless `NOLOGIN` is
 * given; `CREATE ROLE` implies `NOLOGIN` unless `LOGIN` is given.
 */
function parseCreatedRoles(sql: string, file: string): CreatedRole[] {
  const roles: CreatedRole[] = [];
  const statement =
    /\bCREATE\s+(ROLE|USER)\s+(?:"((?:[^"]|"")+)"|([A-Za-z_][A-Za-z0-9_$]*))([^;]*)/gi;
  for (const match of stripComments(sql).matchAll(statement)) {
    const kind = (match[1] ?? '').toUpperCase();
    const quoted = match[2];
    const unquoted = match[3];
    const name = quoted !== undefined ? quoted.replace(/""/g, '"') : (unquoted ?? '').toLowerCase();
    // Drop string literals (a password, for example) before reading options.
    const options = (match[4] ?? '').replace(/'(?:[^']|'')*'/g, "''");
    const hasLogin = /(?<![A-Za-z0-9_$])LOGIN(?![A-Za-z0-9_$])/i.test(options);
    const hasNoLogin = /(?<![A-Za-z0-9_$])NOLOGIN(?![A-Za-z0-9_$])/i.test(options);
    const login = kind === 'USER' ? !hasNoLogin : hasLogin;
    roles.push({ name, login, file });
  }
  return roles;
}

function readForwardMigrations(): { file: string; sql: string }[] {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .filter((entry) => !entry.name.endsWith('.down.sql'))
    .map((entry) => entry.name)
    .sort()
    .map((file) => ({ file, sql: readFileSync(join(MIGRATIONS_DIR, file), 'utf8') }));
}

function migrationCreatedRoles(): CreatedRole[] {
  return readForwardMigrations().flatMap(({ file, sql }) => parseCreatedRoles(sql, file));
}

function uniqueSorted(names: readonly string[]): string[] {
  return [...new Set(names)].sort();
}

describe('parseCreatedRoles (the drift test parser)', () => {
  it('reads unquoted, quoted and mixed-case names, and options in any order', () => {
    const sql = [
      'create role lower_one login;',
      'CREATE ROLE Mixed_Case NOSUPERUSER LOGIN NOCREATEDB;',
      'CREATE ROLE "Quoted""Name" WITH NOINHERIT LOGIN;',
      "DO $$ BEGIN IF true THEN CREATE ROLE in_do_block LOGIN PASSWORD 'x'; END IF; END $$;",
    ].join('\n');

    expect(parseCreatedRoles(sql, 'synthetic.sql')).toEqual([
      { name: 'lower_one', login: true, file: 'synthetic.sql' },
      { name: 'mixed_case', login: true, file: 'synthetic.sql' },
      { name: 'Quoted"Name', login: true, file: 'synthetic.sql' },
      { name: 'in_do_block', login: true, file: 'synthetic.sql' },
    ]);
  });

  it('does not count NOLOGIN roles, roles without LOGIN, or commented-out statements', () => {
    const sql = [
      'CREATE ROLE group_role NOLOGIN;',
      'CREATE ROLE default_role;',
      "CREATE ROLE password_role PASSWORD 'login';",
      'CREATE USER user_nologin NOLOGIN;',
      '-- CREATE ROLE commented_out LOGIN;',
      '/* CREATE ROLE block_commented LOGIN; */',
      'CREATE USER implicit_login;',
    ].join('\n');

    const roles = parseCreatedRoles(sql, 'synthetic.sql');

    expect(roles.filter((role) => role.login).map((role) => role.name)).toEqual(['implicit_login']);
    expect(roles.map((role) => role.name)).not.toContain('commented_out');
    expect(roles.map((role) => role.name)).not.toContain('block_commented');
  });
});

describe('RUNTIME_DATABASE_ROLES drift (048 task 12.1a, design D1)', () => {
  it('parses the forward migrations and finds the known login roles, so the drift check is not vacuous', () => {
    const files = readForwardMigrations().map(({ file }) => file);
    expect(files).toContain('0003_auth_role_grants.sql');
    expect(files).toContain('0006_catalog_role_grants.sql');
    expect(files).toContain('0013_tenant_deletion_grants.sql');
    expect(files).toContain('0017_tenant_deletion_warning.sql');
    expect(files).toContain('0018_rate_limit_prune_role.sql');
    expect(files).toContain('0021_integrations.sql');
    expect(files).toContain('0022_workflows.sql');
    expect(files.some((file) => file.endsWith('.down.sql'))).toBe(false);

    const login = migrationCreatedRoles().filter((role) => role.login);
    const byName = new Map(login.map((role) => [role.name, role.file]));

    expect(byName.get('tayzu_auth')).toBe('0003_auth_role_grants.sql');
    expect(byName.get('tayzu_migrator')).toBe('0006_catalog_role_grants.sql');
    expect(byName.get('tayzu_app')).toBe('0006_catalog_role_grants.sql');
    expect(byName.get('tayzu_purge')).toBe('0013_tenant_deletion_grants.sql');
    expect(byName.get('tayzu_deletion_admin')).toBe('0013_tenant_deletion_grants.sql');
    expect(byName.get('tayzu_purge_warning')).toBe('0017_tenant_deletion_warning.sql');
    expect(byName.get('tayzu_rate_limit_prune')).toBe('0018_rate_limit_prune_role.sql');
    expect(byName.get('tayzu_integrations')).toBe('0021_integrations.sql');
    expect(byName.get('tayzu_workflows')).toBe('0022_workflows.sql');
  });

  it('every role the migrations create with LOGIN, other than tayzu_migrator, is in RUNTIME_DATABASE_ROLES', () => {
    const expected = uniqueSorted(
      migrationCreatedRoles()
        .filter((role) => role.login && role.name !== MIGRATION_ROLE)
        .map((role) => role.name),
    );
    expect(expected.length).toBeGreaterThan(0);

    const missing = expected.filter((name) => !RUNTIME_DATABASE_ROLES.includes(name));

    expect(missing).toEqual([]);
  });

  it('tayzu_migrator, the migration role, is not in RUNTIME_DATABASE_ROLES', () => {
    expect(RUNTIME_DATABASE_ROLES).not.toContain(MIGRATION_ROLE);
  });

  it('every entry of RUNTIME_DATABASE_ROLES is a login role some migration creates', () => {
    const created = new Set(
      migrationCreatedRoles()
        .filter((role) => role.login)
        .map((role) => role.name),
    );

    const unknown = RUNTIME_DATABASE_ROLES.filter((name) => !created.has(name));

    expect(unknown).toEqual([]);
  });
});

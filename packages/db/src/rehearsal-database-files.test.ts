/**
 * Unit test for task 3.5 of 049-sandbox-rehearsal-and-first-release (design D11, Q28):
 * "The role file matches the migrations". It reads text only and never connects; the
 * integration test next to it runs both files with `psql`.
 *
 * D11: "`database-roles.sql`, run by `tayzu_migrator`: creates the six runtime roles with
 * exactly the attributes the migrations give them, and sets their passwords from
 * environment variables of the operator's shell, never from an argument. [...] The names
 * are fixed in the files and the passwords never are. Tests keep the role list and the
 * attributes equal to those of the migrations". `database-admin.sql` creates the database
 * and the migration role and "grants it `CREATE` on the database and `USAGE` (with the
 * grant option) and `CREATE` on the schema `public`. Nothing else."
 *
 * PostgreSQL logs a failed statement with its text, so roles are created first, and a
 * verifier appears only in the `ALTER ROLE` that sets it.
 *
 * Task 3.6 (Q29), "The server never receives a password in clear": both files take SCRAM
 * verifiers (`TAYZU_*_VERIFIER`), which `scram-verifier.mjs` computes in the operator's shell
 * with `node:crypto` only.
 */
import { spawnSync } from 'node:child_process';
import { createHash, createHmac, pbkdf2Sync, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { RUNTIME_DATABASE_ROLES } from './index.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));
const REHEARSAL_DIR = fileURLToPath(new URL('../../../scripts/rehearsal', import.meta.url));

const MIGRATOR = 'tayzu_migrator';

/** The attributes `CREATE ROLE` gives when it names none. */
const DEFAULTS: Readonly<Record<string, boolean>> = {
  SUPERUSER: false,
  CREATEDB: false,
  CREATEROLE: false,
  REPLICATION: false,
  BYPASSRLS: false,
  LOGIN: false,
  INHERIT: true,
};
/** Both files state these, granted or denied, instead of relying on the defaults. */
const STATED = ['SUPERUSER', 'CREATEDB', 'CREATEROLE', 'REPLICATION', 'BYPASSRLS'];

interface CreatedRole {
  readonly name: string;
  readonly index: number;
  readonly words: readonly string[];
}

const withoutComments = (sql: string): string => sql.replace(/^\s*--.*$/gm, '');

function createdRoles(sql: string): CreatedRole[] {
  return [...sql.matchAll(/\bCREATE\s+ROLE\s+(\S+?)(?:\s+WITH)?((?:\s+[^\s;]+)*)\s*;/gi)].map(
    (m) => ({
      name: m[1] ?? '',
      index: m.index,
      words: (m[2] ?? '').trim().toUpperCase().split(/\s+/),
    }),
  );
}

/** The effective attributes, for example `LOGIN INHERIT`; an unknown word is kept as it is. */
function attributes({ words }: CreatedRole): string {
  const effective: Record<string, boolean> = { ...DEFAULTS };
  const unknown: string[] = [];
  for (const word of words) {
    const name = word in DEFAULTS ? word : word.replace(/^NO/, '');
    if (name in DEFAULTS) effective[name] = name === word;
    else unknown.push(word);
  }
  const granted = Object.keys(effective).filter((name) => effective[name] === true);
  return [...granted, ...unknown].join(' ');
}

const unstated = ({ words }: CreatedRole): string[] =>
  STATED.filter((name) => !words.includes(name) && !words.includes(`NO${name}`));

/** Every role the forward migrations create, the migration role aside. */
function migrationRoles(): Map<string, string> {
  const roles = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .flatMap((file) =>
      createdRoles(withoutComments(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))),
    );
  return new Map(roles.filter((r) => r.name !== MIGRATOR).map((r) => [r.name, attributes(r)]));
}

/** What both files share: the stop on error and how each role gets its password. */
function commonProblems(text: string, roles: ReadonlyMap<string, string>): string[] {
  const sql = withoutComments(text);
  const problems: string[] = [];
  const created = createdRoles(sql);
  const firstChange = sql.search(/\bCREATE\s+(?:ROLE|DATABASE)\b/i);
  const lastRole = Math.max(...created.map((r) => r.index));

  const stop = sql.search(/^\s*\\set\s+ON_ERROR_STOP\s+(?:on|1|true)\s*$/im);
  if (stop === -1 || stop > firstChange) problems.push('ON_ERROR_STOP is not set first');

  const variables = [...sql.matchAll(/^\s*\\getenv\s+(\w+)\s+(\w+)\s*$/gm)].map((m) => ({
    name: m[1] ?? '',
    env: m[2] ?? '',
    index: m.index,
  }));
  for (const [role, env] of roles) {
    const own = variables.filter((v) => v.env === env);
    if (own.length !== 1) problems.push(`${role} does not read ${env} once`);
    if (own.some((v) => v.index > firstChange)) problems.push(`${env} is read after a change`);
    const sets = [
      ...sql.matchAll(/\bALTER\s+ROLE\s+(\S+)\s+(?:WITH\s+)?PASSWORD\s+:'(\w+)'\s*;/gi),
    ].filter((m) => m[1] === role);
    if (sets.length !== 1 || sets[0]?.[2] !== own[0]?.name) {
      problems.push(`${role} does not get the password of ${env} once`);
    }
    if (sets.some((m) => m.index < lastRole)) {
      problems.push(`${role} gets its password before every role exists`);
    }
  }
  const known = [...roles.values()];
  for (const v of variables) if (!known.includes(v.env)) problems.push(`unknown ${v.env}`);

  if (/\bTAYZU_\w+_PASSWORD\b/.test(text)) problems.push('it names a password variable');

  // A password is a psql variable, never a literal, and appears only where it is set. The one
  // exception is a `SELECT ... \gset` that checks for an empty value: it cannot fail.
  if (/\b(?:CREATE|ALTER)\s+(?:ROLE|USER)\b[^;]*\bPASSWORD\s+(?!:'\w+'\s*;)/i.test(sql)) {
    problems.push('a literal password');
  }
  for (const { name } of variables) {
    if (new RegExp(String.raw`\\set\s+${name}\s+(?!''\s*$)\S`, 'm').test(sql)) {
      problems.push(`a literal value for ${name}`);
    }
    for (const use of sql.matchAll(new RegExp(`:'${name}'`, 'g'))) {
      const before = sql.slice(0, use.index);
      const start = Math.max(before.lastIndexOf(';'), before.search(/\\[^\n]*\n[^\\]*$/));
      const statement = before.slice(start).replace(/^(?:;|\\[^\n]*\n)/, '');
      const rest = sql.slice(use.index).split(/;|\n\s*\\/)[0] ?? '';
      const sets = /^\s*ALTER\s+ROLE\s+\S+\s+(?:WITH\s+)?PASSWORD\s+$/i.test(statement);
      const checks = /^\s*SELECT\b/i.test(statement) && /\\gset\b/.test(rest);
      if (!sets && !checks) problems.push(`${name} is in a statement that can fail`);
    }
  }
  return problems;
}

const envOf = (role: string): string => `${role.toUpperCase()}_VERIFIER`;

/** Everything wrong in `database-roles.sql`. */
function roleFileProblems(text: string, expected: ReadonlyMap<string, string>): string[] {
  const sql = withoutComments(text);
  const created = createdRoles(sql);
  const problems = commonProblems(text, new Map([...expected.keys()].map((r) => [r, envOf(r)])));
  for (const [name, wanted] of expected) {
    const own = created.filter((r) => r.name === name);
    if (own.length !== 1) problems.push(`${name} is not created once`);
    for (const role of own) {
      if (attributes(role) !== wanted) problems.push(`${name} is ${attributes(role)}`);
      for (const word of unstated(role)) problems.push(`${name} does not state ${word}`);
    }
  }
  for (const r of created) if (!expected.has(r.name)) problems.push(`${r.name} is not expected`);
  const others = /\b(?:GRANT|REVOKE|DROP|CREATE\s+(?!ROLE)\w+|ALTER\s+(?!ROLE)\w+)\b/i.exec(sql);
  if (others) problems.push(`another statement: ${others[0]}`);
  if (/\bALTER\s+ROLE\s+\S+\s+(?!(?:WITH\s+)?PASSWORD\b)/i.test(sql)) {
    problems.push('another ALTER ROLE');
  }
  return problems;
}

/** The grants of the first file, "Nothing else". */
const ADMIN_GRANTS = [
  'CREATE ON DATABASE :"database"',
  'CREATE ON SCHEMA public',
  'USAGE ON SCHEMA public WITH GRANT OPTION',
];

/** Everything wrong in `database-admin.sql`. */
function adminFileProblems(text: string): string[] {
  const sql = withoutComments(text);
  const role = ':"migrator"';
  const problems = commonProblems(text, new Map([[role, envOf(MIGRATOR)]]));

  // The fixed names, which only an explicit psql variable replaces.
  for (const [variable, name] of [
    ['database', 'tayzu'],
    ['migrator', MIGRATOR],
  ] as const) {
    const fallback = String.raw`\\if\s+:\{\?${variable}\}\s*\\else\s*\\set\s+${variable}\s+${name}\s*\\endif`;
    if (!new RegExp(fallback).test(sql)) problems.push(`${variable} has no default ${name}`);
  }

  const created = createdRoles(sql);
  if (created.length !== 1 || created[0]?.name !== role) problems.push('not one role');
  for (const r of created) {
    if (attributes(r) !== 'CREATEROLE LOGIN INHERIT') problems.push(`it is ${attributes(r)}`);
    for (const word of unstated(r)) problems.push(`it does not state ${word}`);
  }

  const databases = [...sql.matchAll(/\bCREATE\s+DATABASE\s+(\S+?)(?=[\s;])/gi)];
  if (databases.length !== 1 || databases[0]?.[1] !== ':"database"') {
    problems.push('not one database');
  }
  const connect = sql.search(/^\s*\\c(?:onnect)?\s+:"?database"?\s*$/m);
  const schemaGrant = sql.search(/\bGRANT\b[^;]*\bON\s+SCHEMA\b/i);
  if (connect < (databases[0]?.index ?? Infinity) || schemaGrant < connect) {
    problems.push('the schema grants are not in the new database');
  }

  const grants = [...sql.matchAll(/\bGRANT\s+([^;]+?)\s+TO\s+([^;]+?)\s*;/gi)].flatMap((m) => {
    const [privileges = '', object = ''] = (m[1] ?? '').split(/\s+ON\s+/i);
    const [grantee = '', ...option] = (m[2] ?? '').split(/\s+/);
    if (grantee !== role) problems.push(`a grant to ${grantee}`);
    return privileges
      .split(',')
      .map((p) => [p.trim(), 'ON', object, ...option].join(' ').replace(/\s+/g, ' '));
  });
  if (JSON.stringify([...grants].sort()) !== JSON.stringify(ADMIN_GRANTS)) {
    problems.push(`the grants are ${grants.join('; ')}`);
  }
  const others =
    /\b(?:REVOKE|DROP|OWNER|ALTER\s+(?!ROLE)\w+|CREATE\s+(?!ROLE|DATABASE|ON\b)\w+)\b/i;
  const other = others.exec(sql);
  if (other) problems.push(`another statement: ${other[0]}`);
  if (/\bALTER\s+ROLE\s+\S+\s+(?!(?:WITH\s+)?PASSWORD\b)/i.test(sql)) {
    problems.push('another ALTER ROLE');
  }
  return problems;
}

function rehearsalFile(name: string): string {
  const path = join(REHEARSAL_DIR, name);
  expect(existsSync(path), `scripts/rehearsal/${name} exists`).toBe(true);
  return readFileSync(path, 'utf8');
}

describe('The role file matches the migrations (049 D11)', () => {
  it('reads the seven runtime roles, all with login only, from the migrations', () => {
    const roles = migrationRoles();
    expect([...roles.keys()].sort()).toEqual([...RUNTIME_DATABASE_ROLES].sort());
    expect(roles.size).toBe(7);
    expect([...new Set(roles.values())]).toEqual(['LOGIN INHERIT']);
  });

  it('The role file matches the migrations: names, attributes and passwords of database-roles.sql', () => {
    expect(roleFileProblems(rehearsalFile('database-roles.sql'), migrationRoles())).toEqual([]);
  });

  it('database-admin.sql gives the migration role exactly the grants of D11, and no superuser', () => {
    expect(adminFileProblems(rehearsalFile('database-admin.sql'))).toEqual([]);
  });
});

const SCRIPT = join(REHEARSAL_DIR, 'scram-verifier.mjs');
const VERIFIER =
  /^SCRAM-SHA-256\$(\d+):([A-Za-z0-9+/]+=*)\$([A-Za-z0-9+/]+=*):([A-Za-z0-9+/]+=*)\n?$/;

function scramVerifier(args: readonly string[], env: Readonly<Record<string, string>>) {
  expect(existsSync(SCRIPT), 'scripts/rehearsal/scram-verifier.mjs exists').toBe(true);
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env, timeout: 30_000 });
}

/** The shell blocks of a document, each with its continued lines joined. */
const shellBlocks = (markdown: string): string[] =>
  [...markdown.matchAll(/^```(?:sh|bash)\n([\s\S]*?)^```$/gm)].map((m) =>
    (m[1] ?? '').replace(/\\\n\s*/g, ' '),
  );

/** Every way a runbook's commands could hand the server a password in clear. */
function clearPasswordProblems(markdown: string): string[] {
  const problems: string[] = [];
  const blocks = shellBlocks(markdown);
  for (const line of blocks.flatMap((block) => block.split('\n'))) {
    if (/\b(?:ALTER|CREATE)\s+(?:ROLE|USER)\b.*\bPASSWORD\b/i.test(line)) {
      problems.push('a statement that sets a password');
    }
    const args = /\bpsql\b(.*)$/.exec(line)?.[1] ?? '';
    if (/PASSWORD|\s(?:-v|--set|--variable)\b/i.test(args)) {
      problems.push('a password or a variable in the arguments of psql');
    }
  }
  const commands = blocks.join('\n');
  const file = commands.search(/\bpsql\b.*\bdatabase-(?:admin|roles)\.sql\b/);
  const computed = commands.search(/\bnode\s+\S*scripts\/rehearsal\/scram-verifier\.mjs\s/);
  if (file === -1) problems.push('no command runs the files');
  if (computed === -1 || computed > file) problems.push('the verifiers are not computed first');
  if (!/_VERIFIER\b/.test(commands)) problems.push('no verifier variable is set');
  return problems;
}

describe('The server never receives a password in clear (049 Q29)', () => {
  const password = `it's-${randomUUID()}`;

  it('The server never receives a password in clear: the script prints the verifier of the password', () => {
    const salts = new Set<string>();
    for (let run = 0; run < 2; run += 1) {
      const { status, stdout, stderr } = scramVerifier(['TAYZU_A_PASSWORD'], {
        TAYZU_A_PASSWORD: password,
      });
      expect(status, stderr).toBe(0);
      expect(stdout).toMatch(VERIFIER);
      expect(`${stdout}${stderr}`).not.toContain(password);
      const [, iterations = '', salt = '', stored, server] = VERIFIER.exec(stdout) ?? [];
      expect(Number(iterations)).toBeGreaterThanOrEqual(4096);
      expect(Buffer.from(salt, 'base64')).toHaveLength(16);
      salts.add(salt);

      // RFC 5802 and RFC 7677, computed here and not taken from the script.
      const salted = pbkdf2Sync(
        password,
        Buffer.from(salt, 'base64'),
        Number(iterations),
        32,
        'sha256',
      );
      const key = (label: string): Buffer => createHmac('sha256', salted).update(label).digest();
      expect(stored).toBe(createHash('sha256').update(key('Client Key')).digest('base64'));
      expect(server).toBe(key('Server Key').toString('base64'));
    }
    expect(salts.size, 'a random salt in each run').toBe(2);
  });

  it.each([
    ['missing', {}],
    ['empty', { TAYZU_A_PASSWORD: '' }],
  ])(
    'the script fails with the name only when the variable is %s',
    (_state, env: Record<string, string>) => {
      const { status, stdout, stderr } = scramVerifier(['TAYZU_A_PASSWORD'], {
        ...env,
        TAYZU_B_PASSWORD: password,
      });
      expect(status).not.toBe(0);
      expect(stdout).toBe('');
      expect(stderr).toContain('TAYZU_A_PASSWORD');
      expect(stderr).not.toContain(password);
    },
  );

  it('the script imports node:crypto and nothing else', () => {
    const source = rehearsalFile('scram-verifier.mjs');
    const modules = [
      ...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])(.+?)\1/g),
    ];
    expect([...new Set(modules.map((m) => m[2]))]).toEqual(['node:crypto']);
  });

  it('no command block of the runbook sends a password', () => {
    const runbook = readFileSync(
      fileURLToPath(new URL('../../../docs/release/rehearsal-runbook.md', import.meta.url)),
      'utf8',
    );
    expect(clearPasswordProblems(runbook)).toEqual([]);
  });

  const COMMANDS = [
    '```sh',
    'export "TAYZU_A_VERIFIER=$(node scripts/rehearsal/scram-verifier.mjs TAYZU_A_PASSWORD)"',
    'PGPASSWORD="$token" psql -X "host=$server" \\',
    '  -f scripts/rehearsal/database-admin.sql',
    '```',
    '',
  ].join('\n');

  it('accepts commands that send a verifier', () => {
    expect(clearPasswordProblems(COMMANDS)).toEqual([]);
  });

  it.each([
    ['a password in an argument', '  -f', '  -v a="$TAYZU_A_PASSWORD" -f'],
    ['a statement', '  -f', `  -c "ALTER ROLE a PASSWORD '$secret'" -f`],
    ['no verifier', 'node scripts/rehearsal/scram-verifier.mjs', 'printenv'],
    [
      'the password under the name of the verifier',
      '$(node scripts/rehearsal/scram-verifier.mjs TAYZU_A_PASSWORD)',
      '$TAYZU_A_PASSWORD',
    ],
  ])('refuses commands with %s', (_name, from, to) => {
    expect(clearPasswordProblems(mutated(COMMANDS, from, to))).not.toEqual([]);
  });
});

/** The smallest texts the checks accept, so that each mutation has one cause. */
const DENIED = 'NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
const ROLES_SAMPLE = [
  String.raw`\set ON_ERROR_STOP on`,
  String.raw`\getenv a_verifier TAYZU_A_VERIFIER`,
  String.raw`\getenv b_verifier TAYZU_B_VERIFIER`,
  String.raw`SELECT :'a_verifier' = '' AS a_empty \gset`,
  `CREATE ROLE tayzu_a LOGIN ${DENIED};`,
  `CREATE ROLE tayzu_b LOGIN ${DENIED};`,
  `ALTER ROLE tayzu_a PASSWORD :'a_verifier';`,
  `ALTER ROLE tayzu_b PASSWORD :'b_verifier';`,
  '',
].join('\n');
const SAMPLE_ROLES = new Map([
  ['tayzu_a', 'LOGIN INHERIT'],
  ['tayzu_b', 'LOGIN INHERIT'],
]);
const ADMIN_SAMPLE = [
  String.raw`\set ON_ERROR_STOP on`,
  String.raw`\if :{?database}`,
  String.raw`\else`,
  String.raw`\set database tayzu`,
  String.raw`\endif`,
  String.raw`\if :{?migrator}`,
  String.raw`\else`,
  String.raw`\set migrator tayzu_migrator`,
  String.raw`\endif`,
  String.raw`\getenv migrator_verifier TAYZU_MIGRATOR_VERIFIER`,
  'CREATE DATABASE :"database";',
  String.raw`\connect :"database"`,
  'CREATE ROLE :"migrator" LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS;',
  `ALTER ROLE :"migrator" PASSWORD :'migrator_verifier';`,
  'GRANT CREATE ON DATABASE :"database" TO :"migrator";',
  'GRANT USAGE ON SCHEMA public TO :"migrator" WITH GRANT OPTION;',
  'GRANT CREATE ON SCHEMA public TO :"migrator";',
  '',
].join('\n');

function mutated(text: string, from: string, to: string): string {
  expect(text.includes(from), `the sample holds ${from}`).toBe(true);
  return text.replace(from, () => to);
}

describe('the checks find a wrong file', () => {
  it('accepts both samples', () => {
    expect(roleFileProblems(ROLES_SAMPLE, SAMPLE_ROLES)).toEqual([]);
    expect(adminFileProblems(ADMIN_SAMPLE)).toEqual([]);
  });

  it.each([
    ['a missing role', `CREATE ROLE tayzu_b LOGIN ${DENIED};\n`, ''],
    ['an unexpected role', 'CREATE ROLE tayzu_b', 'CREATE ROLE tayzu_c'],
    ['a role with more than the migrations give', 'NOBYPASSRLS', 'BYPASSRLS'],
    ['a role that cannot sign in', 'tayzu_a LOGIN', 'tayzu_a NOLOGIN'],
    ['an attribute left to the default', ' NOSUPERUSER', ''],
    ['a literal password', `PASSWORD :'a_verifier'`, `PASSWORD 'secret'`],
    ['a literal value', 'SELECT :', String.raw`\set a_verifier secret` + '\nSELECT :'],
    ['a password in CREATE ROLE', 'NOBYPASSRLS;', `NOBYPASSRLS PASSWORD :'a_verifier';`],
    ['a role without a password', `ALTER ROLE tayzu_b PASSWORD :'b_verifier';\n`, ''],
    ['the password of another role', `tayzu_b PASSWORD :'b_`, `tayzu_b PASSWORD :'a_`],
    ['no variable', String.raw`\getenv b_verifier TAYZU_B_VERIFIER` + '\n', ''],
    ['a password in a statement that can fail', String.raw`\gset`, ', 1/0;'],
    ['no stop on error', String.raw`\set ON_ERROR_STOP on`, ''],
    ['a password variable', 'TAYZU_A_VERIFIER', 'TAYZU_A_PASSWORD'],
    ['a grant', 'CREATE ROLE tayzu_b', 'GRANT tayzu_a TO tayzu_b;\nCREATE ROLE tayzu_b'],
    [
      'a password set before every role exists',
      `CREATE ROLE tayzu_b LOGIN ${DENIED};\nALTER ROLE tayzu_a PASSWORD :'a_verifier';`,
      `ALTER ROLE tayzu_a PASSWORD :'a_verifier';\nCREATE ROLE tayzu_b LOGIN ${DENIED};`,
    ],
  ])('refuses a role file with %s', (_name, from, to) => {
    expect(roleFileProblems(mutated(ROLES_SAMPLE, from, to), SAMPLE_ROLES)).not.toEqual([]);
  });

  it.each([
    ['a superuser', 'NOSUPERUSER', 'SUPERUSER'],
    ['CREATEDB', 'NOCREATEDB', 'CREATEDB'],
    ['no CREATEROLE', ' CREATEROLE', ' NOCREATEROLE'],
    ['no grant option', ' WITH GRANT OPTION', ''],
    ['no CREATE on the schema', 'GRANT CREATE ON SCHEMA public TO :"migrator";\n', ''],
    ['every privilege on the database', 'CREATE ON DATABASE', 'ALL ON DATABASE'],
    ['another grant', 'GRANT USAGE', 'GRANT pg_monitor TO :"migrator";\nGRANT USAGE'],
    [
      'the database owned by the migrator',
      'DATABASE :"database";',
      'DATABASE :"database" OWNER x;',
    ],
    ['the grants in another database', String.raw`\connect :"database"` + '\n', ''],
    ['another default name', 'migrator tayzu_migrator', 'migrator tayzu_owner'],
    ['a literal password', `PASSWORD :'migrator_verifier'`, `PASSWORD 'secret'`],
    ['no stop on error', String.raw`\set ON_ERROR_STOP on`, ''],
  ])('refuses an admin file with %s', (_name, from, to) => {
    expect(adminFileProblems(mutated(ADMIN_SAMPLE, from, to))).not.toEqual([]);
  });
});

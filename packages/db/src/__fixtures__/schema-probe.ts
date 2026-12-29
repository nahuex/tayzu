/**
 * What the tests of a migration share: statements as a role and their outcome, what a role may
 * reach, the whole schema as text, and a private scratch database.
 */
import { randomUUID } from 'node:crypto';

import { escapeIdentifier, Pool } from 'pg';
import { expect } from 'vitest';

import { getOwnerPool } from '../harness.js';
import { runMigrations } from '../index.js';

export const UNIQUE_VIOLATION = '23505';
export const FOREIGN_KEY_VIOLATION = '23503';
export const CHECK_VIOLATION = '23514';
export const INSUFFICIENT_PRIVILEGE = '42501';

export type Row = Readonly<Record<string, unknown>>;

/** Fixed literals: `SET ROLE` takes no bind parameter. */
const SET_ROLE = {
  app: 'set local role tayzu_app',
  workflows: 'set local role tayzu_workflows',
} as const;

export interface Actor {
  /** The owner pool's own role when absent: it bypasses row-level security. */
  readonly role?: keyof typeof SET_ROLE;
  readonly tenantId?: string;
}

export const OWNER: Actor = {};
export const app = (tenantId?: string): Actor =>
  tenantId === undefined ? { role: 'app' } : { role: 'app', tenantId };

export interface Outcome {
  /** SQLSTATE of the refusal, or `undefined` when the statement ran. */
  readonly code: string | undefined;
  readonly constraint: string | undefined;
  readonly rowCount: number;
  readonly rows: Row[];
}

/** One statement in its own transaction. A role that cannot be taken throws: it is no refusal. */
export async function attempt(
  actor: Actor,
  statement: string,
  params: readonly unknown[] = [],
  pool?: Pool,
): Promise<Outcome> {
  const client = await (pool ?? (await getOwnerPool())).connect();
  try {
    await client.query('begin');
    try {
      if (actor.role !== undefined) await client.query(SET_ROLE[actor.role]);
      if (actor.tenantId !== undefined) {
        await client.query("select set_config('app.tenant_id', $1, true)", [actor.tenantId]);
      }
    } catch (error) {
      await client.query('rollback');
      throw new Error(`could not act as ${actor.role ?? 'the owner'}`, { cause: error });
    }
    try {
      const { rowCount, rows } = await client.query<Row>(statement, [...params]);
      await client.query('commit');
      return { code: undefined, constraint: undefined, rowCount: rowCount ?? 0, rows };
    } catch (error) {
      await client.query('rollback');
      const { code, constraint } = error as { code?: unknown; constraint?: string };
      if (typeof code !== 'string') throw error;
      return { code, constraint, rowCount: 0, rows: [] };
    }
  } finally {
    client.release();
  }
}

/** `table` and the keys of `row` are fixed literals of the test. */
export function insert(actor: Actor, table: string, row: Row, pool?: Pool): Promise<Outcome> {
  const columns = Object.keys(row);
  return attempt(
    actor,
    `insert into ${table} (${columns.join(', ')})
     values (${columns.map((_, index) => `$${String(index + 1)}`).join(', ')})`,
    Object.values(row),
    pool,
  );
}

export function expectDone(outcome: Outcome, label: string, rowCount = 1): void {
  const { code, constraint } = outcome;
  expect({ code, constraint, rowCount: outcome.rowCount }, label).toEqual({
    code: undefined,
    constraint: undefined,
    rowCount,
  });
}

export function expectCode(outcome: Outcome, code: string, label: string): void {
  expect(outcome.code, label).toBe(code);
}

/** Privilege to the columns it covers, or to `*` for one that has no columns. */
export type Reach = Record<string, Record<string, string[]>>;

/** Every privilege `role` holds, however it got it, on every relation outside the system schemas. */
export async function reachOf(pool: Pool, role: string): Promise<Reach> {
  const { rows } = await pool.query<{ relation: string; privilege: string; columns: string[] }>(
    `with relations as (
       select c.oid, n.nspname || '.' || c.relname as relation
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname not in ('pg_catalog', 'information_schema')
          and n.nspname not like 'pg\\_%' and c.relkind in ('r', 'p', 'v', 'm', 'f')
     )
     select relation, privilege,
            array(select a.attname::text from pg_attribute a
                   where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
                     and has_column_privilege($1, r.oid, a.attnum, privilege)
                   order by a.attname::text) as columns
       from relations r, unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) privilege
     union all
     select relation, privilege,
            case when has_table_privilege($1, r.oid, privilege) then array['*'] else '{}' end
       from relations r, unnest(array['DELETE', 'TRUNCATE', 'TRIGGER', 'MAINTAIN']) privilege`,
    [role],
  );
  const reach: Reach = {};
  for (const { relation, privilege, columns } of rows) {
    if (columns.length > 0) (reach[relation] ??= {})[privilege] = columns;
  }
  return reach;
}

export interface SchemaPart {
  /** The table it belongs to, or the schema of a schema grant. */
  readonly object: string;
  /** The role it names, empty for a column, a constraint or an index. */
  readonly role: string;
  readonly definition: string;
}

/** Columns, constraints, indexes, security, policies and grants of the whole database. */
export async function schemaOf(pool: Pool): Promise<SchemaPart[]> {
  const { rows } = await pool.query<SchemaPart>(
    `with tables as (
       select c.oid, c.relname::text as name, c.relacl, c.relrowsecurity, c.relforcerowsecurity
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('public', 'auth') and c.relkind in ('r', 'p')
     )
     select object, role, definition from (
       select t.name as object, '' as role,
              format('column %s %s %s %s', a.attname, format_type(a.atttypid, a.atttypmod),
                     a.attnotnull, pg_get_expr(d.adbin, d.adrelid)) as definition
         from tables t
         join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
         left join pg_attrdef d on d.adrelid = t.oid and d.adnum = a.attnum
       union all
       select t.name, '', format('security %s %s', t.relrowsecurity, t.relforcerowsecurity)
         from tables t
       union all
       select t.name, '', format('constraint %s %s', c.conname, pg_get_constraintdef(c.oid))
         from tables t join pg_constraint c on c.conrelid = t.oid
       union all
       select t.name, '', pg_get_indexdef(i.indexrelid)
         from tables t join pg_index i on i.indrelid = t.oid
       union all
       select p.tablename::text, array_to_string(p.roles, ','),
              format('policy %s %s %s %s %s', p.policyname, p.permissive, p.cmd, p.qual, p.with_check)
         from pg_policies p
       union all
       select t.name, a.grantee::regrole::text, 'grant ' || a.privilege_type
         from tables t, aclexplode(t.relacl) a where a.grantee <> 0
       union all
       select t.name, a.grantee::regrole::text, format('grant %s (%s)', a.privilege_type, c.attname)
         from tables t join pg_attribute c on c.attrelid = t.oid, aclexplode(c.attacl) a
        where a.grantee <> 0
       union all
       select 'schema ' || n.nspname, a.grantee::regrole::text, 'grant ' || a.privilege_type
         from pg_namespace n, aclexplode(n.nspacl) a
        where n.nspname in ('public', 'auth') and a.grantee <> 0
     ) parts
     order by object collate "C", role collate "C", definition collate "C"`,
  );
  return rows;
}

export interface Scratch {
  readonly pool: Pool;
  readonly drop: () => Promise<void>;
}

async function endQuietly(pool: Pool): Promise<void> {
  pool.on('error', () => {
    // Expected only during teardown.
  });
  await pool.end();
}

/** A private, fully migrated database: a down file never runs against the shared one. */
export async function createScratch(prefix: string): Promise<Scratch> {
  const connectionString = process.env.DATABASE_URL ?? '';
  const url = new URL(connectionString);
  const name = `${prefix}_${randomUUID().replaceAll('-', '')}`;
  url.pathname = `/${name}`;
  url.searchParams.delete('database');
  url.searchParams.delete('dbname');
  const admin = new Pool({ connectionString, max: 1 });
  await admin.query(`create database ${escapeIdentifier(name)}`);
  const pool = new Pool({ connectionString: url.href, max: 2 });
  const drop = async (): Promise<void> => {
    await endQuietly(pool);
    // Not `with (force)`: it also signals an autovacuum of the database, which only a superuser may
    // do. Without it PostgreSQL stops the autovacuum itself, and waits for what is closing.
    await admin.query(`drop database if exists ${escapeIdentifier(name)}`);
    await endQuietly(admin);
  };
  try {
    await runMigrations(pool);
  } catch (error) {
    await drop();
    throw error;
  }
  return { pool, drop };
}

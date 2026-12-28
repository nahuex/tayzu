/**
 * Integration tests for task 7.2 of 006-workflow-engine-core (design D11): what the worker opens, as
 * `tayzu_app`. They cover "A row that was moved" and "Another key of the environment" of
 * `specs/workflows/spec.md` with the rows of the database.
 */
import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';

import { runMigrations } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  randomTenantId,
} from '../../../catalog/src/service/__fixtures__/blueprint-test-helpers.js';
import { NodeFailure } from '../engine/node-executor.js';
import type { PoolClient } from '../persistence/database.js';
import { saveSecret } from '../persistence/secrets-repository.js';
import type { SecretRow } from '../service/__fixtures__/workflow-world.js';
import { vaultPair } from './__fixtures__/keys.js';
import { createSecretReader } from './reader.js';
import {
  lockSecret,
  openSecret,
  readPrivateKeys,
  readPublicKey,
  type PublicVaultKey,
  type SecretPlace,
} from './vault.js';

const OLD = vaultPair();
const NEW = vaultPair();
const oldPublic = readPublicKey(OLD.publicKey);
const newPublic = readPublicKey(NEW.publicKey);
const both = readPrivateKeys(NEW.privateKey, OLD.privateKey);
const onlyNew = readPrivateKeys(NEW.privateKey);

const VALUE = 'a value only for this test';
const SIGNING_KEY = 'a signing key only for this test';

const pool = connect(databaseUrl()).$client;
const owner = connectAsOwner(databaseUrl()).$client;
const reader = createSecretReader({ pool, keys: both });

beforeAll(async () => {
  await runMigrations(owner);
});
afterAll(async () => {
  for (const one of [pool, owner]) await endQuietly(one);
});

const secret = (tenantId: string, name = 'DEPLOY'): SecretPlace => ({
  tenantId,
  kind: 'secret',
  name,
});
const signing = (tenantId: string): SecretPlace => ({
  tenantId,
  kind: 'signing_key',
  name: 'default',
});

/** An administrator creates or replaces it. */
async function store(
  place: SecretPlace,
  value: string,
  key: PublicVaultKey,
  db: Pick<PoolClient, 'query'> = owner,
): Promise<void> {
  const { keyId, wrappedKey, nonce, ciphertext } = lockSecret(place, value, key);
  await db.query(
    `insert into workflow_secret (tenant_id, kind, name, key_id, wrapped_key, nonce, ciphertext,
       created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
     values ($1, $2, $3, $4, $5, $6, $7, now(), 'user', 'u-seed', now(), 'user', 'u-seed')
     on conflict (tenant_id, kind, name) do update set key_id = excluded.key_id,
       wrapped_key = excluded.wrapped_key, nonce = excluded.nonce,
       ciphertext = excluded.ciphertext, updated_at = now()`,
    [place.tenantId, place.kind, place.name, keyId, wrappedKey, nonce, ciphertext],
  );
}

/** Copies the encrypted value of one row to the place of another. */
async function move(from: SecretPlace, to: SecretPlace): Promise<void> {
  const { rowCount } = await owner.query(
    `insert into workflow_secret (tenant_id, kind, name, key_id, wrapped_key, nonce, ciphertext,
       created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
     select $4, $5, $6, key_id, wrapped_key, nonce, ciphertext, created_at, created_by_type,
            created_by_id, updated_at, updated_by_type, updated_by_id
       from workflow_secret where tenant_id = $1 and kind = $2 and name = $3`,
    [from.tenantId, from.kind, from.name, to.tenantId, to.kind, to.name],
  );
  expect(rowCount).toBe(1);
}

async function rowAt({ tenantId, kind, name }: SecretPlace): Promise<SecretRow | undefined> {
  const { rows } = await owner.query<SecretRow>(
    'select * from workflow_secret where tenant_id = $1 and kind = $2 and name = $3',
    [tenantId, kind, name],
  );
  return rows[0];
}

/** What the row has, opened with these keys. */
async function valueAt(place: SecretPlace, keys = onlyNew): Promise<string> {
  const row = await rowAt(place);
  if (row === undefined) throw new Error('the row does not exist');
  const { key_id: keyId, wrapped_key: wrappedKey, nonce, ciphertext } = row;
  return openSecret(place, { keyId, wrappedKey, nonce, ciphertext }, keys);
}

/** The reason of a `NodeFailure`, that has no value in it. */
async function reasonOf(promise: Promise<unknown>): Promise<string> {
  const error: unknown = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(NodeFailure);
  expect(inspect(error, { depth: 10 })).not.toContain(VALUE);
  return (error as NodeFailure).reason;
}

describe('the secrets of a node', () => {
  it('are only those that it names', async () => {
    const tenantId = randomTenantId();
    for (const name of ['DEPLOY', 'NOTIFY', 'OTHER']) {
      await store(secret(tenantId, name), `${VALUE} ${name}`, newPublic);
    }
    const opened = await reader.open(tenantId, ['NOTIFY', 'DEPLOY']);
    expect(new Map([...opened].sort())).toEqual(
      new Map([
        ['DEPLOY', `${VALUE} DEPLOY`],
        ['NOTIFY', `${VALUE} NOTIFY`],
      ]),
    );
  });

  it('one that does not exist is secret_not_found, also when another organization has it', async () => {
    const [tenantId, other] = [randomTenantId(), randomTenantId()];
    await store(secret(tenantId), VALUE, newPublic);
    await store(secret(other, 'THEIRS'), VALUE, newPublic);
    await store(signing(tenantId), SIGNING_KEY, newPublic);

    for (const name of ['MISSING', 'THEIRS', 'default']) {
      expect(await reasonOf(reader.open(tenantId, ['DEPLOY', name])), name).toBe(
        'secret_not_found',
      );
    }
  });
});

describe('a secret that changed since the request had it (007 task 5.3, design D4)', () => {
  const updatedAt = async (place: SecretPlace): Promise<Date> => {
    const row = (await rowAt(place)) as { readonly updated_at?: Date } | undefined;
    if (row?.updated_at === undefined) throw new Error('the row does not exist');
    return row.updated_at;
  };

  it('is secret_changed when it was written at that time or later, and only if it is named', async () => {
    const tenantId = randomTenantId();
    await store(secret(tenantId, 'OTHER'), VALUE, newPublic);
    await store(secret(tenantId), VALUE, newPublic);
    const written = await updatedAt(secret(tenantId));
    const after = new Date(written.getTime() + 1);
    const before = await updatedAt(secret(tenantId, 'OTHER'));

    expect(await reasonOf(reader.open(tenantId, ['DEPLOY'], written))).toBe('secret_changed');
    expect(await reasonOf(reader.open(tenantId, ['OTHER', 'DEPLOY'], before))).toBe(
      'secret_changed',
    );
    expect([...(await reader.open(tenantId, ['DEPLOY'], after))]).toEqual([['DEPLOY', VALUE]]);
    expect(await reasonOf(reader.open(tenantId, ['MISSING'], after))).toBe('secret_not_found');
  });

  it('a rotation of the key of Tayzu is not a change', async () => {
    const tenantId = randomTenantId();
    await store(secret(tenantId), VALUE, oldPublic);
    const since = new Date((await updatedAt(secret(tenantId))).getTime() + 1);

    for (let time = 0; time < 2; time += 1) {
      expect([...(await reader.open(tenantId, ['DEPLOY'], since))]).toEqual([['DEPLOY', VALUE]]);
    }
    expect((await rowAt(secret(tenantId)))?.key_id).toBe(newPublic.keyId);
  });
});

describe('the signing key', () => {
  it('is the one of the organization, and undefined when nobody asked for it', async () => {
    const [tenantId, other] = [randomTenantId(), randomTenantId()];
    await store(signing(tenantId), SIGNING_KEY, newPublic);
    await store(secret(other, 'default'), VALUE, newPublic);
    expect(await reader.signingKey(tenantId)).toBe(SIGNING_KEY);
    expect(await reader.signingKey(other)).toBeUndefined();
  });
});

describe('A row that was moved', () => {
  const tenantId = randomTenantId();
  const other = randomTenantId();
  const open = ({ tenantId: tenant, name }: SecretPlace) => reader.open(tenant, [name]);

  it.each<[string, SecretPlace, SecretPlace]>([
    ['to another organization', secret(tenantId, 'ONE'), secret(other, 'ONE')],
    ['to another name', secret(tenantId, 'TWO'), secret(tenantId, 'THREE')],
    ['from the signing key to a secret', signing(tenantId), secret(tenantId, 'default')],
    ['from a secret to the signing key', secret(other, 'default'), signing(other)],
  ])('%s does not open: secret_not_opened', async (_where, from, to) => {
    // With the previous key, so that opening it would also store it again.
    await store(from, VALUE, oldPublic);
    await move(from, to);
    const before = await rowAt(to);

    const opened = to.kind === 'secret' ? open(to) : reader.signingKey(to.tenantId);
    expect(await reasonOf(opened)).toBe('secret_not_opened');
    expect(await rowAt(to)).toEqual(before);
  });
});

describe('Another key of the environment', () => {
  it('a secret of the old one works, and is stored with the new one', async () => {
    const tenantId = randomTenantId();
    await store(secret(tenantId), VALUE, oldPublic);
    await store(secret(tenantId, 'OTHER'), VALUE, oldPublic);

    expect([...(await reader.open(tenantId, ['DEPLOY']))]).toEqual([['DEPLOY', VALUE]]);

    expect((await rowAt(secret(tenantId)))?.key_id).toBe(newPublic.keyId);
    expect(await valueAt(secret(tenantId))).toBe(VALUE);
    // The old private key is not necessary any more.
    const later = createSecretReader({ pool, keys: onlyNew });
    expect([...(await later.open(tenantId, ['DEPLOY']))]).toEqual([['DEPLOY', VALUE]]);
    // Nobody named this one.
    expect((await rowAt(secret(tenantId, 'OTHER')))?.key_id).toBe(oldPublic.keyId);
  });

  it('the signing key too', async () => {
    const tenantId = randomTenantId();
    await store(signing(tenantId), SIGNING_KEY, oldPublic);
    expect(await reader.signingKey(tenantId)).toBe(SIGNING_KEY);
    expect((await rowAt(signing(tenantId)))?.key_id).toBe(newPublic.keyId);
    expect(await valueAt(signing(tenantId))).toBe(SIGNING_KEY);
  });

  it('several nodes that find it at the same time all work', async () => {
    const tenantId = randomTenantId();
    await store(secret(tenantId), VALUE, oldPublic);
    const opened = await Promise.all([1, 2, 3, 4].map(() => reader.open(tenantId, ['DEPLOY'])));
    for (const one of opened) expect([...one]).toEqual([['DEPLOY', VALUE]]);
    expect(await valueAt(secret(tenantId))).toBe(VALUE);
  });

  it('one of a key that the worker does not have is secret_not_opened, and stays', async () => {
    const tenantId = randomTenantId();
    await store(secret(tenantId), VALUE, oldPublic);
    const before = await rowAt(secret(tenantId));
    const later = createSecretReader({ pool, keys: onlyNew });
    expect(await reasonOf(later.open(tenantId, ['DEPLOY']))).toBe('secret_not_opened');
    expect(await rowAt(secret(tenantId))).toEqual(before);
  });

  describe('a person changes it before the worker stores it again', () => {
    const REPLACED = `another ${randomUUID()}`;

    /** Opens it with a pool where `change` happens just before the first write of a secret. */
    async function openWhile(tenantId: string, change: (person: PoolClient) => Promise<unknown>) {
      const slow = connect(databaseUrl()).$client;
      const person: PoolClient = await owner.connect();
      await person.query(`set lock_timeout = '500ms'`);
      const seen = { writes: 0, changed: false };
      const tryChange = async () => {
        try {
          await change(person);
          seen.changed = true;
        } catch (error: unknown) {
          // The reader holds the row: the person gets it as soon as it ends.
          if ((error as { code?: string }).code !== '55P03') throw error;
        }
      };
      slow.on('connect', (client) => {
        const query = client.query.bind(client) as (...args: unknown[]) => unknown;
        const watched = (...args: unknown[]): unknown => {
          const [first] = args;
          const text = typeof first === 'string' ? first : (first as { text?: string }).text;
          if (!/update\s+"?workflow_secret/i.test(text ?? '')) return query(...args);
          seen.writes += 1;
          return seen.writes > 1 ? query(...args) : tryChange().then(() => query(...args));
        };
        client.query = watched as typeof client.query;
      });
      try {
        await createSecretReader({ pool: slow, keys: both }).open(tenantId, ['DEPLOY']);
        expect(seen.writes).toBeGreaterThan(0);
        if (!seen.changed) await change(person);
      } finally {
        person.release(true);
        await endQuietly(slow);
      }
    }

    it('a new value is not overwritten', async () => {
      const tenantId = randomTenantId();
      await store(secret(tenantId), VALUE, oldPublic);
      await openWhile(tenantId, (person) => store(secret(tenantId), REPLACED, oldPublic, person));
      expect(await valueAt(secret(tenantId), both)).toBe(REPLACED);
      expect([...(await reader.open(tenantId, ['DEPLOY']))]).toEqual([['DEPLOY', REPLACED]]);
    });

    it('one that was deleted does not come back', async () => {
      const tenantId = randomTenantId();
      await store(secret(tenantId), VALUE, oldPublic);
      await openWhile(tenantId, (person) =>
        person.query('delete from workflow_secret where tenant_id = $1', [tenantId]),
      );
      expect(await rowAt(secret(tenantId))).toBeUndefined();
    });
  });
});

describe('a secret that is replaced while a step starts (007 design D4)', () => {
  it('waits for the new value, and says that a request before it had another one', async () => {
    const tenantId = randomTenantId();
    const place = secret(tenantId);
    await store(place, 'the old value of it', newPublic);
    const client = await owner.connect();
    try {
      await client.query('begin');
      // The transaction has its time here, and somebody makes it wait.
      await client.query('select now()');
      const { rows } = await owner.query<{ since: Date }>('select clock_timestamp() as since');
      const [{ since } = { since: new Date() }] = rows;
      await saveSecret(client, place, lockSecret(place, VALUE, newPublic), {
        type: 'user',
        id: 'u-admin',
      });
      const opening = reader.open(tenantId, ['DEPLOY']);
      const first = await Promise.race([
        opening.then(() => 'opened'),
        new Promise((resolve) => setTimeout(resolve, 300, 'waits')),
      ]);
      await client.query('commit');

      expect(first).toBe('waits');
      expect(await opening).toEqual(new Map([['DEPLOY', VALUE]]));
      expect(await reasonOf(reader.open(tenantId, ['DEPLOY'], since))).toBe('secret_changed');
    } finally {
      client.release();
    }
  });
});

/**
 * Integration tests for task 7.2 of 006-workflow-engine-core (design D11, D12): the secrets of an
 * organization and the key of its signature. They cover "Delete one that is in use" of
 * `specs/workflows/spec.md`, the limits, and that no answer has a value.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  answer,
  codeOf,
  codesOf,
  definitionOf,
  openWorkflowWorld,
  person,
  securityEvent,
  WORKFLOW,
  type Caller,
  type SecretRow,
  type WorkflowSecrets,
  type WorkflowWorld,
} from './__fixtures__/workflow-world.js';
import { authz } from '../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import { graph, link, trigger, webhook, type Json } from '../definition/__fixtures__/definition.js';
import { vaultPair } from '../secrets/__fixtures__/keys.js';
import {
  openSecret,
  readPrivateKeys,
  readPublicKey,
  type PublicVaultKey,
} from '../secrets/vault.js';
import { createWorkflowSecretService } from './workflow-secrets.js';

const PAIR = vaultPair();
const publicKey = readPublicKey(PAIR.publicKey);
const privateKeys = readPrivateKeys(PAIR.privateKey);

const VALUE = 'a value only for this test';
const NAME = 'NAME_OF_THE_SECRET';
const NOT_FOUND = 'CATALOG_NOT_FOUND';
const INVALID = 'CATALOG_VALIDATION_FAILED';
const OVER = 'CATALOG_LIMIT_EXCEEDED';
const KEY_PATTERN = /^whsec_[A-Za-z0-9+/]{43}=$/;

let world: WorkflowWorld;
let secrets: WorkflowSecrets;
/** The API of an environment that has no key. */
let withoutKey: WorkflowSecrets;

beforeAll(async () => {
  world = openWorkflowWorld();
  await world.prepare();
  const service = (secretsKey: PublicVaultKey | null) =>
    createWorkflowSecretService({
      pool: world.pool,
      authz,
      secretsKey,
    }) as unknown as WorkflowSecrets;
  secrets = service(publicKey);
  withoutKey = service(null);
});
beforeEach(async () => {
  await world.reset();
});
afterAll(async () => {
  await world.close();
});

/** What the worker would open. */
function valueOf(row: SecretRow | undefined): string {
  if (row === undefined) throw new Error('there is no such row');
  const { tenant_id: tenantId, kind, name, key_id: keyId, wrapped_key: wrappedKey } = row;
  const { nonce, ciphertext } = row;
  return openSecret(
    { tenantId, kind, name },
    { keyId, wrappedKey, nonce, ciphertext },
    privateKeys,
  );
}

const namesIn = async (tenantId: string) =>
  (await world.secretRows(tenantId)).map(({ name }) => name);

/** An administrator of a new organization with the secret `NAME`. */
async function withSecret(): Promise<Caller> {
  const admin = person(world.newTenant());
  await secrets.set(admin, { name: NAME, value: VALUE });
  await world.reset();
  return admin;
}

/** A webhook with `config`, after a trigger with `form`. */
function oneWebhook(config: Json, form: Json = {}): Json {
  const start = trigger('form');
  return {
    ...graph(
      [{ ...start, config: { ...(start['config'] as Json), ...form } }, webhook('hook', config)],
      [link('form', 'hook')],
    ),
    identifier: 'uses-it',
  };
}

describe('setting a secret (task 7.2)', () => {
  it('creates it, locked with the public key for its own place', async () => {
    const admin = person(world.newTenant());
    const { tenantId, actor } = admin;

    const item = await secrets.set(admin, { name: NAME, value: VALUE });

    const by = { type: actor.type, id: actor.id };
    expect(item).toEqual({
      name: NAME,
      createdAt: expect.any(String) as string,
      createdBy: by,
      updatedAt: expect.any(String) as string,
      updatedBy: by,
    });
    for (const at of [item.createdAt, item.updatedAt]) expect(new Date(at).toISOString()).toBe(at);

    const rows = await world.secretRows(tenantId);
    expect(rows).toMatchObject([{ kind: 'secret', name: NAME, key_id: publicKey.keyId }]);
    expect(valueOf(rows[0])).toBe(VALUE);
    expect((await world.events()).security).toEqual([securityEvent('secret_set', admin)]);
  });

  it('replaces one, and keeps who created it', async () => {
    const admin = await withSecret();
    const [created] = (await secrets.list(admin, {})).items;
    const other = person(admin.tenantId);

    const replaced = await secrets.set(other, { name: NAME, value: `${VALUE}, replaced` });

    expect(replaced).toEqual({
      ...created,
      updatedAt: replaced.updatedAt,
      updatedBy: { type: 'user', id: other.actor.id },
    });
    expect(Date.parse(replaced.updatedAt)).toBeGreaterThanOrEqual(
      Date.parse(created?.updatedAt ?? ''),
    );
    const rows = await world.secretRows(admin.tenantId);
    expect(rows).toHaveLength(1);
    expect(valueOf(rows[0])).toBe(`${VALUE}, replaced`);
    expect((await world.events()).security).toEqual([securityEvent('secret_set', other)]);
  });

  it.each(['a', '_', 'deploy-token', 'Deploy_2', 'a'.repeat(64)])(
    'accepts the name %s',
    async (name) => {
      const admin = person(world.newTenant());
      expect(await secrets.set(admin, { name, value: VALUE })).toMatchObject({ name });
    },
  );

  it.each<[string, unknown]>([
    ['empty', ''],
    ['that starts with a digit', '2deploy'],
    ['that starts with a hyphen', '-deploy'],
    ['with a space', 'deploy token'],
    ['with a dot', 'deploy.token'],
    ['with a letter that is not ASCII', 'señal'],
    ['with a new line at its end', 'deploy\n'],
    ['of 65 characters', 'a'.repeat(65)],
    ['that is not a text', 7],
    ['that is missing', undefined],
  ])('refuses a name %s', async (_what, name) => {
    const admin = person(world.newTenant());
    const refused = await answer(secrets.set(admin, { name, value: VALUE }));
    expect(refused).toMatchObject({ code: INVALID, issues: [{ path: '/name' }] });
    expect(await world.secretRows(admin.tenantId)).toEqual([]);
  });

  it('refuses a field that it does not know', async () => {
    const admin = person(world.newTenant());
    const input = { name: NAME, value: VALUE, tenantId: 'another' };
    expect(await codeOf(secrets.set(admin, input))).toBe(INVALID);
    expect(await world.secretRows(admin.tenantId)).toEqual([]);
  });

  describe('the limits of a value', () => {
    it.each<[string, string]>([
      ['8 characters', '8 chars.'],
      ['8 KiB', 'a'.repeat(8192)],
      ['8 KiB with letters of two bytes', 'ñ'.repeat(4096)],
      ['spaces and lines at its ends', '\n  a value  \n'],
    ])('%s is accepted, and stored as it is', async (_what, value) => {
      const admin = person(world.newTenant());
      await secrets.set(admin, { name: NAME, value });
      expect(valueOf((await world.secretRows(admin.tenantId))[0])).toBe(value);
    });

    it.each<[string, unknown]>([
      ['7 characters', '7 chars'],
      ['7 letters of two bytes', 'ñ'.repeat(7)],
      ['an empty text', ''],
      ['a text that is not well formed', `${VALUE} \ud800`],
      ['a number', 1234567890],
      ['no value', undefined],
    ])('%s is refused at /value', async (_what, value) => {
      const admin = person(world.newTenant());
      const refused = await answer(secrets.set(admin, { name: NAME, value }));
      expect(refused).toMatchObject({ code: INVALID, issues: [{ path: '/value' }] });
      expect(JSON.stringify(refused)).not.toContain(VALUE);
      expect(await world.secretRows(admin.tenantId)).toEqual([]);
    });

    it.each<[string, string]>([
      ['one byte over 8 KiB', 'a'.repeat(8193)],
      ['one letter of two bytes over 8 KiB', 'ñ'.repeat(4097)],
    ])('%s is over the limit', async (_what, value) => {
      const admin = person(world.newTenant());
      expect(await codeOf(secrets.set(admin, { name: NAME, value }))).toBe(OVER);
      expect(await world.secretRows(admin.tenantId)).toEqual([]);
      expect((await world.events()).security).toEqual([]);
    });
  });

  it('100 for an organization, also at the same time', async () => {
    const admin = person(world.newTenant());
    const { tenantId } = admin;
    await world.seedSecrets(tenantId, 98);
    // What does not count: the signing key, and those of another organization.
    await secrets.rotateSigningKey(admin, {});
    await world.seedSecrets(world.newTenant(), 100);

    const five = [1, 2, 3, 4, 5].map((place) =>
      secrets.set(admin, { name: `new-${String(place)}`, value: VALUE }),
    );
    expect(await codesOf(five)).toEqual([OVER, OVER, OVER, 'ok', 'ok']);
    expect((await secrets.list(admin, {})).items).toHaveLength(100);

    // Replacing one does not count.
    expect(await codeOf(secrets.set(admin, { name: 'seeded-1', value: VALUE }))).toBe('ok');
    await secrets.delete(admin, { name: 'seeded-2' });
    expect(await codeOf(secrets.set(admin, { name: 'one-more', value: VALUE }))).toBe('ok');
    expect(await codeOf(secrets.set(admin, { name: 'too-many', value: VALUE }))).toBe(OVER);
  });
});

describe('listing the secrets (task 7.2)', () => {
  it('has them by name, with who and when, and the signing key apart', async () => {
    const admin = person(world.newTenant());
    expect(await secrets.list(admin, {})).toEqual({ items: [], signingKey: null, available: true });

    const set = async (name: string) => secrets.set(admin, { name, value: VALUE });
    const [beta, gamma, alpha] = [await set('beta'), await set('gamma'), await set('alpha')];
    await secrets.rotateSigningKey(admin, {});

    const by = { type: 'user', id: admin.actor.id };
    const at = expect.any(String) as string;
    expect(await secrets.list(admin, {})).toEqual({
      items: [alpha, beta, gamma],
      signingKey: { createdAt: at, createdBy: by, updatedAt: at, updatedBy: by },
      available: true,
    });
    expect((await world.events()).security).toHaveLength(4);
  });
});

describe('deleting a secret (task 7.2)', () => {
  it('removes it, once', async () => {
    const admin = await withSecret();
    await secrets.set(admin, { name: 'other', value: VALUE });
    await world.reset();

    await secrets.delete(admin, { name: NAME });
    expect(await namesIn(admin.tenantId)).toEqual(['other']);
    expect((await world.events()).security).toEqual([securityEvent('secret_deleted', admin)]);

    await world.reset();
    const again = await answer(secrets.delete(admin, { name: NAME }));
    expect(again).toMatchObject({ code: NOT_FOUND });
    expect(JSON.stringify(again)).not.toContain(NAME);
    expect((await world.events()).security).toEqual([]);
  });

  it('does not reach the signing key by its name', async () => {
    const admin = person(world.newTenant());
    await secrets.rotateSigningKey(admin, {});
    expect(await codeOf(secrets.delete(admin, { name: 'default' }))).toBe(NOT_FOUND);
    expect(await namesIn(admin.tenantId)).toEqual(['default']);
  });

  describe('Delete one that is in use', () => {
    const reference = `{{ .secrets.${NAME} }}`;

    it.each<[string, Json]>([
      ['its address', { url: `https://hooks.example.com/${reference}` }],
      ['a header', { headers: { Authorization: `Bearer ${reference}` } }],
      ['its body', { body: { nested: [{ token: reference }] } }],
      ['a header, with brackets', { headers: { 'X-Token': `{{ .secrets["${NAME}"] }}` } }],
    ])('a published workflow names it in %s: WORKFLOW_IN_USE', async (_where, config) => {
      const admin = await withSecret();
      await world.seedWorkflows(admin.tenantId, oneWebhook({}), {
        ...oneWebhook(config),
        identifier: WORKFLOW,
      });

      const refused = await answer(secrets.delete(admin, { name: NAME }));

      expect(refused).toMatchObject({
        code: 'WORKFLOW_IN_USE',
        details: { reason: 'secret_in_use', workflow: WORKFLOW },
      });
      expect(JSON.stringify(refused)).not.toContain(NAME);
      expect(await namesIn(admin.tenantId)).toEqual([NAME]);
      expect((await world.events()).security).toEqual([]);
    });

    it('one published trigger is enough, of any type', async () => {
      const { admin } = await world.openTenant();
      // Its event and its schedule are published.
      const definition = definitionOf({ published: false });
      await world.workflows.create(admin, { definition });
      expect(await answer(secrets.delete(admin, { name: 'DEPLOY' }))).toMatchObject({
        code: 'WORKFLOW_IN_USE',
        details: { reason: 'secret_in_use', workflow: WORKFLOW },
      });
    });

    it('with no published trigger it is deleted', async () => {
      const admin = await withSecret();
      const headers = { Authorization: reference };
      const definition = oneWebhook({ headers }, { published: false });
      await world.seedWorkflows(admin.tenantId, definition);
      await secrets.delete(admin, { name: NAME });
      expect(await namesIn(admin.tenantId)).toEqual([]);
    });

    it('another name, a text and another organization do not count', async () => {
      const admin = await withSecret();
      const config = { body: { text: NAME, token: `{{ .secrets.${NAME}_2 }}` } };
      await world.seedWorkflows(admin.tenantId, oneWebhook(config));
      await world.seedWorkflows(world.newTenant(), oneWebhook({ body: reference }));
      await secrets.delete(admin, { name: NAME });
      expect(await namesIn(admin.tenantId)).toEqual([]);
    });

    it('only the current version counts', async () => {
      const { admin, tenantId } = await world.openTenant();
      const definition = definitionOf();
      await world.workflows.create(admin, { definition });
      // A run keeps the first version.
      await world.seedRuns(tenantId, WORKFLOW);
      const nodes = (definition['nodes'] as readonly Json[]).map((node) =>
        node['identifier'] === 'deploy' ? webhook('deploy') : node,
      );
      await world.workflows.update(admin, {
        workflow: WORKFLOW,
        definition: { ...definition, nodes },
        expectedVersion: 1,
      });
      expect((await world.stored(tenantId)).versions).toHaveLength(2);

      await secrets.delete(admin, { name: 'DEPLOY' });
      expect(await namesIn(tenantId)).toEqual([]);
    });
  });
});

describe('the signing key (task 7.2)', () => {
  it('is made here, stored locked and shown once', async () => {
    const admin = person(world.newTenant());
    const { key, ...rest } = await secrets.rotateSigningKey(admin, {});

    expect(key).toMatch(KEY_PATTERN);
    expect(rest).toEqual({});
    const rows = await world.secretRows(admin.tenantId);
    expect(rows).toMatchObject([{ kind: 'signing_key', name: 'default', key_id: publicKey.keyId }]);
    expect(valueOf(rows[0])).toBe(key);
    expect(JSON.stringify(await secrets.list(admin, {}))).not.toContain(key);
    expect((await world.events()).security).toEqual([securityEvent('signing_key_rotated', admin)]);
    expect(await world.telemetry()).not.toContain(key.slice(6));
  });

  it('a new one replaces it', async () => {
    const admin = person(world.newTenant());
    const other = person(admin.tenantId);
    const first = await secrets.rotateSigningKey(admin, {});
    const second = await secrets.rotateSigningKey(other, {});

    expect(second.key).not.toBe(first.key);
    const rows = await world.secretRows(admin.tenantId);
    expect(rows).toHaveLength(1);
    expect(valueOf(rows[0])).toBe(second.key);
    expect((await secrets.list(admin, {})).signingKey).toMatchObject({
      createdBy: { type: 'user', id: admin.actor.id },
      updatedBy: { type: 'user', id: other.actor.id },
    });
  });
});

describe('No answer has a value (task 7.2)', () => {
  it('neither the operations, nor their errors, nor the telemetry', async () => {
    const admin = person(world.newTenant());
    const seen: unknown[] = [];
    seen.push(await secrets.set(admin, { name: NAME, value: VALUE }));
    seen.push(await secrets.set(admin, { name: NAME, value: VALUE }));
    seen.push(await secrets.list(admin, {}));
    seen.push(await answer(secrets.set(admin, { name: 'not a name', value: VALUE })));
    seen.push(await answer(secrets.set(admin, { name: NAME, value: VALUE.repeat(500) })));
    seen.push(await answer(withoutKey.set(admin, { name: NAME, value: VALUE })));
    seen.push(await secrets.delete(admin, { name: NAME }));

    const telemetry = await world.telemetry();
    for (const text of [JSON.stringify(seen), telemetry]) {
      for (const form of ['utf8', 'base64', 'base64url', 'hex'] as const) {
        expect(text).not.toContain(Buffer.from(VALUE).toString(form));
      }
    }
    // The name is only in `list` and `set`.
    expect(telemetry).not.toContain(NAME);
    for (const operation of ['set', 'list', 'delete']) {
      expect(telemetry).toContain(`"workflowSecrets.${operation}"`);
    }
  });

  it('nor the row that is stored', async () => {
    const { tenantId } = await withSecret();
    for (const { wrapped_key: wrapped, nonce, ciphertext } of await world.secretRows(tenantId)) {
      expect(Buffer.concat([wrapped, nonce, ciphertext]).includes(VALUE)).toBe(false);
    }
  });
});

describe('an environment without the key of the secrets (task 7.2)', () => {
  it('sets and rotates nothing, and says so in the list', async () => {
    const admin = await withSecret();
    const before = await world.secretRows(admin.tenantId);

    for (const call of [
      () => withoutKey.set(admin, { name: NAME, value: VALUE }),
      () => withoutKey.set(admin, { name: 'another', value: VALUE }),
      () => withoutKey.rotateSigningKey(admin, {}),
    ]) {
      expect(await answer(call())).toMatchObject({
        code: 'WORKFLOW_NOT_AVAILABLE',
        details: { reason: 'secrets_not_configured' },
      });
    }
    expect(await world.secretRows(admin.tenantId)).toEqual(before);
    expect((await world.events()).security).toEqual([]);
    expect(await withoutKey.list(admin, {})).toMatchObject({
      items: [{ name: NAME }],
      signingKey: null,
      available: false,
    });
  });
});

describe('who may use them (task 7.2)', () => {
  it.each(['user', 'agent'] as const)('A member (%s): AUTH_FORBIDDEN', async (type) => {
    const { tenantId } = await withSecret();
    const before = await world.secretRows(tenantId);
    const member = person(tenantId, { role: 'member', type });
    for (const call of [
      () => secrets.list(member, {}),
      () => secrets.set(member, { name: 'another', value: VALUE }),
      () => secrets.set(member, { name: NAME, value: VALUE }),
      () => secrets.delete(member, { name: NAME }),
      () => secrets.rotateSigningKey(member, {}),
    ]) {
      expect(await codeOf(call())).toBe('AUTH_FORBIDDEN');
    }
    expect(await world.secretRows(tenantId)).toEqual(before);
    expect((await world.events()).security).toEqual([]);
  });

  it('Another organization: its secret looks as if it did not exist', async () => {
    const { tenantId } = await withSecret();
    const before = await world.secretRows(tenantId);
    const stranger = person(world.newTenant());

    const theirs = await answer(secrets.delete(stranger, { name: NAME }));
    expect(theirs).toMatchObject({ code: NOT_FOUND });
    expect(theirs).toEqual(await answer(secrets.delete(stranger, { name: 'nobody-has-it' })));
    expect((await secrets.list(stranger, {})).items).toEqual([]);
    // The same name is another secret there.
    await secrets.set(stranger, { name: NAME, value: `${VALUE}, of another` });
    await secrets.rotateSigningKey(stranger, {});
    expect(await world.secretRows(tenantId)).toEqual(before);
  });

  it('nobody without a context', async () => {
    for (const call of [
      () => secrets.list({}, {}),
      () => secrets.set({}, { name: NAME, value: VALUE }),
      () => secrets.delete({}, { name: NAME }),
      () => secrets.rotateSigningKey({}, {}),
    ]) {
      expect(await codeOf(call())).toBe('CATALOG_CONTEXT_REQUIRED');
    }
  });
});

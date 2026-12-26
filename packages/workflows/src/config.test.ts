/**
 * Unit tests for tasks 7.2 and 8.2 of 006-workflow-engine-core (design D10, D11): the keys that the
 * API and the worker read from their variables. The API locks a secret and cannot open it. Every key
 * is made for the run.
 */
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import {
  createCallbackToken,
  readCallbackKeys,
  readCallbackToken,
  type CallbackKeys,
} from './callbacks/token.js';
import { parseWorkflowApiKeys, parseWorkflowWorkerKeys } from './config.js';
import { callbackKeyText, vaultPair } from './secrets/__fixtures__/keys.js';
import { lockSecret, openSecret, readPublicKey, type SecretPlace } from './secrets/vault.js';

type Env = Readonly<Record<string, string | undefined>>;

const OLD = vaultPair();
const NEW = vaultPair();
const CALLBACK = callbackKeyText();
const CALLBACK_PREVIOUS = callbackKeyText();

const API = { WORKFLOW_SECRETS_PUBLIC_KEY: NEW.publicKey, WORKFLOW_CALLBACK_KEY: CALLBACK };
const WORKER = { WORKFLOW_SECRETS_PRIVATE_KEY: NEW.privateKey, WORKFLOW_CALLBACK_KEY: CALLBACK };

const PLACE: SecretPlace = { tenantId: 'tenant-a', kind: 'secret', name: 'DEPLOY' };
const VALUE = 'a value only for this test';
const NOW = new Date('2026-12-01T10:00:00Z');
const CLAIMS = {
  tenantId: 'tenant-a',
  runId: '7d1f1c52-5a0e-4d0c-9f0a-0d6d1b6b7a01',
  nodeRunId: '7d1f1c52-5a0e-4d0c-9f0a-0d6d1b6b7a02',
  expiresAt: new Date('2026-12-01T11:00:00Z'),
};

const oneLine = (pem: string): string => pem.replaceAll('\n', '\\n');

/** Whether `keys` accept a token that was signed with this key. */
const accepts = (keys: CallbackKeys, key: string): boolean =>
  readCallbackToken(createCallbackToken(CLAIMS, readCallbackKeys(key)), keys, NOW) !== undefined;

/** The variables that a refusal names. It has no part of a value. */
function refusedFor(parse: (env: Env) => unknown, env: Env): string[] {
  let error: unknown;
  try {
    parse(env);
  } catch (thrown: unknown) {
    error = thrown;
  }
  expect(error).toBeInstanceOf(Error);
  const shown = inspect(error, { depth: 10 });
  for (const value of Object.values(env)) {
    const lines = (value ?? '').split(/\\n|\n/);
    for (const line of lines.filter((text) => text.length >= 8 && !text.startsWith('-----'))) {
      expect(shown).not.toContain(line);
    }
  }
  return (error as Error).message.match(/WORKFLOW_[A-Z_]+/g) ?? [];
}

describe('the keys of the API', () => {
  it('are null with none of the variables', () => {
    expect(parseWorkflowApiKeys({})).toBeNull();
    expect(parseWorkflowApiKeys({ DATABASE_URL: 'unrelated' })).toBeNull();
    // An empty variable is not set, as in the rest of the API.
    const empty = { WORKFLOW_SECRETS_PUBLIC_KEY: '', WORKFLOW_CALLBACK_KEY: '' };
    expect(parseWorkflowApiKeys(empty)).toBeNull();
  });

  it.each([
    ['in its lines', NEW.publicKey],
    ['in one line', oneLine(NEW.publicKey)],
  ])('are the public key, %s, and the key of the reports', (_how, publicKey) => {
    const keys = parseWorkflowApiKeys({ ...API, WORKFLOW_SECRETS_PUBLIC_KEY: publicKey });
    if (keys === null) throw new Error('there are no keys');

    expect(keys.secrets.keyId).toBe(readPublicKey(NEW.publicKey).keyId);
    expect(keys.secrets.key.type).toBe('public');
    const locked = lockSecret(PLACE, VALUE, keys.secrets);
    expect(openSecret(PLACE, locked, parseWorkflowWorkerKeys(WORKER).secrets)).toBe(VALUE);
    expect(accepts(keys.callbacks, CALLBACK)).toBe(true);
    expect(accepts(keys.callbacks, CALLBACK_PREVIOUS)).toBe(false);
  });

  it('accept the previous key of the reports while it rotates', () => {
    const keys = parseWorkflowApiKeys({
      ...API,
      WORKFLOW_CALLBACK_KEY_PREVIOUS: CALLBACK_PREVIOUS,
    });
    if (keys === null) throw new Error('there are no keys');
    expect(accepts(keys.callbacks, CALLBACK)).toBe(true);
    expect(accepts(keys.callbacks, CALLBACK_PREVIOUS)).toBe(true);
    expect(accepts(keys.callbacks, callbackKeyText())).toBe(false);
  });

  it.each(['WORKFLOW_SECRETS_PUBLIC_KEY', 'WORKFLOW_CALLBACK_KEY'] as const)(
    'one alone is refused, and the error names the missing one: %s',
    (missing) => {
      for (const value of [undefined, '']) {
        expect(refusedFor(parseWorkflowApiKeys, { ...API, [missing]: value })).toContain(missing);
      }
    },
  );

  it.each(['WORKFLOW_SECRETS_PRIVATE_KEY', 'WORKFLOW_SECRETS_PRIVATE_KEY_PREVIOUS'])(
    'What each process receives: the API does not start with %s',
    (name) => {
      for (const others of [API, {}]) {
        const env = { ...others, [name]: OLD.privateKey };
        expect(refusedFor(parseWorkflowApiKeys, env)).toContain(name);
      }
    },
  );

  it.each<[string, string, string]>([
    ['WORKFLOW_SECRETS_PUBLIC_KEY', 'a private key', NEW.privateKey],
    ['WORKFLOW_SECRETS_PUBLIC_KEY', 'a private key in one line', oneLine(NEW.privateKey)],
    ['WORKFLOW_SECRETS_PUBLIC_KEY', 'other text', 'this is not a key at all'],
    ['WORKFLOW_CALLBACK_KEY', 'a short key', randomBytes(31).toString('base64')],
    ['WORKFLOW_CALLBACK_KEY', 'other text', 'this is not a key at all'],
    ['WORKFLOW_CALLBACK_KEY_PREVIOUS', 'a short key', randomBytes(31).toString('base64')],
  ])('%s with %s is refused by its name', (name, _what, value) => {
    expect(refusedFor(parseWorkflowApiKeys, { ...API, [name]: value })).toContain(name);
  });
});

describe('the keys of the worker', () => {
  it.each([
    ['in its lines', NEW.privateKey],
    ['in one line', oneLine(NEW.privateKey)],
  ])('are the private key, %s, and the key of the reports', (_how, privateKey) => {
    const keys = parseWorkflowWorkerKeys({ ...WORKER, WORKFLOW_SECRETS_PRIVATE_KEY: privateKey });
    const { keyId } = readPublicKey(NEW.publicKey);
    expect(keys.secrets.currentKeyId).toBe(keyId);
    expect([...keys.secrets.keys.keys()]).toEqual([keyId]);
    expect(accepts(keys.callbacks, CALLBACK)).toBe(true);
    expect(accepts(keys.callbacks, CALLBACK_PREVIOUS)).toBe(false);
  });

  it('have the previous ones while they rotate', () => {
    const keys = parseWorkflowWorkerKeys({
      ...WORKER,
      WORKFLOW_SECRETS_PRIVATE_KEY_PREVIOUS: oneLine(OLD.privateKey),
      WORKFLOW_CALLBACK_KEY_PREVIOUS: CALLBACK_PREVIOUS,
    });
    expect(keys.secrets.currentKeyId).toBe(readPublicKey(NEW.publicKey).keyId);
    for (const { publicKey } of [OLD, NEW]) {
      const locked = lockSecret(PLACE, VALUE, readPublicKey(publicKey));
      expect(openSecret(PLACE, locked, keys.secrets)).toBe(VALUE);
    }
    expect(accepts(keys.callbacks, CALLBACK_PREVIOUS)).toBe(true);
  });

  it.each(['WORKFLOW_SECRETS_PRIVATE_KEY', 'WORKFLOW_CALLBACK_KEY'] as const)(
    'are refused without %s',
    (missing) => {
      for (const value of [undefined, '']) {
        const env = { ...WORKER, [missing]: value };
        expect(refusedFor(parseWorkflowWorkerKeys, env)).toContain(missing);
      }
      expect(refusedFor(parseWorkflowWorkerKeys, {})).toContain(missing);
    },
  );

  it.each<[string, string, string]>([
    ['WORKFLOW_SECRETS_PRIVATE_KEY', 'the public key', NEW.publicKey],
    ['WORKFLOW_SECRETS_PRIVATE_KEY', 'other text', 'this is not a key at all'],
    ['WORKFLOW_SECRETS_PRIVATE_KEY_PREVIOUS', 'other text', 'this is not a key at all'],
    ['WORKFLOW_CALLBACK_KEY', 'a short key', randomBytes(31).toString('base64')],
    ['WORKFLOW_CALLBACK_KEY_PREVIOUS', 'other text', 'this is not a key at all'],
  ])('%s with %s is refused by its name', (name, _what, value) => {
    expect(refusedFor(parseWorkflowWorkerKeys, { ...WORKER, [name]: value })).toContain(name);
  });
});

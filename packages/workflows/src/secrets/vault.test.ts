/**
 * Unit tests for task 7.1 of openspec/changes/archive/2026-12-26-006-workflow-engine-core (design D11): "A row that was
 * moved", the signing key in the place of a secret, and "Another key of the environment".
 */
import { constants, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import {
  lockSecret,
  openSecret,
  readPrivateKeys,
  readPublicKey,
  relockSecret,
  SecretNotOpenedError,
  type LockedSecret,
  type SecretPlace,
} from './vault.js';

const publicKeyEncoding = { type: 'spki', format: 'pem' } as const;
const privateKeyEncoding = { type: 'pkcs8', format: 'pem' } as const;
const rsa = (modulusLength: number) =>
  generateKeyPairSync('rsa', { modulusLength, publicKeyEncoding, privateKeyEncoding });

const OLD = rsa(3072);
const NEW = rsa(3072);
const SMALL = rsa(2048);
const CURVE = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
  publicKeyEncoding,
  privateKeyEncoding,
});

const oldPublic = readPublicKey(OLD.publicKey);
const newPublic = readPublicKey(NEW.publicKey);
const onlyOld = readPrivateKeys(OLD.privateKey);
const onlyNew = readPrivateKeys(NEW.privateKey);
const both = readPrivateKeys(NEW.privateKey, OLD.privateKey);

const VALUE = 'sécret-value-7f3a';
const PLACE: SecretPlace = { tenantId: 'tenant-a', kind: 'secret', name: 'DEPLOY_TOKEN' };

function thrownBy(run: () => unknown): Error {
  try {
    run();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(Error);
    return error as Error;
  }
  throw new Error('It was accepted');
}

function expectNotOpened(run: () => unknown): void {
  const error = thrownBy(run);
  expect(error).toBeInstanceOf(SecretNotOpenedError);
  expect(inspect(error)).not.toContain(VALUE);
}

describe('the keys', () => {
  it('have the same name in the two halves of a pair, and another in another pair', () => {
    expect(onlyOld.currentKeyId).toBe(oldPublic.keyId);
    expect(both.currentKeyId).toBe(newPublic.keyId);
    expect(oldPublic.keyId).not.toBe(newPublic.keyId);
  });

  const garbage = 'marker-7f3a, not a key';
  it.each<[string, string, (pem: string) => unknown]>([
    ['a public key of 2048 bits', SMALL.publicKey, readPublicKey],
    ['a public key that is not RSA', CURVE.publicKey, readPublicKey],
    ['a private key as the public one', NEW.privateKey, readPublicKey],
    ['other text as the public one', garbage, readPublicKey],
    ['a private key of 2048 bits', SMALL.privateKey, readPrivateKeys],
    ['a private key that is not RSA', CURVE.privateKey, readPrivateKeys],
    ['the public key as the private one', NEW.publicKey, readPrivateKeys],
    ['other text as the private one', garbage, readPrivateKeys],
    [
      'a previous one of 2048 bits',
      SMALL.privateKey,
      (pem) => readPrivateKeys(NEW.privateKey, pem),
    ],
    ['other text as the previous one', garbage, (pem) => readPrivateKeys(NEW.privateKey, pem)],
  ])('refuses %s, and shows nothing of it', (_what, pem, read) => {
    const shown = inspect(thrownBy(() => read(pem)));
    const lines = pem.split('\n').filter((line) => line !== '' && !line.startsWith('-----'));
    for (const line of lines) expect(shown).not.toContain(line);
  });
});

describe('locking and opening', () => {
  it.each([
    ['a secret', PLACE, VALUE],
    ['a signing key', { ...PLACE, kind: 'signing_key' as const }, 'whsec_AAAA'],
    ['8 KiB', PLACE, 'x'.repeat(8192)],
  ])('opens %s in its place', (_what, place, value) => {
    const locked = lockSecret(place, value, newPublic);
    expect(locked.keyId).toBe(newPublic.keyId);
    expect(openSecret(place, locked, onlyNew)).toBe(value);
  });

  it('wraps a new AES-256 key each time with RSA-OAEP-256, and ends with the tag', () => {
    const locks = [lockSecret(PLACE, VALUE, newPublic), lockSecret(PLACE, VALUE, newPublic)];
    const keys = locks.map(({ wrappedKey, ciphertext }) => {
      expect(ciphertext).toHaveLength(Buffer.byteLength(VALUE) + 16);
      const padding = constants.RSA_PKCS1_OAEP_PADDING;
      return privateDecrypt({ key: NEW.privateKey, padding, oaepHash: 'sha256' }, wrappedKey);
    });
    for (const key of keys) expect(key).toHaveLength(32);
    expect(keys[0]).not.toEqual(keys[1]);
    expect(locks[0]?.nonce).not.toEqual(locks[1]?.nonce);
    expect(locks[0]?.ciphertext).not.toEqual(locks[1]?.ciphertext);
  });
});

const flip = (bytes: Buffer, at: number) => {
  const copy = Buffer.from(bytes);
  copy.writeUInt8(copy.readUInt8(at) ^ 1, at);
  return copy;
};

/** With the old key, so that locking it again has work to do. */
const LOCKED = lockSecret(PLACE, VALUE, oldPublic);

describe.each<[string, (place: SecretPlace, locked: LockedSecret) => unknown]>([
  ['openSecret', (place, locked) => openSecret(place, locked, both)],
  ['relockSecret', (place, locked) => relockSecret(place, locked, both)],
])('%s', (_name, run) => {
  it.each<[string, Partial<SecretPlace>]>([
    ['another organization', { tenantId: 'tenant-b' }],
    ['another name', { name: 'OTHER_TOKEN' }],
    ['the place of the signing key', { kind: 'signing_key' }],
  ])('A row that was moved to %s does not open', (_where, change) => {
    expectNotOpened(() => run({ ...PLACE, ...change }, LOCKED));
  });

  it.each(['', ':'])(
    'A row that was moved does not open when its place joins alike with %j',
    (by) => {
      const from: SecretPlace = { tenantId: `a${by}secret`, kind: 'secret', name: 'b' };
      const to: SecretPlace = { tenantId: 'a', kind: 'secret', name: `secret${by}b` };
      expectNotOpened(() => run(to, lockSecret(from, VALUE, oldPublic)));
    },
  );

  it.each<[string, Partial<LockedSecret>]>([
    ['name of the key', { keyId: `${LOCKED.keyId}0` }],
    ['name of the key, for the other one', { keyId: newPublic.keyId }],
    ['wrapped key', { wrappedKey: flip(LOCKED.wrappedKey, 9) }],
    ['nonce', { nonce: flip(LOCKED.nonce, 0) }],
    ['text', { ciphertext: flip(LOCKED.ciphertext, 0) }],
    ['tag', { ciphertext: flip(LOCKED.ciphertext, LOCKED.ciphertext.length - 1) }],
    ['length', { ciphertext: LOCKED.ciphertext.subarray(0, 4) }],
  ])('does not open with a change in the %s', (part, change) => {
    // With the name of the current key there is nothing to lock again, so only opening finds it.
    if (part.endsWith('the other one')) {
      expectNotOpened(() => openSecret(PLACE, { ...LOCKED, ...change }, both));
    } else {
      expectNotOpened(() => run(PLACE, { ...LOCKED, ...change }));
    }
  });
});

describe('Another key of the environment', () => {
  it('works with the old one, and is stored with the new one', () => {
    expect(openSecret(PLACE, LOCKED, both)).toBe(VALUE);
    const again = relockSecret(PLACE, LOCKED, both);
    if (again === undefined) throw new Error('It was not locked again');
    expect(again).toMatchObject({
      keyId: newPublic.keyId,
      nonce: LOCKED.nonce,
      ciphertext: LOCKED.ciphertext,
    });
    expect(openSecret(PLACE, again, onlyNew)).toBe(VALUE);
    expectNotOpened(() => openSecret(PLACE, again, onlyOld));
    expect(relockSecret(PLACE, again, both)).toBeUndefined();
  });

  it('does not open with a key that is not there', () => {
    expectNotOpened(() => openSecret(PLACE, LOCKED, onlyNew));
    expectNotOpened(() => relockSecret(PLACE, LOCKED, onlyNew));
  });
});

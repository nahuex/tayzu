/**
 * Locks and opens the secrets of a tenant (006 design D11). Each has its own AES-256-GCM key, which
 * is locked with a public key of the environment: the API has only that one, and cannot open it.
 */
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  type KeyObject,
} from 'node:crypto';

const CIPHER = 'aes-256-gcm';
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const MIN_RSA_BITS = 3072;
const OAEP = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' } as const;

/** Where a secret belongs. One that is moved does not open. */
export interface SecretPlace {
  readonly tenantId: string;
  readonly kind: 'secret' | 'signing_key';
  readonly name: string;
}

/** The only name of its kind. */
export const SIGNING_KEY_NAME = 'default';

export interface LockedSecret {
  /** Of the key of the environment that opens `wrappedKey`. */
  readonly keyId: string;
  readonly wrappedKey: Buffer;
  readonly nonce: Buffer;
  /** With the tag at its end. */
  readonly ciphertext: Buffer;
}

export interface PublicVaultKey {
  readonly keyId: string;
  readonly key: KeyObject;
}

export interface PrivateVaultKeys {
  readonly currentKeyId: string;
  readonly keys: ReadonlyMap<string, KeyObject>;
}

/** It never says why: another place, a changed byte and another key look the same. */
export class SecretNotOpenedError extends Error {
  constructor() {
    super('A secret could not be opened');
    this.name = 'SecretNotOpenedError';
  }
}

function readKey(pem: string, read: (pem: string) => KeyObject): KeyObject {
  let key: KeyObject | undefined;
  try {
    key = read(pem);
  } catch {
    // The error of Node can have a part of the text.
  }
  const bits = key?.asymmetricKeyDetails?.modulusLength ?? 0;
  if (key?.asymmetricKeyType !== 'rsa' || bits < MIN_RSA_BITS) {
    throw new Error(`The key of the secrets must be RSA of at least ${String(MIN_RSA_BITS)} bits`);
  }
  return key;
}

function keyIdOf(publicKey: KeyObject): string {
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('base64url').slice(0, 22);
}

export function readPublicKey(pem: string): PublicVaultKey {
  // `createPublicKey` takes a private key too, which must never be where the public one goes.
  if (pem.includes('PRIVATE KEY')) throw new Error('The API must have only the public key');
  const key = readKey(pem, createPublicKey);
  return { keyId: keyIdOf(key), key };
}

/** `previous` opens what was locked before a rotation. */
export function readPrivateKeys(current: string, previous?: string): PrivateVaultKeys {
  const keys = [current, ...(previous === undefined ? [] : [previous])].map(
    (pem): [string, KeyObject] => {
      const key = readKey(pem, createPrivateKey);
      return [keyIdOf(createPublicKey(key)), key];
    },
  );
  return { currentKeyId: keys[0]?.[0] ?? '', keys: new Map(keys) };
}

function placeData({ tenantId, kind, name }: SecretPlace): Buffer {
  return Buffer.from(JSON.stringify([tenantId, kind, name]));
}

export function lockSecret(place: SecretPlace, value: string, key: PublicVaultKey): LockedSecret {
  const own = randomBytes(KEY_BYTES);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER, own, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(placeData(place));
  const ciphertext = [cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()];
  return {
    keyId: key.keyId,
    wrappedKey: publicEncrypt({ key: key.key, ...OAEP }, own),
    nonce,
    ciphertext: Buffer.concat(ciphertext),
  };
}

/** The secret and its own key. */
function open(
  place: SecretPlace,
  { keyId, wrappedKey, nonce, ciphertext }: LockedSecret,
  { keys }: PrivateVaultKeys,
): { value: string; own: Buffer } {
  const key = keys.get(keyId);
  if (key === undefined) throw new SecretNotOpenedError();
  try {
    const own = privateDecrypt({ key, ...OAEP }, wrappedKey);
    const decipher = createDecipheriv(CIPHER, own, nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(placeData(place));
    decipher.setAuthTag(ciphertext.subarray(-TAG_BYTES));
    const value = [decipher.update(ciphertext.subarray(0, -TAG_BYTES)), decipher.final()];
    return { value: Buffer.concat(value).toString('utf8'), own };
  } catch {
    throw new SecretNotOpenedError();
  }
}

export function openSecret(
  place: SecretPlace,
  locked: LockedSecret,
  keys: PrivateVaultKeys,
): string {
  return open(place, locked, keys).value;
}

/** Locks its own key with the current one. Undefined when it already is. */
export function relockSecret(
  place: SecretPlace,
  locked: LockedSecret,
  keys: PrivateVaultKeys,
): LockedSecret | undefined {
  if (locked.keyId === keys.currentKeyId) return undefined;
  const { own } = open(place, locked, keys);
  const current = keys.keys.get(keys.currentKeyId);
  if (current === undefined) throw new SecretNotOpenedError();
  const wrappedKey = publicEncrypt({ key: createPublicKey(current), ...OAEP }, own);
  return { ...locked, keyId: keys.currentKeyId, wrappedKey };
}

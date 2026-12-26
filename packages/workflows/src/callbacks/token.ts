/** The token of a webhook that reports back (006 design D10): it is good for one node of one run. */
import { createHmac, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

const VERSION = 'wcb1';
const MIN_KEY_BYTES = 32;
const MAX_LENGTH = 1_000;

export interface CallbackClaims {
  readonly tenantId: string;
  readonly runId: string;
  /** One attempt of one node. */
  readonly nodeRunId: string;
  readonly expiresAt: Date;
}

export interface CallbackKeys {
  readonly current: Buffer;
  /** The one before a rotation: a run can wait 30 days. */
  readonly previous?: Buffer;
}

const claimsSchema = z.strictObject({
  t: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  r: z.uuid(),
  n: z.uuid(),
  e: z.int().positive(),
});

function readKey(text: string): Buffer {
  const key = Buffer.from(text, 'base64');
  if (key.length < MIN_KEY_BYTES || key.toString('base64') !== text) {
    throw new Error(
      `The key of the reports must be base64 of at least ${String(MIN_KEY_BYTES)} bytes`,
    );
  }
  return key;
}

export function readCallbackKeys(current: string, previous?: string): CallbackKeys {
  return {
    current: readKey(current),
    ...(previous !== undefined && { previous: readKey(previous) }),
  };
}

const sign = (text: string, key: Buffer) => createHmac('sha256', key).update(text).digest();

export function createCallbackToken(
  { tenantId, runId, nodeRunId, expiresAt }: CallbackClaims,
  { current }: CallbackKeys,
): string {
  const claims = { t: tenantId, r: runId, n: nodeRunId, e: expiresAt.getTime() };
  const signed = `${VERSION}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${signed}.${sign(signed, current).toString('base64url')}`;
}

/** Undefined for any token that is not good. It reads nothing before it checks the signature. */
export function readCallbackToken(
  token: string,
  { current, previous }: CallbackKeys,
  now: Date,
): CallbackClaims | undefined {
  if (token.length > MAX_LENGTH) return undefined;
  const [, signed, payload, signature] = /^(wcb1\.([\w-]+))\.([\w-]+)$/.exec(token) ?? [];
  if (signed === undefined || payload === undefined || signature === undefined) return undefined;

  const given = Buffer.from(signature, 'base64url');
  const isSignedWith = (key: Buffer) => {
    const expected = sign(signed, key);
    return given.length === expected.length && timingSafeEqual(given, expected);
  };
  // The last character of a base64 text has bits that mean nothing: only one form is good.
  if (given.toString('base64url') !== signature) return undefined;
  if (!isSignedWith(current) && (previous === undefined || !isSignedWith(previous)))
    return undefined;

  const claims = claimsSchema.safeParse(readJson(payload));
  if (!claims.success) return undefined;
  const { t, r, n, e } = claims.data;
  const expiresAt = new Date(e);
  return expiresAt > now ? { tenantId: t, runId: r, nodeRunId: n, expiresAt } : undefined;
}

function readJson(payload: string): unknown {
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
}

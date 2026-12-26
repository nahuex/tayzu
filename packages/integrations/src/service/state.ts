/**
 * The `state` that goes to GitHub and comes back with the person (004 design D2). It is signed and
 * not stored. Whose it is goes only into the signature, so no address has a session or a tenant.
 */
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

const LIFETIME_MS = 10 * 60_000;
/** A random part, when it ends in epoch milliseconds, and the signature. */
const STATE = /^([\w-]{22})\.(\d{1,15})\.([\w-]{43})$/;

export interface StateOwner {
  readonly tenantId: string;
  readonly personId: string;
  readonly sessionId: string;
}

/** A key only for this use, so the session secret itself never signs a `state`. */
export function deriveStateKey(sessionSecret: string): Uint8Array {
  return new Uint8Array(
    hkdfSync('sha256', sessionSecret, '', 'tayzu.integrations.connection-state', 32),
  );
}

function signatureOf(
  key: Uint8Array,
  nonce: string,
  expiresAt: string,
  { tenantId, personId, sessionId }: StateOwner,
): string {
  // As JSON, so the same text divided in another way is another content.
  const content = JSON.stringify([nonce, expiresAt, tenantId, personId, sessionId]);
  return createHmac('sha256', key).update(content).digest('base64url');
}

export function signState(key: Uint8Array, owner: StateOwner, now: Date): string {
  const nonce = randomBytes(16).toString('base64url');
  const expiresAt = String(now.getTime() + LIFETIME_MS);
  return `${nonce}.${expiresAt}.${signatureOf(key, nonce, expiresAt, owner)}`;
}

export function verifyState(key: Uint8Array, state: string, owner: StateOwner, now: Date): boolean {
  const [, nonce, expiresAt, signature] = STATE.exec(state) ?? [];
  if (nonce === undefined || expiresAt === undefined || signature === undefined) return false;
  const expected = signatureOf(key, nonce, expiresAt, owner);
  // Both have 43 ASCII characters. As text, because two texts can decode to the same bytes.
  return (
    timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) &&
    now.getTime() < Number(expiresAt)
  );
}

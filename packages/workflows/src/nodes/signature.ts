/** The signature of a request, with the format of Standard Webhooks (006 design D9). */
import { createHmac, randomBytes } from 'node:crypto';

const KEY_PREFIX = 'whsec_';
const KEY_BYTES = 32;

export interface SignRequestInput {
  readonly id: string;
  /** In seconds. */
  readonly timestamp: number;
  readonly body: string;
  /** Of `createSigningKey`. */
  readonly key: string;
}

export function createSigningKey(): string {
  return `${KEY_PREFIX}${randomBytes(KEY_BYTES).toString('base64')}`;
}

/** The value of `webhook-signature`. */
export function signRequest({ id, timestamp, body, key }: SignRequestInput): string {
  const secret = Buffer.from(key.slice(KEY_PREFIX.length), 'base64');
  const signature = createHmac('sha256', secret).update(`${id}.${String(timestamp)}.${body}`);
  return `v1,${signature.digest('base64')}`;
}

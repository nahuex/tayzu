/** Unit tests for task 6.5 of openspec/changes/archive/2026-12-26-006-workflow-engine-core (design D9): "The signature". */
import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { createSigningKey, signRequest } from './signature.js';

const keyOf = (text: string) => `whsec_${Buffer.from(text).toString('base64')}`;

const EXAMPLE = {
  id: 'msg_example',
  timestamp: 1614265330,
  body: '{"test": 2432232314}',
  key: keyOf('an example key for a test'),
};
/** Of `openssl dgst -sha256 -hmac`, over `id.timestamp.body` as the specification says. */
const SIGNATURE = 'v1,UTaWK1b3RS8ktG5OeY3TaEiM2ktDkim8qqotQq7gtGY=';

/** What a receiver calculates, from the specification. */
function expected({ id, timestamp, body, key }: typeof EXAMPLE): string {
  const hmac = createHmac('sha256', Buffer.from(key.slice('whsec_'.length), 'base64'));
  return `v1,${hmac.update(`${id}.${String(timestamp)}.${body}`, 'utf8').digest('base64')}`;
}

describe('The signature', () => {
  it('is the one that another program calculates', () => {
    expect(signRequest(EXAMPLE)).toBe(SIGNATURE);
  });

  it.each<[string, Partial<typeof EXAMPLE>]>([
    ['id', { id: 'msg_examplf' }],
    ['timestamp', { timestamp: 1614265331 }],
    ['body', { body: '{"test": 2432232315}' }],
    ['key', { key: keyOf('an example key for a tesu') }],
  ])('is another with one byte changed in the %s', (_part, change) => {
    const request = { ...EXAMPLE, ...change };
    expect(signRequest(request)).not.toBe(SIGNATURE);
    expect(signRequest(request)).toBe(expected(request));
  });

  it('signs the UTF-8 of the body with a new key', () => {
    const request = { ...EXAMPLE, body: '{"name":"año 🚀"}', key: createSigningKey() };
    expect(signRequest(request)).toBe(expected(request));
  });
});

describe('createSigningKey', () => {
  it('gives 32 random bytes, others each time', () => {
    const keys = [createSigningKey(), createSigningKey()];
    for (const key of keys) expect(key).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(keys[0]).not.toBe(keys[1]);
  });
});

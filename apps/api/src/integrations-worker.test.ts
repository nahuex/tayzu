/**
 * Unit tests of the configuration of the integrations worker (task 9.1 of
 * 004-integrations-sdk-core, design D11): what it refuses before it connects to anything.
 *
 * `start(env)` of `./integrations-worker.js` rejects with an error that names a variable and never has
 * a value. The database of these tests does not exist, so a start that goes on fails there.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import { start } from './integrations-worker.js';

const secret = (): string => randomBytes(20).toString('hex');
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
});
const PASSWORDS = [secret(), secret()] as const;

/** All that it needs, and nothing else. */
const ENV = {
  PORT: '0',
  HOST: '127.0.0.1',
  DATABASE_URL: `postgres://tayzu_app:${PASSWORDS[0]}@127.0.0.1:1/invented?sslmode=verify-full`,
  INTEGRATIONS_DATABASE_URL: `postgres://tayzu_integrations:${PASSWORDS[1]}@127.0.0.1:1/invented?sslmode=verify-full`,
  CERBOS_ADDRESS: 'localhost:3593',
  GITHUB_APP_ID: '900100345',
  GITHUB_APP_PRIVATE_KEY: privateKey,
};
type Env = Readonly<Record<string, string | undefined>>;

const NAMES = [
  ...Object.keys(ENV),
  'GITHUB_APP_SLUG',
  'GITHUB_APP_CLIENT_ID',
  'GITHUB_APP_CLIENT_SECRET',
  'GITHUB_APP_WEBHOOK_SECRET',
];

/** What the error says and everything that a log could show of it, without any value. */
async function refusal(env: Env): Promise<string> {
  const error: unknown = await start(env).then(
    async (running) => {
      await running.close();
      throw new Error('expected a refusal');
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(Error);
  const { message, cause } = error as Error;
  const shown = `${message}\n${inspect(cause, { depth: null, showHidden: true })}`;
  const values = [env.GITHUB_APP_ID, env.GITHUB_APP_CLIENT_SECRET, env.GITHUB_APP_WEBHOOK_SECRET];
  for (const value of [...values, ...PASSWORDS, '127.0.0.1:1', 'PRIVATE KEY-----']) {
    if (value !== undefined && value.trim() !== '') expect(shown).not.toContain(value);
  }
  return message;
}

/** The variables that a message names. */
const named = (message: string): string[] =>
  [...new Set(message.match(/[A-Z][A-Z_]+/g) ?? [])].filter((word) => NAMES.includes(word));

describe('what the integrations worker needs (9.1)', () => {
  it.each(
    [
      'PORT',
      'DATABASE_URL',
      'INTEGRATIONS_DATABASE_URL',
      'CERBOS_ADDRESS',
      'GITHUB_APP_ID',
      'GITHUB_APP_PRIVATE_KEY',
    ].flatMap((name) => [undefined, '', '  '].map((value) => ({ name, value }))),
  )('$name is required: $value', async ({ name, value }) => {
    expect(named(await refusal({ ...ENV, [name]: value }))).toEqual([name]);
  });

  it('it names each of the two of GitHub when both are missing', async () => {
    const env = { ...ENV, GITHUB_APP_ID: undefined, GITHUB_APP_PRIVATE_KEY: undefined };
    const names = named(await refusal(env));
    // One at a time or both, and never one that it does not take.
    expect(names.length).toBeGreaterThan(0);
    expect(['GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY']).toEqual(expect.arrayContaining(names));
  });

  it('a private key that is not one', async () => {
    const env = { ...ENV, GITHUB_APP_PRIVATE_KEY: `not-a-key-${secret()}` };
    const message = await refusal(env);
    expect(named(message)).toEqual(['GITHUB_APP_PRIVATE_KEY']);
    expect(message).not.toContain('not-a-key');
  });

  it.each(['GITHUB_APP_CLIENT_SECRET', 'GITHUB_APP_WEBHOOK_SECRET'])(
    'does not start when it receives %s, which is only of the API',
    async (name) => {
      expect(named(await refusal({ ...ENV, [name]: secret() }))).toEqual([name]);
    },
  );

  it('does not start with the whole configuration of the API', async () => {
    const env = {
      ...ENV,
      GITHUB_APP_SLUG: 'tayzu-invented',
      GITHUB_APP_CLIENT_ID: 'invented-client',
      GITHUB_APP_CLIENT_SECRET: secret(),
      GITHUB_APP_WEBHOOK_SECRET: secret(),
    };
    expect(named(await refusal(env)).join()).toMatch(/CLIENT_SECRET|WEBHOOK_SECRET/);
  });

  it.each(
    ['DATABASE_URL', 'INTEGRATIONS_DATABASE_URL'].flatMap((name) =>
      ['', '?sslmode=require', '?sslmode=disable'].map((query) => ({ name, query })),
    ),
  )('$name without verified TLS is refused: "$query"', async ({ name, query }) => {
    const env: Env = ENV;
    const url = (env[name] ?? '').replace('?sslmode=verify-full', query);
    const message = await refusal({ ...ENV, [name]: url });
    expect(named(message)).toEqual([name]);
    expect(message).toContain('sslmode=verify-full');
  });
});

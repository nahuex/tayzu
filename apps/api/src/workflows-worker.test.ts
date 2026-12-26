/**
 * Unit tests of the configuration of the worker of the workflows (task 10.1 of
 * 006-workflow-engine-core, design D1, D10, D11): what it needs, and what it refuses before it connects
 * to anything. The scenario is "What each process receives" of `specs/platform-deployment/spec.md`;
 * its half of the API is in `config.test.ts`.
 *
 * `start(env)` of `./workflows-worker.js` rejects with an error that names a variable and never has a
 * value. The database of these tests does not exist, so a start that goes on fails there.
 */
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import {
  callbackKeyText,
  vaultPair,
} from '../../../packages/workflows/src/secrets/__fixtures__/keys.js';
import { start } from './workflows-worker.js';

type Env = Readonly<Record<string, string | undefined>>;

const secret = (): string => randomBytes(20).toString('hex');
const PASSWORDS = [secret(), secret()] as const;
const CALLBACK_HOST = 'api-51c8.example.com';
const { privateKey, publicKey } = vaultPair();

/** All that it needs, and nothing else. */
const ENV = {
  PORT: '0',
  HOST: '127.0.0.1',
  DATABASE_URL: `postgres://tayzu_app:${PASSWORDS[0]}@127.0.0.1:1/invented?sslmode=verify-full`,
  WORKFLOWS_DATABASE_URL: `postgres://tayzu_workflows:${PASSWORDS[1]}@127.0.0.1:1/invented?sslmode=verify-full`,
  CERBOS_ADDRESS: 'localhost:3593',
  WORKFLOW_CALLBACK_BASE_URL: `https://${CALLBACK_HOST}`,
  WORKFLOW_SECRETS_PRIVATE_KEY: privateKey,
  WORKFLOW_CALLBACK_KEY: callbackKeyText(),
};
const PREVIOUS = {
  WORKFLOW_SECRETS_PRIVATE_KEY_PREVIOUS: vaultPair().privateKey,
  WORKFLOW_CALLBACK_KEY_PREVIOUS: callbackKeyText(),
};
const GITHUB = [
  'GITHUB_APP_ID',
  'GITHUB_APP_PRIVATE_KEY',
  'GITHUB_APP_SLUG',
  'GITHUB_APP_CLIENT_ID',
  'GITHUB_APP_CLIENT_SECRET',
  'GITHUB_APP_WEBHOOK_SECRET',
  // One that does not exist today.
  'GITHUB_APP_INVENTED',
];
const NAMES = [...Object.keys(ENV), ...Object.keys(PREVIOUS), ...GITHUB];

/** What the error says, after checking that nothing a log could show of it has a value. */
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
  const shown = [message, inspect(cause), JSON.stringify(error)].join('\n');
  const values = [
    ...PASSWORDS,
    '127.0.0.1:1',
    'PRIVATE KEY-----',
    CALLBACK_HOST,
    env['WORKFLOW_CALLBACK_KEY'],
    env['WORKFLOW_CALLBACK_KEY_PREVIOUS'],
  ];
  for (const value of values) {
    if (value !== undefined && value.trim() !== '') expect(shown).not.toContain(value);
  }
  return message;
}

/** The variables that a message names. */
const named = (message: string): string[] =>
  [...new Set(message.match(/[A-Z][A-Z_]+/g) ?? [])].filter((word) => NAMES.includes(word));

describe('what the worker of the workflows needs (10.1)', () => {
  it.each([
    ['all that it needs', ENV],
    ['also the previous keys', { ...ENV, ...PREVIOUS }],
  ])('with %s, only the database stops it', async (_what, env) => {
    const message = await refusal(env);
    expect(named(message)).toEqual([]);
    expect(message).toMatch(/workflows worker/);
  });

  it.each(
    Object.keys(ENV)
      .filter((name) => name !== 'HOST')
      .flatMap((name) => [undefined, '', '  '].map((value) => ({ name, value }))),
  )('$name is required: $value', async ({ name, value }) => {
    expect(named(await refusal({ ...ENV, [name]: value }))).toEqual([name]);
  });

  it.each(['WORKFLOW_SECRETS_PRIVATE_KEY', 'WORKFLOW_SECRETS_PRIVATE_KEY_PREVIOUS'])(
    '%s that is not a private key',
    async (name) => {
      for (const value of [`not-a-key-${secret()}`, publicKey]) {
        const message = await refusal({ ...ENV, [name]: value });
        expect(named(message)).toEqual([name]);
        expect(message).not.toContain('not-a-key');
      }
    },
  );

  it.each(['WORKFLOW_CALLBACK_KEY', 'WORKFLOW_CALLBACK_KEY_PREVIOUS'])(
    '%s that is too short',
    async (name) => {
      const short = randomBytes(31).toString('base64');
      expect(named(await refusal({ ...ENV, [name]: short }))).toEqual([name]);
    },
  );

  it.each([
    ['no scheme', CALLBACK_HOST],
    ['http', `http://${CALLBACK_HOST}`],
    ['a path', `https://${CALLBACK_HOST}/v1/workflow-callbacks`],
    ['a query', `https://${CALLBACK_HOST}?a=1`],
    ['a user', `https://someone@${CALLBACK_HOST}`],
  ])('WORKFLOW_CALLBACK_BASE_URL with %s is refused', async (_what, value) => {
    expect(named(await refusal({ ...ENV, WORKFLOW_CALLBACK_BASE_URL: value }))).toEqual([
      'WORKFLOW_CALLBACK_BASE_URL',
    ]);
  });

  it.each(
    ['DATABASE_URL', 'WORKFLOWS_DATABASE_URL'].flatMap((name) =>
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

describe('What each process receives (10.1)', () => {
  it.each(GITHUB)('the worker of the workflows does not start with %s', async (name) => {
    const value = secret();
    const message = await refusal({ ...ENV, [name]: value });
    expect(named(message)).toEqual([name]);
    expect(message).not.toContain(value);
  });
});

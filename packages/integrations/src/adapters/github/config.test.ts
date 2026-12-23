/**
 * Unit tests for task 5.6 of openspec/changes/004-integrations-sdk-core (design D2, D11): the
 * variables of the App. Every secret is generated for the run.
 *
 * Assumed API: `parseGithubConfig(env): GithubConfig | null` of `./config.js`.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { parseGithubConfig } from './config.js';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
});
const secret = (): string => randomBytes(20).toString('hex');

const ENV = {
  GITHUB_APP_ID: '900100',
  GITHUB_APP_SLUG: 'tayzu-invented',
  GITHUB_APP_CLIENT_ID: `invented-${secret()}`,
  GITHUB_APP_CLIENT_SECRET: secret(),
  GITHUB_APP_PRIVATE_KEY: privateKey,
  GITHUB_APP_WEBHOOK_SECRET: secret(),
};
type Name = keyof typeof ENV;
const NAMES = Object.keys(ENV) as Name[];

function refusal(env: Record<string, string | undefined>): string {
  try {
    parseGithubConfig(env);
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(Error);
    const { message, cause } = error as Error;
    expect(cause).toBeUndefined();
    return message;
  }
  throw new Error('expected a refusal');
}

const named = (message: string): string[] =>
  [...new Set(message.match(/GITHUB_APP_[A-Z_]+/g) ?? [])].sort();

function expectNoValue(message: string, env: Record<string, string | undefined>): void {
  for (const value of Object.values(env)) {
    if (value !== undefined && value.trim() !== '') expect(message).not.toContain(value);
  }
}

describe('the configuration of GitHub (5.6)', () => {
  it('is null with none of the variables', () => {
    expect(parseGithubConfig({})).toBeNull();
    expect(parseGithubConfig({ DATABASE_URL: 'unrelated' })).toBeNull();
    // An empty variable is not set, as in the rest of the API.
    expect(parseGithubConfig(Object.fromEntries(NAMES.map((name) => [name, ''])))).toBeNull();
  });

  it('is whole with all of them', () => {
    expect(parseGithubConfig(ENV)).toEqual({
      appId: ENV.GITHUB_APP_ID,
      appSlug: ENV.GITHUB_APP_SLUG,
      clientId: ENV.GITHUB_APP_CLIENT_ID,
      clientSecret: ENV.GITHUB_APP_CLIENT_SECRET,
      privateKey: ENV.GITHUB_APP_PRIVATE_KEY,
      webhookSecrets: [ENV.GITHUB_APP_WEBHOOK_SECRET],
    });
  });

  it('accepts a private key with its line breaks escaped', () => {
    const escaped = privateKey.replaceAll('\n', '\\n');
    expect(parseGithubConfig({ ...ENV, GITHUB_APP_PRIVATE_KEY: escaped })?.privateKey).toBe(
      privateKey,
    );
  });

  it('accepts two secrets of the webhook, to rotate them', () => {
    const [first, second] = [secret(), secret()];
    const env = { ...ENV, GITHUB_APP_WEBHOOK_SECRET: `${first}, ${second}` };
    expect(parseGithubConfig(env)?.webhookSecrets).toEqual([first, second]);
  });

  it.each(NAMES)('names %s when only it is missing, and shows no value', (name) => {
    for (const absent of [undefined, '']) {
      const env = { ...ENV, [name]: absent };
      const message = refusal(env);
      expect(named(message)).toEqual([name]);
      expectNoValue(message, env);
    }
  });

  it.each(NAMES)('names the other five when only %s is set', (name) => {
    const env = { [name]: ENV[name] };
    const message = refusal(env);
    expect(named(message)).toEqual(NAMES.filter((other) => other !== name).sort());
    expectNoValue(message, env);
  });

  it.each([
    ['GITHUB_APP_PRIVATE_KEY', 'not-a-key-7d1e'],
    ['GITHUB_APP_WEBHOOK_SECRET', 'one-7d1e,two-7d1e,three-7d1e'],
    ['GITHUB_APP_WEBHOOK_SECRET', 'one-7d1e,'],
  ])('refuses a malformed %s, and shows no value', (name, value) => {
    const message = refusal({ ...ENV, [name]: value });
    expect(named(message)).toEqual([name]);
    expect(message).not.toContain('7d1e');
  });
});

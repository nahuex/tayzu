/**
 * The client against the stub of GitHub, with a time that the test moves (004 tasks 5.2 to 5.5).
 * The clock is `Date` itself, so the client and the stub, in one process, always agree on it.
 */
import { inspect } from 'node:util';

import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from 'vitest';

import {
  startGithubStub,
  type GithubStub,
  type StubFailureRule,
  type StubInstallation,
} from '../../../__fixtures__/github-stub.js';
import type { Installation } from '../../types.js';
import { createGithubClient, type GithubClient } from '../client.js';
import type { GithubAppCredentials, GithubConfig } from '../config.js';

/** Text of the source that no error may repeat. */
export const MARKER = 'source-marker-51c8';

export type ClientOptions = Partial<Parameters<typeof createGithubClient>[0]>;

export interface Harness {
  readonly stub: GithubStub;
  /** A new organization for each test. */
  readonly organization: StubInstallation;
  /** The waits that the client asked for, in milliseconds. Each one moves the clock. */
  readonly waits: number[];
  client: (options?: ClientOptions) => GithubClient;
  /** Like `stub.fail`, and removed after the test. */
  fail: (rule: StubFailureRule) => void;
  /** The tokens of installations that were asked for. */
  tokenRequests: () => number;
}

/** What the API has of the App. */
export function configOf(stub: GithubStub): GithubConfig {
  return {
    appSlug: stub.appSlug,
    clientId: stub.clientId,
    clientSecret: stub.clientSecret,
    webhookSecrets: [stub.webhookSecret],
  };
}

/** What the worker has of the App. */
export function credentialsOf(stub: GithubStub): GithubAppCredentials {
  return { appId: stub.appId, privateKey: stub.privateKeyPem };
}

export function installationOf(one: StubInstallation): Installation {
  return { externalId: String(one.id), accountName: one.account.login };
}

export function advance(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

export function useGithub(): Harness {
  let stub: GithubStub;
  let organization: StubInstallation;
  let sequence = 0;
  const waits: number[] = [];
  const removers: (() => void)[] = [];

  beforeAll(async () => {
    stub = await startGithubStub();
  });
  afterAll(async () => {
    await stub.close();
  });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    sequence += 1;
    organization = stub.addOrganization(`harbor-${String(sequence)}-example`);
    stub.clearRequests();
    waits.length = 0;
  });
  afterEach(() => {
    for (const remove of removers.splice(0)) remove();
    vi.useRealTimers();
  });

  return {
    get stub() {
      return stub;
    },
    get organization() {
      return organization;
    },
    waits,
    client: (options = {}) =>
      createGithubClient({
        config: credentialsOf(stub),
        baseUrls: { api: stub.url, web: stub.url },
        now: () => Date.now(),
        sleep: (ms) => {
          waits.push(ms);
          advance(ms);
          return Promise.resolve();
        },
        ...options,
      }),
    fail: (rule) => {
      removers.push(stub.fail(rule));
    },
    tokenRequests: () => stub.countRequests('POST', /\/access_tokens$/),
  };
}

export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );
}

/** Everything that a log could show of `value`. */
export function shown(value: unknown): string {
  return `${inspect(value, { depth: null, showHidden: true })}\n${JSON.stringify(value)}`;
}

/** Checks the stable code, and that nothing shows an address or a text of the source. */
export function expectSourceError(
  error: unknown,
  code: string | readonly string[],
  hidden: readonly string[] = [],
): void {
  expect(error).toBeInstanceOf(Error);
  expect([code].flat()).toContain((error as { code?: unknown }).code);
  for (const text of [MARKER, '127.0.0.1', 'api.github.com', ...hidden]) {
    expect(shown(error)).not.toContain(text);
  }
}

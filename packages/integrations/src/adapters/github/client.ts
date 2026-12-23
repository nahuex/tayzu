/**
 * Requests to GitHub as the App or as one of its installations (004 design D2, D11). The keys and the
 * tokens live only in closures: nothing that shows the client can show them.
 */
import { createPrivateKey, sign } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { SourceError } from '../types.js';
import type { GithubConfig } from './config.js';
import { readRateLimit, refusalWait, reserveWait, type RateLimit } from './rate-limit.js';
import { invalidAnswer, readIdentified, readObject, readText, readTime } from './shape.js';

const GITHUB_HOSTS = { api: 'https://api.github.com', web: 'https://github.com' } as const;

export const GITHUB_LIMITS = { timeoutMs: 15_000, maxBytes: 10 * 1024 * 1024 } as const;

const MINUTE = 60_000;
/** A token is not used in its last minute, so it does not expire on the way. */
const TOKEN_MARGIN = MINUTE;
/** After these waits, half an hour when GitHub gives no time, the request fails. */
const MAX_WAITS = 5;
/** Before each new try of a `GET` that got no answer, or a 5xx. */
const RETRY_WAITS = [1000, 5000] as const;

export interface GithubClientOptions {
  readonly config: GithubConfig;
  /** Another host, only for tests. */
  readonly baseUrls?: { readonly api: string; readonly web: string };
  readonly limits?: { readonly timeoutMs: number; readonly maxBytes: number };
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly fetch?: typeof fetch;
}

export interface RequestOptions {
  readonly signal?: AbortSignal;
}

export interface GithubAnswer {
  readonly data: unknown;
  /** The address of the next page is not used: it comes from the answer. */
  readonly hasNext: boolean;
}

export interface GithubAccount {
  readonly id: number;
  readonly type: string;
}

export interface GithubClient {
  /** `path` is of the API. Every failure is a `SourceError`, except an aborted `signal`. */
  get: (installationId: string, path: string, options?: RequestOptions) => Promise<GithubAnswer>;
  /** Whose the installation is. A removed or suspended one is `source_unauthorized`. */
  account: (installationId: string, options?: RequestOptions) => Promise<GithubAccount>;
}

interface Answer {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
}

type Method = 'GET' | 'POST';

const isRedirect = ({ status }: Answer): boolean => status >= 300 && status < 400;

/** Counts while it reads, and after decompression: `content-length` is only a promise. */
async function readBody(response: Response, maxBytes: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  if (response.body !== null) {
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw invalidAnswer();
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw invalidAnswer();
  }
}

function statusError(status: number): SourceError {
  if (status === 401 || status === 403) return new SourceError('source_unauthorized');
  return new SourceError(status === 404 ? 'source_gone' : 'source_unavailable');
}

function readAnswer({ status, text }: Answer): unknown {
  if (status < 200 || status > 299) throw statusError(status);
  return parseJson(text);
}

export function createGithubClient(options: GithubClientOptions): GithubClient {
  const {
    config,
    baseUrls = GITHUB_HOSTS,
    limits = GITHUB_LIMITS,
    now = Date.now,
    sleep = async (ms, signal) => {
      await delay(ms, undefined, { signal });
    },
    fetch: request = fetch,
  } = options;
  const privateKey = createPrivateKey(config.privateKey);
  const tokens = new Map<string, { readonly value: string; readonly expiresAt: number }>();
  const rateLimits = new Map<string, RateLimit>();

  function addressOf(path: string): URL {
    const url = new URL(`${baseUrls.api}${path}`);
    // A path such as `@host` or `.host` would change where the credential goes.
    if (url.origin !== new URL(baseUrls.api).origin) throw new Error('The path is not valid');
    return url;
  }

  function installationPath(installationId: string): string {
    if (!/^\d+$/.test(installationId)) throw new Error('The installation id is not valid');
    return `/app/installations/${installationId}`;
  }

  /** The App's own credential: a JWT of at most ten minutes, dated back for clocks that differ. */
  function appToken(): string {
    const seconds = Math.floor(now() / 1000);
    const encode = (part: object): string =>
      Buffer.from(JSON.stringify(part)).toString('base64url');
    const content = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
      iss: config.appId,
      iat: seconds - 60,
      exp: seconds + 540,
    })}`;
    return `${content}.${sign('RSA-SHA256', Buffer.from(content), privateKey).toString('base64url')}`;
  }

  async function send(
    url: URL,
    method: Method,
    token: string,
    signal?: AbortSignal,
  ): Promise<Answer> {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(limits.timeoutMs);
    try {
      const response = await request(url, {
        method,
        redirect: 'manual',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'user-agent': 'tayzu',
          'x-github-api-version': '2022-11-28',
        },
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      });
      const text = await readBody(response, limits.maxBytes);
      if (response.status >= 500) throw new SourceError('source_unavailable');
      return { status: response.status, headers: response.headers, text };
    } catch (error: unknown) {
      signal?.throwIfAborted();
      // The original error can have the address, or the token in a header.
      throw error instanceof SourceError ? error : new SourceError('source_unavailable');
    }
  }

  /** Follows one redirect of a `GET` to the same host: a renamed repository answers with one. */
  async function sendFollowing(
    url: URL,
    method: Method,
    token: string,
    signal?: AbortSignal,
  ): Promise<Answer> {
    const answer = await send(url, method, token, signal);
    if (!isRedirect(answer)) return answer;
    const location = answer.headers.get('location');
    if (method !== 'GET' || location === null || !URL.canParse(location, url.href)) {
      throw invalidAnswer();
    }
    const target = new URL(location, url);
    if (target.origin !== url.origin) throw invalidAnswer();
    const second = await send(target, method, token, signal);
    if (isRedirect(second)) throw invalidAnswer();
    return second;
  }

  async function pause(ms: number, signal?: AbortSignal): Promise<void> {
    await sleep(ms, signal);
    signal?.throwIfAborted();
  }

  /** Tries a `GET` again when GitHub is unavailable. A `POST` creates a token, so it goes once. */
  async function sendRetrying(
    url: URL,
    method: Method,
    token: string,
    signal?: AbortSignal,
  ): Promise<Answer> {
    for (const wait of method === 'GET' ? RETRY_WAITS : []) {
      try {
        return await sendFollowing(url, method, token, signal);
      } catch (error: unknown) {
        if (!(error instanceof SourceError) || error.code !== 'source_unavailable') throw error;
      }
      await pause(wait, signal);
    }
    return await sendFollowing(url, method, token, signal);
  }

  /** Repeats `attempt` while GitHub refuses it by the rate limit. */
  async function patiently(attempt: () => Promise<Answer>, signal?: AbortSignal): Promise<Answer> {
    for (let waits = 0; ; waits += 1) {
      const answer = await attempt();
      const wait = refusalWait(answer, waits, now());
      if (wait === undefined) return answer;
      if (waits === MAX_WAITS) throw new SourceError('source_rate_limited');
      await pause(wait, signal);
    }
  }

  async function requestAsApp(
    method: Method,
    path: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const url = addressOf(path);
    const answer = await patiently(() => sendRetrying(url, method, appToken(), signal), signal);
    // Here a 404 is a removed App. "Gone" would delete the entities of its objects.
    if (answer.status === 404) throw new SourceError('source_unauthorized');
    return readObject(readAnswer(answer));
  }

  async function installationToken(installationId: string, signal?: AbortSignal): Promise<string> {
    const known = tokens.get(installationId);
    if (known !== undefined && known.expiresAt - TOKEN_MARGIN > now()) return known.value;
    const path = `${installationPath(installationId)}/access_tokens`;
    const answer = await requestAsApp('POST', path, signal);
    const value = readText(answer['token']);
    tokens.set(installationId, { value, expiresAt: readTime(answer['expires_at']) });
    return value;
  }

  async function requestAsInstallation(
    installationId: string,
    url: URL,
    signal?: AbortSignal,
  ): Promise<Answer> {
    return await patiently(async () => {
      const wait = reserveWait(rateLimits.get(installationId), now());
      if (wait !== undefined) await pause(wait, signal);
      // After the wait, which can be longer than the life of a token.
      const token = await installationToken(installationId, signal);
      const answer = await sendRetrying(url, 'GET', token, signal);
      const rate = readRateLimit(answer.headers);
      if (rate !== undefined) rateLimits.set(installationId, rate);
      return answer;
    }, signal);
  }

  return {
    get: async (installationId, path, { signal } = {}) => {
      const url = addressOf(path);
      let answer = await requestAsInstallation(installationId, url, signal);
      if (answer.status === 401) {
        tokens.delete(installationId);
        answer = await requestAsInstallation(installationId, url, signal);
      }
      const data = readAnswer(answer);
      return { data, hasNext: /;\s*rel="next"/.test(answer.headers.get('link') ?? '') };
    },
    account: async (installationId, { signal } = {}) => {
      const answer = await requestAsApp('GET', installationPath(installationId), signal);
      if (answer['suspended_at'] !== null && answer['suspended_at'] !== undefined) {
        throw new SourceError('source_unauthorized');
      }
      const account = readIdentified(answer['account']);
      return { id: account.id, type: readText(account['type']) };
    },
  };
}

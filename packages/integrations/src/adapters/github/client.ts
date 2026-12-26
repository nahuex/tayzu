/**
 * Requests to GitHub as the App or as one of its installations (004 design D2, D11). The keys and the
 * tokens live only in closures: nothing that shows the client can show them.
 */
import { createPrivateKey, sign } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { SourceError } from '../types.js';
import type { GithubAppCredentials } from './config.js';
import {
  type Answer,
  apiHeaders,
  createSend,
  GITHUB_HOSTS,
  type GithubHttpOptions,
  hasNextPage,
  isRedirect,
  type Method,
  readAnswer,
} from './http.js';
import { readRateLimit, refusalWait, reserveWait, type RateLimit } from './rate-limit.js';
import { invalidAnswer, readIdentified, readObject, readText, readTime } from './shape.js';

export { GITHUB_LIMITS } from './http.js';

const MINUTE = 60_000;
/** A token is not used in its last minute, so it does not expire on the way. */
const TOKEN_MARGIN = MINUTE;
/** What a request waits in all. Past it, the work goes back to the queue: others wait too (D7). */
const LONGEST_PAUSE = 65_000;
/** Before each new try of a `GET` that got no answer, or a 5xx. */
const RETRY_WAITS = [1000, 5000] as const;

export interface GithubClientOptions extends GithubHttpOptions {
  readonly config: GithubAppCredentials;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface RequestOptions {
  readonly signal?: AbortSignal;
}

export interface GithubAnswer {
  readonly data: unknown;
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

interface Turn {
  readonly installationId: string;
  readonly signal?: AbortSignal | undefined;
  /** Rejects at once when it would be too long. */
  readonly wait: (ms: number) => Promise<void>;
}

export function createGithubClient(options: GithubClientOptions): GithubClient {
  const {
    config,
    baseUrls = GITHUB_HOSTS,
    now = Date.now,
    sleep = async (ms, signal) => {
      await delay(ms, undefined, { signal });
    },
  } = options;
  const request = createSend(options);
  const privateKey = createPrivateKey(config.privateKey);
  const tokens = new Map<string, { readonly value: string; readonly expiresAt: number }>();
  const rateLimits = new Map<string, RateLimit>();
  /** Until when GitHub refuses each installation, in epoch milliseconds. */
  const refusedUntil = new Map<string, number>();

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

  const send = (url: URL, method: Method, token: string, signal?: AbortSignal): Promise<Answer> =>
    request(url, { method, headers: apiHeaders(token), signal });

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

  /** The waits of one request, with all that it needs. */
  function createTurn(installationId: string, signal?: AbortSignal): Turn {
    let left = LONGEST_PAUSE;
    const wait = async (ms: number): Promise<void> => {
      if (ms > left) {
        const retryAt = now() + ms;
        refusedUntil.set(installationId, retryAt);
        throw new SourceError('source_rate_limited', retryAt);
      }
      left -= ms;
      await pause(ms, signal);
    };
    return { installationId, signal, wait };
  }

  /** Repeats `attempt` while GitHub refuses it by the rate limit. */
  async function patiently(turn: Turn, attempt: () => Promise<Answer>): Promise<Answer> {
    for (let refusals = 0; ; refusals += 1) {
      const refused = (refusedUntil.get(turn.installationId) ?? 0) - now();
      if (refused > 0) await turn.wait(refused);
      const answer = await attempt();
      const wait = refusalWait(answer, refusals, now());
      if (wait === undefined) return answer;
      await turn.wait(wait);
    }
  }

  async function requestAsApp(
    method: Method,
    path: string,
    turn: Turn,
  ): Promise<Record<string, unknown>> {
    const url = addressOf(path);
    const answer = await patiently(turn, () => sendRetrying(url, method, appToken(), turn.signal));
    // Here a 404 is a removed App. "Gone" would delete the entities of its objects.
    if (answer.status === 404) throw new SourceError('source_unauthorized');
    return readObject(readAnswer(answer));
  }

  async function installationToken(turn: Turn): Promise<string> {
    const { installationId } = turn;
    const known = tokens.get(installationId);
    if (known !== undefined && known.expiresAt - TOKEN_MARGIN > now()) return known.value;
    const path = `${installationPath(installationId)}/access_tokens`;
    const answer = await requestAsApp('POST', path, turn);
    const value = readText(answer['token']);
    tokens.set(installationId, { value, expiresAt: readTime(answer['expires_at']) });
    return value;
  }

  async function requestAsInstallation(url: URL, turn: Turn): Promise<Answer> {
    const { installationId, signal } = turn;
    return await patiently(turn, async () => {
      const wait = reserveWait(rateLimits.get(installationId), now());
      if (wait !== undefined) await turn.wait(wait);
      // After the wait: the token can expire meanwhile.
      const token = await installationToken(turn);
      const answer = await sendRetrying(url, 'GET', token, signal);
      const rate = readRateLimit(answer.headers);
      if (rate !== undefined) rateLimits.set(installationId, rate);
      return answer;
    });
  }

  return {
    get: async (installationId, path, { signal } = {}) => {
      const url = addressOf(path);
      const turn = createTurn(installationId, signal);
      let answer = await requestAsInstallation(url, turn);
      if (answer.status === 401) {
        tokens.delete(installationId);
        answer = await requestAsInstallation(url, turn);
      }
      const data = readAnswer(answer);
      return { data, hasNext: hasNextPage(answer) };
    },
    account: async (installationId, { signal } = {}) => {
      const answer = await requestAsApp(
        'GET',
        installationPath(installationId),
        createTurn(installationId, signal),
      );
      if (answer['suspended_at'] !== null && answer['suspended_at'] !== undefined) {
        throw new SourceError('source_unauthorized');
      }
      const account = readIdentified(answer['account']);
      return { id: account.id, type: readText(account['type']) };
    },
  };
}

/**
 * One request to GitHub, with its limits and its errors (004 design D11): what the client of the
 * App and the connection of a person share.
 */
import { countSourceRequest } from '../../telemetry/instruments.js';
import { SourceError } from '../types.js';
import { invalidAnswer } from './shape.js';

export const GITHUB_HOSTS = { api: 'https://api.github.com', web: 'https://github.com' } as const;

export const GITHUB_LIMITS = { timeoutMs: 15_000, maxBytes: 10 * 1024 * 1024 } as const;

export interface GithubHttpOptions {
  /** Another host, only for tests. */
  readonly baseUrls?: { readonly api: string; readonly web: string };
  readonly limits?: { readonly timeoutMs: number; readonly maxBytes: number };
  readonly fetch?: typeof fetch;
}

export interface Answer {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
}

export type Method = 'GET' | 'POST';

export interface GithubRequest {
  readonly method: Method;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: URLSearchParams;
  readonly signal?: AbortSignal | undefined;
}

/** Every failure is a `SourceError`, except an aborted `signal`. It follows no redirect. */
export type Send = (url: URL, request: GithubRequest) => Promise<Answer>;

export const apiHeaders = (token: string): Record<string, string> => ({
  accept: 'application/vnd.github+json',
  authorization: `Bearer ${token}`,
  'x-github-api-version': '2022-11-28',
});

export const isRedirect = ({ status }: Answer): boolean => status >= 300 && status < 400;

/** The address of the next page is not used: it comes from the answer. */
export const hasNextPage = ({ headers }: Answer): boolean =>
  /;\s*rel="next"/.test(headers.get('link') ?? '');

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

export function readAnswer({ status, text }: Answer): unknown {
  if (status < 200 || status > 299) throw statusError(status);
  return parseJson(text);
}

export function createSend({
  limits = GITHUB_LIMITS,
  fetch: request = fetch,
}: GithubHttpOptions): Send {
  return async (url, { method, headers, body, signal }) => {
    signal?.throwIfAborted();
    let status: number | undefined;
    const timeout = AbortSignal.timeout(limits.timeoutMs);
    try {
      const response = await request(url, {
        method,
        redirect: 'manual',
        headers: { 'user-agent': 'tayzu', ...headers },
        ...(body !== undefined && { body }),
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      });
      ({ status } = response);
      const text = await readBody(response, limits.maxBytes);
      if (status >= 500) throw new SourceError('source_unavailable');
      return { status, headers: response.headers, text };
    } catch (error: unknown) {
      signal?.throwIfAborted();
      // The original error can have the address, or the token in a header.
      throw error instanceof SourceError ? error : new SourceError('source_unavailable');
    } finally {
      countSourceRequest('github', status);
    }
  };
}

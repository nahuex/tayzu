/**
 * Calls to the app's API from inside the page (003 tasks 10.2 and 10.3). Playwright's
 * Node request context (`page.request`) does not trust the run's throwaway CA, and the
 * suite never tells anything to ignore TLS errors (D16), so a spec that needs to check
 * an answer the UI does not show asks the page to `fetch` it, same-origin, with the
 * page's own cookies, exactly as the app would.
 *
 * Only the status and the parsed JSON body come back; nothing is logged.
 */
import type { Page } from '@playwright/test';

export interface BrowserAnswer {
  readonly status: number;
  /** The parsed JSON body, or `null` for an empty or non-JSON one. */
  readonly body: unknown;
}

async function send(page: Page, path: string, init: object): Promise<BrowserAnswer> {
  const answer: unknown = await page.evaluate(
    `fetch(${JSON.stringify(path)}, ${JSON.stringify(init)}).then(async (response) => ({
      status: response.status,
      body: await response.json().catch(() => null),
    }))`,
  );
  return answer as BrowserAnswer;
}

/** A same-origin `GET` of `path` (a path, never a URL) from the page. */
export async function apiGet(page: Page, path: string): Promise<BrowserAnswer> {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error('apiGet takes an absolute path of the app.');
  }
  return send(page, path, { credentials: 'same-origin' });
}

async function write(
  page: Page,
  method: 'POST' | 'PUT',
  path: string,
  body: unknown,
): Promise<BrowserAnswer> {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error('A write takes an absolute path of the app.');
  }
  return send(page, path, {
    method,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-csrf-token': 'orpc' },
    body: JSON.stringify(body),
  });
}

/** A same-origin `PUT` of `body` to `path`, as the app sends it, for a write with no form. */
export function apiPut(page: Page, path: string, body: unknown): Promise<BrowserAnswer> {
  return write(page, 'PUT', path, body);
}

/** The same with `POST`. */
export function apiPost(page: Page, path: string, body: unknown): Promise<BrowserAnswer> {
  return write(page, 'POST', path, body);
}

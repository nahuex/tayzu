/**
 * GitHub, for the API and the integrations worker of the e2e stack (004 task 11.1, design D2,
 * D11). No setting of production changes the address of GitHub, so `scripts/ci/e2e.sh up` starts
 * these two processes with `--import` of this module. It wraps the global `fetch`: a request for
 * one of the two origins of GitHub goes to `scripts/ci/e2e-github-stub.ts`, and every other
 * request passes through untouched.
 *
 * It refuses to load without the state file of a running e2e stack. Node loads it before tsx, with
 * its own type stripping: it can only import `node:` modules and types.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { GithubStubState } from '../../apps/web/e2e/fixtures/github-control.js';

const GITHUB_ORIGINS: readonly string[] = ['https://api.github.com', 'https://github.com'];

/** Fails closed: without the address of the stub, the process does not start. */
function readStubUrl(): string {
  const dir = process.env['E2E_STATE_DIR'];
  if (dir === undefined || dir === '') {
    throw new Error('e2e-github-fetch: E2E_STATE_DIR is not set: only e2e.sh loads this module.');
  }
  const state = JSON.parse(
    readFileSync(join(dir, 'github-stub.json'), 'utf8'),
  ) as Partial<GithubStubState>;
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(state.githubUrl ?? '')) {
    throw new Error('e2e-github-fetch: the stub of GitHub must be on 127.0.0.1.');
  }
  return state.githubUrl ?? '';
}

const stubUrl = readStubUrl();
const realFetch = globalThis.fetch;

/** The address on the stub, or `null` for a request that is not for GitHub. */
function onStub(address: string): string | null {
  if (!URL.canParse(address)) return null;
  const { origin, pathname, search } = new URL(address);
  return GITHUB_ORIGINS.includes(origin) ? `${stubUrl}${pathname}${search}` : null;
}

globalThis.fetch = (input, init) => {
  const target = onStub(input instanceof Request ? input.url : String(input));
  if (target === null) return realFetch(input, init);
  return realFetch(input instanceof Request ? new Request(target, input) : target, init);
};

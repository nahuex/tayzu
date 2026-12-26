/**
 * How a spec changes the invented GitHub of the e2e stack (004 task 11.1). `e2e.sh up` starts
 * `scripts/ci/e2e-github-stub.ts`, which runs the stub of `@tayzu/integrations` and, on another
 * port of 127.0.0.1, the four operations of this file: a `POST` with JSON, answered `200` with
 * JSON. Its addresses are in a file of the run's state directory. It has no secret: the stub
 * signs its events itself.
 *
 * This module has no dependency on Playwright, so the script can import its types.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { seedFilePath } from './seed-file.js';

export const GITHUB_STATE_FILE = 'github-stub.json';

/** The content of `$E2E_STATE_DIR/github-stub.json`. Both are `http://127.0.0.1:<port>`. */
export interface GithubStubState {
  /** The stub: what the API, the worker and the browser reach as GitHub. */
  readonly githubUrl: string;
  readonly controlUrl: string;
}

/** `POST /organizations`: an organization with the App, and its owner in front of the browser. */
export interface NewOrganization {
  readonly login: string;
  readonly repositories: readonly {
    readonly name: string;
    /** The titles of its open pull requests, numbered from 1. */
    readonly pullRequests: readonly string[];
  }[];
  readonly teams: readonly string[];
}

/** `POST /pull-requests`: opens one and sends its signed event, `pull_request` `opened`. */
export interface NewPullRequest {
  readonly organization: string;
  readonly repository: string;
  readonly title: string;
}

export interface OpenedPullRequest {
  readonly number: number;
  /** What the webhook of the API answered. */
  readonly webhookStatus: number;
}

export function readGithubState(): GithubStubState {
  const path = join(dirname(seedFilePath()), GITHUB_STATE_FILE);
  return JSON.parse(readFileSync(path, 'utf8')) as GithubStubState;
}

async function control(path: string, body: object = {}): Promise<unknown> {
  const answer = await fetch(`${readGithubState().controlUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!answer.ok) throw new Error(`The stub of GitHub answered ${String(answer.status)}: ${path}`);
  return answer.json();
}

export async function addOrganization(organization: NewOrganization): Promise<void> {
  await control('/organizations', organization);
}

/** Every list of pull requests waits while `during` runs, so a sync cannot end. */
export async function whileGithubWaits(during: () => Promise<void>): Promise<void> {
  await control('/hold');
  try {
    await during();
  } finally {
    await control('/release');
  }
}

export async function openPullRequest(pullRequest: NewPullRequest): Promise<OpenedPullRequest> {
  return (await control('/pull-requests', pullRequest)) as OpenedPullRequest;
}

/**
 * The stub of GitHub of `@tayzu/integrations`, for the e2e stack (004 task 11.1, design D2, D6,
 * D11). `scripts/ci/e2e.sh up` starts it before the API and the worker, which reach it through
 * `scripts/ci/e2e-github-fetch.ts`. Its answers name `https://api.github.com`, as GitHub's do.
 *
 * A second server is how a spec changes what GitHub has: the operations of
 * `apps/web/e2e/fixtures/github-control.ts`. Both listen on a free port of 127.0.0.1 over plain
 * HTTP, and their addresses go to `$E2E_STATE_DIR/github-stub.json`.
 *
 * The App is the one of the API and the worker (`GITHUB_APP_*`, made for each run). Nothing here prints a secret.
 */
import { renameSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import {
  GITHUB_STATE_FILE,
  type GithubStubState,
  type NewOrganization,
  type NewPullRequest,
  type OpenedPullRequest,
} from '../../apps/web/e2e/fixtures/github-control.js';
import {
  startGithubStub,
  type GithubStub,
} from '../../packages/integrations/src/__fixtures__/github-stub.js';

type Env = Readonly<Record<string, string | undefined>>;
type Operation = (body: unknown) => unknown;

const LISTEN_HOST = '127.0.0.1';

/** Fails closed naming the variable only, never its value. */
function required(env: Env, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`${name} is not set: the e2e stub of GitHub needs it.`);
  }
  return value.trim();
}

/** The operations of `github-control.ts`, by path. */
function operationsOf(stub: GithubStub, webhookUrl: string): ReadonlyMap<string, Operation> {
  let release: (() => void) | undefined;

  const addOrganization = ({ login, repositories, teams }: NewOrganization): object => {
    const installation = stub.addOrganization(login);
    for (const { name, pullRequests } of repositories) {
      const repository = stub.addRepository(installation.account, { name });
      for (const title of pullRequests) stub.addPull(repository, { title });
    }
    for (const name of teams) stub.addTeam(installation.account, { name });
    const { owner } = stub.world.personas;
    owner.installationIds.push(installation.id);
    owner.memberships[login] = { state: 'active', role: 'admin' };
    stub.setBrowser({ persona: 'owner', installationId: installation.id });
    return {};
  };

  const openPullRequest = async (wanted: NewPullRequest): Promise<OpenedPullRequest> => {
    const repository = stub.world.repositories.find(
      ({ name, owner }) => name === wanted.repository && owner.login === wanted.organization,
    );
    if (repository === undefined) throw new Error('there is no such repository');
    const pull = stub.addPull(repository, { title: wanted.title });
    const { event, body } = stub.pullRequestEvent('opened', repository, pull);
    const { status } = await fetch(webhookUrl, {
      method: 'POST',
      headers: stub.signWebhook(body, event),
      body,
    });
    return { number: pull.number, webhookStatus: status };
  };

  return new Map<string, Operation>([
    ['/organizations', (body) => addOrganization(body as NewOrganization)],
    ['/pull-requests', (body) => openPullRequest(body as NewPullRequest)],
    [
      '/hold',
      () => {
        release ??= stub.fail({ path: /\/pulls(?:\?|$)/, failure: { kind: 'held' } });
        return {};
      },
    ],
    [
      '/release',
      () => {
        release?.();
        release = undefined;
        return {};
      },
    ],
  ]);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function startControl(operations: ReadonlyMap<string, Operation>): Promise<Server> {
  const server = createServer((req, res) => {
    const answer = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const operation = req.method === 'POST' ? operations.get(req.url ?? '') : undefined;
    if (operation === undefined) {
      answer(404, {});
      return;
    }
    readJson(req)
      .then(operation)
      .then(
        (body) => {
          answer(200, body);
        },
        (error: unknown) => {
          const reason = error instanceof Error ? error.message : 'unknown error';
          process.stderr.write(`e2e-github-stub: ${req.url ?? ''} failed: ${reason}\n`);
          answer(500, {});
        },
      );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, LISTEN_HOST, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return server;
}

/** `e2e.sh` waits for this file, so it appears complete. */
function writeState(dir: string, state: GithubStubState): void {
  const path = join(dir, GITHUB_STATE_FILE);
  writeFileSync(`${path}.tmp`, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

async function main(env: Env): Promise<void> {
  const stateDir = required(env, 'E2E_STATE_DIR');
  const appUrl = required(env, 'BETTER_AUTH_URL');
  const stub = await startGithubStub({
    publicUrl: 'https://api.github.com',
    callbackUrl: `${appUrl}/settings/integrations/github/connected`,
    clientId: required(env, 'GITHUB_APP_CLIENT_ID'),
    clientSecret: required(env, 'GITHUB_APP_CLIENT_SECRET'),
    privateKeyPem: required(env, 'GITHUB_APP_PRIVATE_KEY'),
    webhookSecret: required(env, 'GITHUB_APP_WEBHOOK_SECRET'),
  });
  // The stub chooses these two, so `e2e.sh` must give the same ones to the worker and the API.
  if (
    stub.appId !== required(env, 'GITHUB_APP_ID') ||
    stub.appSlug !== required(env, 'GITHUB_APP_SLUG')
  ) {
    await stub.close();
    throw new Error('GITHUB_APP_ID and GITHUB_APP_SLUG must be the ones of the stub.');
  }

  const control = await startControl(
    operationsOf(stub, `${appUrl}/v1/integrations/github/webhook`),
  );
  const { port } = control.address() as AddressInfo;
  writeState(stateDir, {
    githubUrl: stub.localUrl,
    controlUrl: `http://${LISTEN_HOST}:${String(port)}`,
  });
  process.stdout.write(`e2e-github-stub: listening on ${stub.localUrl}\n`);

  const stop = (): void => {
    control.close();
    control.closeAllConnections();
    void stub.close().catch(() => undefined);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

main(process.env).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'e2e-github-stub failed'}\n`);
  process.exitCode = 1;
});

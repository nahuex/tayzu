/**
 * Integration tests for task 5.3 of 007-workflow-runs-and-execution (design D4): the worker hides the
 * secrets in the lines and the links of a receiver, and only then shows them. They cover "A line with a
 * secret", "A line with the token of the step" and "A secret that is not the same any more" of
 * `specs/workflows/spec.md`.
 */
// First: it registers the telemetry before the instruments are created.
import { harness, logs, spans, sumBy } from '../telemetry/__fixtures__/exported.js';

import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { storeLogs } from '../callbacks/store-logs.js';
import { createCallbackToken, readCallbackKeys } from '../callbacks/token.js';
import {
  chain,
  type EngineDatabase,
  openEngineDatabase,
} from '../engine/__fixtures__/engine-world.js';
import { webhook } from '../definition/__fixtures__/definition.js';
import { vaultPair } from '../secrets/__fixtures__/keys.js';
import { createSecretReader } from '../secrets/reader.js';
import { readPrivateKeys, readPublicKey } from '../secrets/vault.js';
import { linksOf, logsOf, storeSecret, waitingStep } from './__fixtures__/stored-logs.js';
import { createShowLogs } from './show-logs.js';

const TENANT = 'tayzu.tenant.id';
const OUTCOME = 'tayzu.workflow.outcome';
const LINES = 'tayzu.workflows.log.lines';
const LINES_OUTCOME = 'tayzu.workflows.log.outcome';

const PAIR = vaultPair();
const KEY = readPublicKey(PAIR.publicKey);
const ANOTHER_KEY = readPublicKey(vaultPair().publicKey);
const CALLBACK_KEYS = readCallbackKeys(randomBytes(32).toString('base64'));

const LINK = 'https://ci.example.com/runs';
const VALUE = ['value', 'of', 'the', 'test'].join('-');
const KEY_LINES = ['first', 'second', 'third'].map((name) => `${name}-${'k4'.repeat(12)}`);
const NAMES_DEPLOY = { headers: { Authorization: 'Bearer {{ .secrets.DEPLOY }}' } };
const says = (...messages: readonly string[]) => ({
  logs: messages.map((message) => ({ level: 'INFO' as const, message })),
  links: [] as string[],
});

let db: EngineDatabase;

beforeAll(async () => {
  db = await openEngineDatabase();
}, 120_000);
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.empty();
  await db.owner.query('delete from workflow_secret');
  await harness().reset();
});

const realSecrets = () =>
  createSecretReader({ pool: db.app, keys: readPrivateKeys(PAIR.privateKey) });

/** The rounds of one worker until it says that there is no more. Gives the errors of them. */
async function show({
  worker = 0,
  secrets = realSecrets(),
}: { worker?: 0 | 1; secrets?: ReturnType<typeof realSecrets> } = {}): Promise<unknown[]> {
  const errors: unknown[] = [];
  const round = createShowLogs({ pool: db.app, workerPool: db.workers[worker], secrets });
  const { signal } = new AbortController();
  const options = { signal, onError: (error: unknown) => errors.push(error) };
  for (let count = 0; count < 5 && (await round(options)); count += 1);
  return errors;
}

/** Lines of a step that names the secret `DEPLOY`, which was stored before it started. */
async function stepWithSecret(value = VALUE, key = KEY) {
  const { tenantId } = await db.workflow({ identifier: 'other' });
  await storeSecret(db, { tenantId, name: 'DEPLOY' }, value, key);
  return waitingStep(db, { tenantId, config: NAMES_DEPLOY });
}

describe('A line with a secret', () => {
  it('is not shown before, and then no form of the secret, of its lines or of the token is there', async () => {
    const secret = [...KEY_LINES, ''].join('\n');
    const { tenantId, claims, nodeRunId, runId } = await stepWithSecret(secret);
    const token = createCallbackToken(claims, CALLBACK_KEYS);
    const sent = [
      `has ${Buffer.from(secret).toString('base64')} in it`,
      ...KEY_LINES,
      `TOKEN=${token}`,
      'nothing to hide',
    ];
    const links = [`${LINK}/1`, `${LINK}/${KEY_LINES[1] ?? ''}`];
    await storeLogs(db.app, claims, { ...says(...sent), links });
    expect(await logsOf(db, nodeRunId)).toMatchObject([{ shown: false }]);
    // The lines that arrived before its end are shown too.
    await db.cancel(runId);

    expect(await show()).toEqual([]);

    const [row] = await logsOf(db, nodeRunId);
    expect(row).toEqual({
      seq: 1,
      shown: true,
      content: {
        source: 'receiver',
        lines: sent.map(() => ({ level: 'INFO', message: expect.any(String) as string })),
      },
    });
    const messages = row?.content.lines.map(({ message }) => message) ?? [];
    expect(messages[0]).toBe('has *** in it');
    expect(messages.slice(-2)).toEqual(['TOKEN=***', 'nothing to hide']);
    const stored = JSON.stringify([row, await linksOf(db, nodeRunId)]);
    for (const hidden of [...KEY_LINES, token]) expect(stored).not.toContain(hidden);
    expect((await linksOf(db, nodeRunId))?.received).toEqual([`${LINK}/1`]);

    expect(spans('workflows.logs')).toEqual([{ [TENANT]: tenantId, [OUTCOME]: 'shown' }]);
    expect(await sumBy(LINES, LINES_OUTCOME)).toEqual({ shown: sent.length });
    expect(logs('workflows.logs_dropped')).toEqual([]);
  });

  it('is found when it is cut in two lines of a request', async () => {
    const { claims, nodeRunId } = await stepWithSecret();
    await storeLogs(db.app, claims, says(`begins ${VALUE.slice(0, 9)}`, `${VALUE.slice(9)} ends`));

    await show();

    const messages = (await logsOf(db, nodeRunId))[0]?.content.lines.map((line) => line.message);
    expect(messages).toHaveLength(2);
    expect(messages?.[0]).toMatch(/^begins /);
    expect(messages?.[1]).toMatch(/ ends$/);
    for (const part of [VALUE.slice(0, 9), VALUE.slice(9)]) {
      expect(messages?.join('\n')).not.toContain(part);
    }
  });
});

it('keeps at most three links of the receiver, each one once, beside those of the step', async () => {
  const { claims, nodeRunId } = await waitingStep(db);
  const own = ['https://docs.example.com/'];
  await db.owner.query('update workflow_node_run set links = $2 where id = $1', [
    nodeRunId,
    JSON.stringify({ own }),
  ]);
  for (const runs of [[1, 2], [2, 3], [4]]) {
    const links = runs.map((run) => `${LINK}/${String(run)}`);
    await storeLogs(db.app, claims, { logs: [], links });
  }

  await show();

  const received = [1, 2, 3].map((run) => `${LINK}/${String(run)}`);
  expect(await linksOf(db, nodeRunId)).toEqual({ own, received });
});

describe('A secret that is not the same any more', () => {
  it.each<[string, string, typeof KEY, (tenantId: string) => Promise<unknown>]>([
    [
      'was deleted',
      'secret_not_found',
      KEY,
      (tenantId) => db.owner.query('delete from workflow_secret where tenant_id = $1', [tenantId]),
    ],
    [
      'was changed',
      'secret_changed',
      KEY,
      (tenantId) => storeSecret(db, { tenantId, name: 'DEPLOY' }, 'another value', KEY),
    ],
    ['does not open', 'secret_not_opened', ANOTHER_KEY, () => Promise.resolve()],
  ])('%s: the lines are deleted, and one of Tayzu says so', async (_what, reason, key, change) => {
    const { tenantId, claims, nodeRunId } = await stepWithSecret(VALUE, key);
    await storeLogs(db.app, claims, { ...says(`has ${VALUE}`, 'other'), links: [`${LINK}/1`] });
    await change(tenantId);

    expect(await show()).toEqual([]);

    const message = expect.any(String) as string;
    expect(await logsOf(db, nodeRunId)).toEqual([
      { seq: 1, shown: true, content: { source: 'tayzu', lines: [{ level: 'WARN', message }] } },
    ]);
    expect(JSON.stringify(await logsOf(db, nodeRunId))).not.toContain(VALUE);
    expect((await linksOf(db, nodeRunId))?.received ?? []).toEqual([]);
    expect(spans('workflows.logs')).toEqual([{ [TENANT]: tenantId, [OUTCOME]: 'dropped' }]);
    expect(await sumBy(LINES, LINES_OUTCOME)).toEqual({ dropped: 2 });
    expect(logs('workflows.logs_dropped')).toEqual([
      { [TENANT]: tenantId, 'tayzu.workflow.reason': reason, 'tayzu.workflow.count': 2 },
    ]);
  });

  it.each([
    ['the same `webhook-id`: the first request had the old value', true, 'tayzu'],
    ['another `webhook-id`: no request that is open had it', false, 'receiver'],
  ])('was changed between two tries with %s', async (_what, isSame, source) => {
    const target = await db.workflow({
      definition: chain(webhook('hook', { synchronized: false, ...NAMES_DEPLOY })),
    });
    const { tenantId } = target;
    const secret = { tenantId, name: 'DEPLOY' };
    await storeSecret(db, secret, 'the old value', KEY);
    const runId = await db.run(target, { state: 'waiting', createdAt: new Date() });
    const first = await db.node(target, runId, 'hook', { state: 'failed', reason: 'timeout' });
    await storeSecret(db, secret, VALUE, KEY);
    const nodeRunId = await db.node(target, runId, 'hook', {
      state: 'waiting',
      attempt: 2,
      ...(isSame && { webhookId: first }),
    });
    const claims = { tenantId, runId, nodeRunId, expiresAt: new Date() };
    expect(await storeLogs(db.app, claims, says('a line'))).toBe('accepted');

    await show();

    expect(await logsOf(db, nodeRunId)).toMatchObject([{ shown: true, content: { source } }]);
  });
});

it('one organization that fails: the others go on, and its lines wait for the next round', async () => {
  const [broken, other] = [await stepWithSecret(), await stepWithSecret()];
  for (const { claims } of [broken, other]) await storeLogs(db.app, claims, says(`has ${VALUE}`));
  const real = realSecrets();
  const failure = new Error('the database did not answer');
  const secrets: typeof real = {
    ...real,
    open: (tenantId, ...rest) =>
      tenantId === broken.tenantId ? Promise.reject(failure) : real.open(tenantId, ...rest),
  };

  const errors = await show({ secrets });

  expect(new Set(errors)).toEqual(new Set([failure]));
  const lines = [{ level: 'INFO', message: 'has ***' }];
  const shown = [{ seq: 1, shown: true, content: { source: 'receiver', lines } }];
  expect(await logsOf(db, other.nodeRunId)).toEqual(shown);
  expect(await logsOf(db, broken.nodeRunId)).toMatchObject([{ shown: false }]);

  expect(await show()).toEqual([]);
  expect(await logsOf(db, broken.nodeRunId)).toEqual(shown);
});

it('leaves the rest of an organization for later when its turn is long', async () => {
  const { claims, nodeRunId } = await waitingStep(db);
  for (const line of ['1', '2', '3']) await storeLogs(db.app, claims, says(line));
  const secrets = realSecrets();
  const round = createShowLogs({ pool: db.app, workerPool: db.workers[0], secrets, turnMs: 0 });
  const options = { signal: new AbortController().signal, onError: () => expect.unreachable() };

  expect(await round(options)).toBe(true);
  expect((await logsOf(db, nodeRunId)).map(({ shown }) => shown)).toEqual([true, false, false]);

  while (await round(options));
  expect((await logsOf(db, nodeRunId)).map(({ shown }) => shown)).toEqual([true, true, true]);
});

it('two workers at once show each row once', async () => {
  const steps = [await stepWithSecret(), await stepWithSecret()];
  for (const { claims } of steps) {
    for (let request = 0; request < 5; request += 1) {
      await storeLogs(db.app, claims, says(`has ${VALUE}`, String(request)));
    }
  }

  expect((await Promise.all([show({ worker: 0 }), show({ worker: 1 })])).flat()).toEqual([]);
  // What one of them left to the other.
  expect(await show()).toEqual([]);

  for (const { nodeRunId } of steps) {
    expect(await logsOf(db, nodeRunId)).toEqual(
      [0, 1, 2, 3, 4].map((request) => ({
        seq: request + 1,
        shown: true,
        content: {
          source: 'receiver',
          lines: ['has ***', String(request)].map((message) => ({ level: 'INFO', message })),
        },
      })),
    );
  }
  expect(await sumBy(LINES, LINES_OUTCOME)).toEqual({ shown: 20 });
});

import { execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FixedMessageError } from '../scripts/script-config.js';
import {
  answerText,
  createFakeFetch,
  hangUntilAborted,
  routeByQuery,
  type FakeFetch,
  type FetchResponder,
} from './__fixtures__/log-analytics-fetch.js';
import { logAnalyticsBody } from './__fixtures__/log-analytics-query.js';
import type { Telemetry } from './telemetry.js';

/**
 * `048` task 11.2 (design D13, Q34): the manual ACS smoke script lives in
 * `apps/api/scripts/acs-email-smoke.ts`. Nothing here reaches Azure: `@azure/identity`'s
 * `AzureCliCredential` and `@tayzu/auth`'s Azure sender are recording fakes, and every other
 * export stays the real one, so the other scripts load as they do in production.
 *
 * Production symbol expected: `main(options?: { env?: Env }): Promise<void>` exported by
 * `scripts/acs-email-smoke.ts`, with an entry-point guard so that importing it runs
 * nothing. It refuses a set `ACS_CONNECTION_STRING` by rejecting with a
 * `FixedMessageError` before it builds anything; otherwise it builds `new
 * AzureCliCredential()` and `createAzureCommunicationEmailSender({ endpoint, senderAddress,
 * credential })` from `ACS_ENDPOINT` and `EMAIL_SENDER_ADDRESS`, sends the fixed
 * admin-accepted notice to `SMOKE_RECIPIENT`, and prints only `ok`, or only `failed` with
 * `process.exitCode = 1`.
 */
const smoke = vi.hoisted(() => ({
  credentials: [] as object[],
  senderOptions: [] as Record<string, unknown>[],
  sends: [] as { to: string; template: unknown }[],
  failSend: false,
}));

/**
 * `046` task 10a.4: the orphan-marker check's managed identity credential, recorded. Each
 * construction keeps its arguments; each `getToken` keeps its scopes and resolves to `token`.
 */
const managedIdentity = vi.hoisted(() => ({
  constructions: [] as unknown[][],
  scopes: [] as unknown[],
  token: 'managed-identity-token-value-0123456789',
}));

vi.mock('@azure/identity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@azure/identity')>()),
  AzureCliCredential: class {
    constructor() {
      smoke.credentials.push(this);
    }

    getToken() {
      return Promise.reject(new Error('stub credential: no token in tests'));
    }
  },
  ManagedIdentityCredential: class {
    constructor(...args: unknown[]) {
      managedIdentity.constructions.push(args);
    }

    getToken(scopes: unknown) {
      managedIdentity.scopes.push(scopes);
      return Promise.resolve({
        token: managedIdentity.token,
        expiresOnTimestamp: Date.now() + 3_600_000,
      });
    }
  },
}));

vi.mock('@tayzu/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tayzu/auth')>()),
  createAzureCommunicationEmailSender: (options: Record<string, unknown>) => {
    smoke.senderOptions.push(options);
    return {
      send: (to: string, template: unknown) => {
        smoke.sends.push({ to, template });
        return smoke.failSend
          ? Promise.reject(new Error(`provider refused ${to}`))
          : Promise.resolve();
      },
    };
  },
}));

/**
 * `043` task 1.4: Vitest includes only `src/**`, so the maintenance scripts
 * under `apps/api/scripts/` are imported from here to prove each module
 * loads. Each script's behavior is tested by its own task.
 */
describe('@tayzu/api maintenance scripts smoke', () => {
  it.each([
    ['backfill-user-blueprint', () => import('../scripts/backfill-user-blueprint.js')],
    ['reconcile-users', () => import('../scripts/reconcile-users.js')],
    ['bootstrap-admin', () => import('../scripts/bootstrap-admin.js')],
  ])('loads scripts/%s.ts', async (_name, load) => {
    const module = await load();

    expect(module).toBeTypeOf('object');
  });
});

describe('@tayzu/api maintenance scripts smoke (044)', () => {
  it('loads scripts/recover-admin-mfa.ts', async () => {
    const module = await import('../scripts/recover-admin-mfa.js');

    expect(module).toBeTypeOf('object');
  });
});

describe('@tayzu/api maintenance scripts smoke (045)', () => {
  it.each([
    ['purge-job', () => import('../scripts/purge-job.js')],
    ['cancel-org-deletion', () => import('../scripts/cancel-org-deletion.js')],
  ])('loads scripts/%s.ts', async (_name, load) => {
    const module = await load();

    expect(module).toBeTypeOf('object');
  });
});

describe('@tayzu/api maintenance scripts smoke (048)', () => {
  it.each([['purge-warning-job', () => import('../scripts/purge-warning-job.js')]])(
    'loads scripts/%s.ts',
    async (_name, load) => {
      const module = await load();

      expect(module).toBeTypeOf('object');
    },
  );
});

/**
 * `046` task 10.4 (design D12, the Job bullet): the rate-limit prune job lives in
 * `apps/api/scripts/prune-rate-limit-job.ts` and exports `main`, whose entry-point guard keeps
 * an import from running it (as `purge-warning-job.ts`'s does). Its behavior is tested by tasks
 * 10.5 to 10.7 (`prune-rate-limit-job.int.test.ts`).
 */
describe('@tayzu/api maintenance scripts smoke (046)', () => {
  it.each([['prune-rate-limit-job', () => import('../scripts/prune-rate-limit-job.js')]])(
    'loads scripts/%s.ts and exports its main without running it',
    async (_name, load) => {
      const module = await load();

      expect(module).toBeTypeOf('object');
      expect(module.main).toBeTypeOf('function');
    },
  );

  // Task 10a.4 (design D19): the orphan-marker check's entry point; its behavior is tested by
  // the entry-point block at the end of this file.
  it('loads scripts/orphan-marker-check-job.ts and exports its main without running it', async () => {
    const module: Readonly<Record<string, unknown>> =
      await import('../scripts/orphan-marker-check-job.js');

    expect(module).toBeTypeOf('object');
    expect(module['main']).toBeTypeOf('function');
  });
});

describe('@tayzu/api manual ACS smoke script (048 task 11.2)', () => {
  const ENDPOINT = 'https://acs-test.communication.azure.com/';
  const SENDER = 'DoNotReply@mail.tayzu.example';
  const RECIPIENT = 'marker-smoke-recipient@example.com';
  const ACCESS_KEY = Buffer.from('smoke-'.repeat(6)).toString('base64');
  const CONNECTION_STRING = `endpoint=${ENDPOINT};accesskey=${ACCESS_KEY}`;

  let output: string[];
  let savedExitCode: typeof process.exitCode;

  beforeEach(() => {
    smoke.credentials.length = 0;
    smoke.senderOptions.length = 0;
    smoke.sends.length = 0;
    smoke.failSend = false;
    savedExitCode = process.exitCode;
    output = [];
    const record = (...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    };
    for (const method of ['log', 'error', 'warn', 'info', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation(record);
    }
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((chunk: unknown) => {
        output.push(String(chunk));
        return true;
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = savedExitCode;
  });

  function smokeEnv(overrides: Record<string, string | undefined> = {}) {
    return {
      ACS_ENDPOINT: ENDPOINT,
      EMAIL_SENDER_ADDRESS: SENDER,
      SMOKE_RECIPIENT: RECIPIENT,
      ...overrides,
    };
  }

  /** Every line the script wrote, through console or the standard streams. */
  function printed(): string[] {
    return output.map((line) => line.trim()).filter((line) => line.length > 0);
  }

  it('loads scripts/acs-email-smoke.ts without running it', async () => {
    const module = await import('../scripts/acs-email-smoke.js');

    expect(module).toBeTypeOf('object');
    expect(module.main).toBeTypeOf('function');
    expect(smoke.credentials).toHaveLength(0);
    expect(smoke.sends).toHaveLength(0);
  });

  it('refuses a set ACS_CONNECTION_STRING with a fixed message, before building any credential or sender', async () => {
    const { main } = await import('../scripts/acs-email-smoke.js');

    const error: unknown = await main({
      env: smokeEnv({ ACS_CONNECTION_STRING: CONNECTION_STRING }),
    }).then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(FixedMessageError);
    const message = (error as Error).message;
    expect(message).toContain('ACS_CONNECTION_STRING');
    expect(message).not.toContain(ACCESS_KEY);
    expect(message).not.toContain('accesskey');
    expect(smoke.credentials).toHaveLength(0);
    expect(smoke.senderOptions).toHaveLength(0);
    expect(smoke.sends).toHaveLength(0);
    expect(printed().join('\n')).not.toContain(ACCESS_KEY);
    expect(printed().join('\n')).not.toContain('accesskey');
  });

  it('builds an AzureCliCredential and the injected-credential adapter from ACS_ENDPOINT and the sender address, sends to SMOKE_RECIPIENT and prints only ok', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { main } = await import('../scripts/acs-email-smoke.js');

    await main({ env: smokeEnv() });

    expect(smoke.credentials).toHaveLength(1);
    expect(smoke.senderOptions).toHaveLength(1);
    const options = smoke.senderOptions[0] ?? {};
    expect(options['endpoint']).toBe(ENDPOINT);
    expect(options['senderAddress']).toBe(SENDER);
    expect(options['credential']).toBe(smoke.credentials[0]);
    expect('connectionString' in options).toBe(false);
    expect('client' in options).toBe(false);
    expect(smoke.sends).toEqual([{ to: RECIPIENT, template: { kind: 'AdminAcceptedNotice' } }]);
    expect(printed()).toEqual(['ok']);
    expect(process.exitCode ?? 0).toBe(savedExitCode ?? 0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('prints only failed, and exits non-zero, when the provider refuses the message', async () => {
    smoke.failSend = true;
    const { main } = await import('../scripts/acs-email-smoke.js');

    await main({ env: smokeEnv() });

    expect(smoke.sends).toHaveLength(1);
    expect(printed()).toEqual(['failed']);
    expect(printed().join('\n')).not.toContain('marker-smoke-recipient');
    expect(process.exitCode).toBe(1);
  });
});

/**
 * `046` task 10a.4 (design D19 "The orphan-marker check"; Resolved decision Q96): the entry point
 * of `apps/api/scripts/orphan-marker-check-job.ts`. D19, quoted where it binds this block:
 *
 * - "**Job**: [...] package script `identity:orphan-marker-check`, daily ACA job [...]. It has
 *   no database access. Its entry point refuses to start without telemetry, as the warning
 *   job's does. In `script-config.ts` it declares only `ORPHAN_CHECK_WORKSPACE_ID`".
 * - "sent to the Log Analytics query API (`https://api.loganalytics.azure.com/v1/workspaces/<id>/query`,
 *   timespan `P16D`) with a token for `https://api.loganalytics.azure.com/.default` from
 *   `@azure/identity`'s managed identity credential (already a dependency; no new one)".
 * - "no response text, workspace id or token reaches a signal or an error."
 *
 * The behaviour of a run (the queries, the events, the untrusted answer) is tasks 10a.2 and
 * 10a.3's (`orphan-marker-check-job.test.ts`, `orphan-marker-check-untrusted.test.ts`); this
 * block covers how `main` wires it. Nothing here reaches Azure: `ManagedIdentityCredential` is
 * the recording fake of the `@azure/identity` mock above, `fetch` is stubbed with the recording
 * fake of `__fixtures__/log-analytics-fetch.ts`, and `runScript`'s final flush is a counted fake.
 *
 * Choices this block makes, where the design leaves the form open, following the prune job's
 * and the warning job's entry points (`prune-rate-limit-job.ts`, `purge-warning-job.ts`):
 *
 * - The guard ignores `NODE_ENV` and runs before any configuration, credential, request or
 *   telemetry; its two fixed messages follow the other jobs' wording.
 * - The credential is the job's user-assigned identity: `new ManagedIdentityCredential` with the
 *   client id of `AZURE_CLIENT_ID` (a platform identity variable every job receives, task 6.1, as
 *   `src/email-sender.ts` builds the API's). `AZURE_CLIENT_ID` unset is left open.
 * - The client timeout is 120 000 ms (two minutes): below the query API's own three-minute
 *   default, far below the job's 1 800 s replica timeout, and long enough that a slow but
 *   healthy 16-day query is not reported as a failed run (which pages at Sev 1, D11). It covers
 *   the token and the whole response, as `createLogAnalyticsQueryClient` does.
 * - `main` reads `fetch` from the global scope when it runs (it takes no fetch option).
 *
 * Production symbols expected:
 *
 * ```ts
 * // apps/api/scripts/orphan-marker-check-job.ts
 * export interface OrphanMarkerCheckJobOptions {
 *   readonly env?: Readonly<Record<string, string | undefined>>; // defaults to process.env
 *   readonly telemetry?: Telemetry; // replaces startTelemetry(env); a test seam
 * }
 * export function main(options?: OrphanMarkerCheckJobOptions): Promise<void>;
 * ```
 *
 * with an entry-point guard (`isEntryPoint()`, as the prune job's) that prints
 * `orphan-marker-check-job failed: <fixed message>` on stderr and sets `process.exitCode = 1`.
 */
describe('@tayzu/api orphan-marker check entry point (046 task 10a.4, design D19, Q96)', () => {
  const TELEMETRY_DISABLED_MESSAGE =
    'orphan-marker-check-job refuses to run with TAYZU_TELEMETRY_DISABLED=true.';
  const NO_ENDPOINT_MESSAGE =
    'orphan-marker-check-job requires an OTLP endpoint (OTEL_EXPORTER_OTLP_ENDPOINT).';
  const LOG_ANALYTICS_SCOPE = 'https://api.loganalytics.azure.com/.default';
  const QUERY_URL_PREFIX = 'https://api.loganalytics.azure.com/v1/workspaces/';
  /** The chosen client timeout (see above). */
  const QUERY_TIMEOUT_MS = 120_000;
  const WORKSPACE_ID = '5ca1ab1e-0000-4000-8000-0000000000a1';
  const CLIENT_ID = '0c11e470-0000-4000-8000-0000000000c1';

  /** The expected signature of the module's `main` (see above). */
  type OrphanMarkerCheckMain = (options?: {
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly telemetry?: Telemetry;
  }) => Promise<void>;

  /** The module's `main`; fails the case when the module exports none. */
  async function loadMain(): Promise<OrphanMarkerCheckMain> {
    const module: Readonly<Record<string, unknown>> =
      await import('../scripts/orphan-marker-check-job.js');
    const main = module['main'];
    expect(main, 'scripts/orphan-marker-check-job.ts exports main').toBeTypeOf('function');
    return main as OrphanMarkerCheckMain;
  }

  let savedExitCode: typeof process.exitCode;

  beforeEach(() => {
    managedIdentity.constructions.length = 0;
    managedIdentity.scopes.length = 0;
    savedExitCode = process.exitCode;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    process.exitCode = savedExitCode;
  });

  /**
   * The job's environment as `infra/workloads.json` gives it (its one variable, the identity
   * and the telemetry variables; the endpoint is never dialled, the telemetry is injected),
   * with `changes` applied (`undefined` removes a variable).
   */
  function jobEnv(
    changes: Readonly<Record<string, string | undefined>> = {},
  ): Record<string, string | undefined> {
    const env: Record<string, string | undefined> = {
      ORPHAN_CHECK_WORKSPACE_ID: WORKSPACE_ID,
      AZURE_CLIENT_ID: CLIENT_ID,
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
      OTEL_SERVICE_NAME: 'tayzu-orphan-marker-check',
    };
    for (const [name, value] of Object.entries(changes)) {
      if (value === undefined) {
        Reflect.deleteProperty(env, name);
      } else {
        env[name] = value;
      }
    }
    return env;
  }

  /** `runScript`'s flush, counted: a refused start starts no telemetry, so it flushes none. */
  function countedTelemetry(): {
    readonly telemetry: Telemetry;
    readonly shutdowns: () => number;
  } {
    let shutdowns = 0;
    return {
      telemetry: {
        shutdown() {
          shutdowns += 1;
          return Promise.resolve();
        },
      },
      shutdowns: () => shutdowns,
    };
  }

  /** Replaces the global `fetch` with a recording fake answering through `respond`. */
  function stubFetch(respond: FetchResponder): FakeFetch {
    const fake = createFakeFetch(respond);
    vi.stubGlobal('fetch', fake.fetch);
    return fake;
  }

  /** Both queries answered 200 with no row: a completed run that finds no orphan. */
  function emptyAnswers(): FetchResponder {
    const body = JSON.stringify(logAnalyticsBody([]));
    return routeByQuery({
      markerSeen: () => answerText(200, body),
      deletionRequested: () => answerText(200, body),
    });
  }

  async function settle(run: Promise<unknown>): Promise<{ readonly error: unknown }> {
    return run.then(
      () => ({ error: undefined }),
      (error: unknown) => ({ error }),
    );
  }

  /** Every scope requested, each `getToken` call's scopes as a list. */
  function requestedScopes(): string[][] {
    return managedIdentity.scopes.map((scopes) =>
      Array.isArray(scopes) ? scopes.map(String) : [String(scopes)],
    );
  }

  /** The client id each `ManagedIdentityCredential` was built with (string or options form). */
  function constructedClientIds(): unknown[] {
    return managedIdentity.constructions.map((args) => {
      const first = args[0];
      if (typeof first === 'string') return first;
      if (typeof first === 'object' && first !== null) {
        return (first as Readonly<Record<string, unknown>>)['clientId'];
      }
      return undefined;
    });
  }

  function expectNothingStarted(fake: FakeFetch): void {
    expect(managedIdentity.constructions, 'no credential is built').toEqual([]);
    expect(managedIdentity.scopes, 'no token is requested').toEqual([]);
    expect(fake.calls, 'no query is sent').toEqual([]);
  }

  function expectNoSecretIn(text: string): void {
    expect(text, 'no workspace id').not.toContain(WORKSPACE_ID);
    expect(text, 'no token').not.toContain(managedIdentity.token);
    expect(text, 'no client id').not.toContain(CLIENT_ID);
  }

  it('importing the module runs nothing: no credential, token or query', async () => {
    const fake = stubFetch(emptyAnswers());

    const main = await loadMain();

    expect(main).toBeTypeOf('function');
    expectNothingStarted(fake);
  });

  describe('The check needs telemetry: it refuses to start before any configuration, credential, query or telemetry', () => {
    describe.each([
      { nodeEnv: 'test' },
      { nodeEnv: 'production' },
      { nodeEnv: 'development' },
      { nodeEnv: undefined },
    ])('under NODE_ENV=$nodeEnv', ({ nodeEnv }) => {
      it.each([
        {
          start: 'TAYZU_TELEMETRY_DISABLED=true, even with an endpoint set',
          changes: { TAYZU_TELEMETRY_DISABLED: 'true' },
          message: TELEMETRY_DISABLED_MESSAGE,
        },
        {
          start: 'no OTLP endpoint variable set',
          changes: { OTEL_EXPORTER_OTLP_ENDPOINT: undefined },
          message: NO_ENDPOINT_MESSAGE,
        },
        {
          start: 'an empty OTLP endpoint value',
          changes: { OTEL_EXPORTER_OTLP_ENDPOINT: '' },
          message: NO_ENDPOINT_MESSAGE,
        },
        {
          start: 'TAYZU_TELEMETRY_DISABLED=true and no workspace id (the guard comes first)',
          changes: { TAYZU_TELEMETRY_DISABLED: 'true', ORPHAN_CHECK_WORKSPACE_ID: undefined },
          message: TELEMETRY_DISABLED_MESSAGE,
        },
        {
          start: 'no OTLP endpoint and a malformed workspace id (the guard comes first)',
          changes: {
            OTEL_EXPORTER_OTLP_ENDPOINT: undefined,
            ORPHAN_CHECK_WORKSPACE_ID: 'not-a-workspace-id',
          },
          message: NO_ENDPOINT_MESSAGE,
        },
      ])(
        'WHEN the check starts with $start, THEN main rejects with the fixed message',
        async ({ changes, message }) => {
          const fake = stubFetch(emptyAnswers());
          const { telemetry, shutdowns } = countedTelemetry();
          const main = await loadMain();

          const { error } = await settle(
            main({ env: jobEnv({ NODE_ENV: nodeEnv, ...changes }), telemetry }),
          );

          expect(error, 'a refusal of the guard').toBeInstanceOf(FixedMessageError);
          expect((error as Error).message, 'the fixed message').toBe(message);
          expectNothingStarted(fake);
          expect(shutdowns(), 'no telemetry was started, so none is flushed').toBe(0);
        },
      );
    });

    it('accepts a start with only a per-signal endpoint set: it reaches its query', async () => {
      const fake = stubFetch(emptyAnswers());
      const { telemetry, shutdowns } = countedTelemetry();
      const main = await loadMain();

      const { error } = await settle(
        main({
          env: jobEnv({
            NODE_ENV: 'production',
            OTEL_EXPORTER_OTLP_ENDPOINT: undefined,
            OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'http://127.0.0.1:4318/v1/logs',
          }),
          telemetry,
        }),
      );

      expect(error, 'the guard let the start through').toBeUndefined();
      expect(fake.calls.length, 'the two queries were sent').toBe(2);
      expect(shutdowns(), 'the final flush ran once').toBe(1);
    });
  });

  describe('the configuration is the one variable of script-config.ts, read after the guard', () => {
    it('a missing ORPHAN_CHECK_WORKSPACE_ID rejects with the fixed message before any credential or query', async () => {
      const fake = stubFetch(emptyAnswers());
      const { telemetry } = countedTelemetry();
      const main = await loadMain();

      const { error } = await settle(
        main({ env: jobEnv({ ORPHAN_CHECK_WORKSPACE_ID: undefined }), telemetry }),
      );

      expect(error).toBeInstanceOf(FixedMessageError);
      expect((error as Error).message).toBe('ORPHAN_CHECK_WORKSPACE_ID is required.');
      expectNothingStarted(fake);
    });

    it('a workspace id that is not a GUID rejects with a fixed message that holds no value, before any credential or query', async () => {
      const fake = stubFetch(emptyAnswers());
      const { telemetry } = countedTelemetry();
      const main = await loadMain();
      const malformed = `${WORKSPACE_ID}/../other-workspace`;

      const { error } = await settle(
        main({ env: jobEnv({ ORPHAN_CHECK_WORKSPACE_ID: malformed }), telemetry }),
      );

      expect(error).toBeInstanceOf(FixedMessageError);
      const message = (error as Error).message;
      expect(message.startsWith('ORPHAN_CHECK_WORKSPACE_ID is malformed'), message).toBe(true);
      expect(message).not.toContain('other-workspace');
      expectNoSecretIn(message);
      expectNothingStarted(fake);
    });
  });

  describe("the token comes from the job's managed identity, for the Log Analytics query API", () => {
    it("builds one ManagedIdentityCredential with AZURE_CLIENT_ID's client id and asks it only for https://api.loganalytics.azure.com/.default", async () => {
      stubFetch(emptyAnswers());
      const { telemetry } = countedTelemetry();
      const main = await loadMain();

      const { error } = await settle(main({ env: jobEnv(), telemetry }));

      expect(error, 'a completed run').toBeUndefined();
      expect(managedIdentity.constructions, 'one credential').toHaveLength(1);
      expect(constructedClientIds(), "the job's user-assigned identity").toEqual([CLIENT_ID]);
      const options = managedIdentity.constructions[0]?.[0];
      if (typeof options === 'object' && options !== null) {
        expect(options, 'a client id, not a resource or object id').not.toHaveProperty(
          'resourceId',
        );
        expect(options, 'a client id, not a resource or object id').not.toHaveProperty('objectId');
      }
      expect(requestedScopes().length, 'a token was requested').toBeGreaterThan(0);
      for (const scopes of requestedScopes()) {
        expect(scopes, 'the one scope of the query API').toEqual([LOG_ANALYTICS_SCOPE]);
      }
    });

    it("sends both queries to the workspace's query URL with that token as the bearer, and flushes once", async () => {
      const fake = stubFetch(emptyAnswers());
      const { telemetry, shutdowns } = countedTelemetry();
      const main = await loadMain();

      const { error } = await settle(main({ env: jobEnv(), telemetry }));

      expect(error, 'a completed run').toBeUndefined();
      expect(fake.calls).toHaveLength(2);
      for (const call of fake.calls) {
        expect(call.method).toBe('POST');
        expect(call.url).toBe(`${QUERY_URL_PREFIX}${WORKSPACE_ID}/query`);
        expect(call.headers.get('authorization')).toBe(`Bearer ${managedIdentity.token}`);
        expect(call.signal, 'an abort signal for the timeout').toBeInstanceOf(AbortSignal);
      }
      expect(shutdowns(), 'the final flush ran once').toBe(1);
    });
  });

  describe('the client times out after 120 000 ms', () => {
    it('a query that does not answer is aborted at 120 000 ms, not before, and main rejects with a message that holds no workspace id or token', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const networkError = new Error(
        `request to ${QUERY_URL_PREFIX}${WORKSPACE_ID}/query aborted, token ${managedIdentity.token}`,
      );
      const fake = stubFetch((call) => hangUntilAborted(call, networkError));
      const { telemetry } = countedTelemetry();
      const main = await loadMain();

      let settled = false;
      const run = settle(main({ env: jobEnv(), telemetry })).finally(() => {
        settled = true;
      });

      await vi.advanceTimersByTimeAsync(QUERY_TIMEOUT_MS - 1);
      expect(fake.calls, 'both queries were sent').toHaveLength(2);
      expect(
        fake.calls.map((call) => call.signal?.aborted),
        'no query is aborted before the timeout',
      ).toEqual([false, false]);
      expect(settled, 'the run is still waiting').toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      expect(
        fake.calls.map((call) => call.signal?.aborted),
        'both queries are aborted at the timeout',
      ).toEqual([true, true]);

      const { error } = await run;
      expect(error, 'the run fails').toBeInstanceOf(Error);
      expectNoSecretIn((error as Error).message);
    });
  });

  describe('the real entry point', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const scriptPath = resolve(here, '../scripts/orphan-marker-check-job.ts');
    const apiRoot = resolve(here, '..');
    const execFileAsync = promisify(execFile);

    it('WHEN started with TAYZU_TELEMETRY_DISABLED=true under NODE_ENV=production, THEN it exits non-zero with the fixed message on stderr and nothing on stdout', async () => {
      const childEnv: Record<string, string> = { PATH: process.env['PATH'] ?? '' };
      for (const [name, value] of Object.entries(
        jobEnv({ NODE_ENV: 'production', TAYZU_TELEMETRY_DISABLED: 'true' }),
      )) {
        if (value !== undefined) childEnv[name] = value;
      }

      const outcome = await execFileAsync(process.execPath, ['--import', 'tsx', scriptPath], {
        cwd: apiRoot,
        env: childEnv,
        timeout: 50_000,
      }).then(
        () => ({ code: 0, stdout: '', stderr: '' }),
        (error: unknown) => {
          const failure = error as { code?: number; stdout?: string; stderr?: string };
          return {
            code: failure.code ?? 1,
            stdout: failure.stdout ?? '',
            stderr: failure.stderr ?? '',
          };
        },
      );

      expect(outcome.code, 'a non-zero exit').not.toBe(0);
      expect(outcome.stderr, 'the fixed message').toContain(
        `orphan-marker-check-job failed: ${TELEMETRY_DISABLED_MESSAGE}`,
      );
      expectNoSecretIn(outcome.stderr);
      expect(outcome.stdout.trim(), 'nothing on stdout').toBe('');
    }, 60_000);
  });
});

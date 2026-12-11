import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FixedMessageError } from '../scripts/script-config.js';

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

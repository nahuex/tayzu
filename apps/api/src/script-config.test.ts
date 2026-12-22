/**
 * `043` task 2.0b (design D9, Resolved decisions Q114 and Q116): the
 * maintenance scripts read `apps/api/scripts/script-config.ts`, which reads
 * only the variables a script declares.
 */
import { describe, expect, it } from 'vitest';

import {
  FixedMessageError,
  loadScriptConfig,
  OPERATOR_ID_PATTERN,
  SCRIPT_VARIABLES,
} from '../scripts/script-config.js';

const SECRET = 'script-config-s3cr3t-value-0123456789';
const FULL_ENV = {
  DATABASE_URL: 'postgres://app@localhost:5432/db',
  AUTH_DATABASE_URL: 'postgres://auth@localhost:5432/db',
  // 048 D4: the versioned list replaces the retired single secret.
  BETTER_AUTH_SECRETS: `1:${SECRET}`,
  CERBOS_ADDRESS: '127.0.0.1:3593',
  TAYZU_OPERATOR_ID: 'gh:12345',
} as const;

/** An env that records every name read from it. */
function recordingEnv(values: Record<string, string>): {
  env: Record<string, string | undefined>;
  reads: Set<string>;
} {
  const reads = new Set<string>();
  const env = new Proxy<Record<string, string | undefined>>(values, {
    get(target, name) {
      if (typeof name === 'string') reads.add(name);
      return target[name as string];
    },
  });
  return { env, reads };
}

/**
 * 050 D3 (Q11): every script reads the two retired ACS variables only to refuse them, so they are
 * the names a script may read without declaring them.
 */
const RETIRED_ACS: ReadonlySet<string> = new Set(['ACS_CONNECTION_STRING', 'ACS_ENDPOINT']);

/** The names read, without the retired ones each script reads only to refuse them (050 D3). */
function declaredReads(reads: ReadonlySet<string>): string[] {
  return [...reads].filter((name) => !RETIRED_ACS.has(name)).sort();
}

/** 050 D3: the relay variables an email-sending script declares, required only for `smtp`. */
const SMTP_VARIABLES = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USERNAME', 'SMTP_PASSWORD'] as const;

/**
 * `046` task 10a.4: a sample Log Analytics workspace customer id (`ORPHAN_CHECK_WORKSPACE_ID`), a
 * GUID, so that every script can start beside the orphan-marker check's variable.
 */
const SAMPLE_WORKSPACE_ID = 'a1b2c3d4-0000-4000-8000-00000000f00d';

function without(name: keyof typeof FULL_ENV): Record<string, string> {
  return Object.fromEntries(Object.entries(FULL_ENV).filter(([key]) => key !== name));
}

describe('loadScriptConfig', () => {
  it('reads only the variables the script declares', () => {
    const { env, reads } = recordingEnv({ ...FULL_ENV });
    const config = loadScriptConfig('backfill-user-blueprint', env);
    expect(declaredReads(reads)).toEqual([...SCRIPT_VARIABLES['backfill-user-blueprint']].sort());
    expect(Object.keys(config).sort()).toEqual(
      [...SCRIPT_VARIABLES['backfill-user-blueprint']].sort(),
    );
  });

  it('succeeds with only its own variables set', () => {
    expect(
      loadScriptConfig('backfill-user-blueprint', {
        DATABASE_URL: FULL_ENV.DATABASE_URL,
        AUTH_DATABASE_URL: FULL_ENV.AUTH_DATABASE_URL,
        CERBOS_ADDRESS: FULL_ENV.CERBOS_ADDRESS,
      }),
    ).toEqual({
      DATABASE_URL: FULL_ENV.DATABASE_URL,
      AUTH_DATABASE_URL: FULL_ENV.AUTH_DATABASE_URL,
      CERBOS_ADDRESS: FULL_ENV.CERBOS_ADDRESS,
    });
  });

  it('a missing variable fails only the script that needs it', () => {
    const env = without('TAYZU_OPERATOR_ID');
    expect(() => loadScriptConfig('backfill-user-blueprint', env)).not.toThrow();
    expect(() => loadScriptConfig('reconcile-users', env)).toThrow('TAYZU_OPERATOR_ID is required');
    expect(() => loadScriptConfig('bootstrap-admin', env)).toThrow('TAYZU_OPERATOR_ID is required');
  });

  it('neither the backfill nor the reconcile declares or reads BETTER_AUTH_SECRETS', () => {
    for (const script of ['backfill-user-blueprint', 'reconcile-users'] as const) {
      expect(SCRIPT_VARIABLES[script] as readonly string[]).not.toContain('BETTER_AUTH_SECRETS');
      expect(SCRIPT_VARIABLES[script] as readonly string[]).not.toContain('BETTER_AUTH_SECRET');
      const { env, reads } = recordingEnv(without('BETTER_AUTH_SECRETS'));
      loadScriptConfig(script, env);
      expect(reads.has('BETTER_AUTH_SECRETS')).toBe(false);
      expect(reads.has('BETTER_AUTH_SECRET')).toBe(false);
    }
  });

  it.each(['backfill-user-blueprint', 'reconcile-users'] as const)(
    '%s declares CERBOS_ADDRESS and refuses to start without it',
    (script) => {
      expect(SCRIPT_VARIABLES[script] as readonly string[]).toContain('CERBOS_ADDRESS');
      expect(() => loadScriptConfig(script, without('CERBOS_ADDRESS'))).toThrow(
        'CERBOS_ADDRESS is required',
      );
    },
  );

  it.each(['reconcile-users', 'bootstrap-admin'] as const)(
    '%s declares TAYZU_OPERATOR_ID and refuses to start without it',
    (script) => {
      expect(SCRIPT_VARIABLES[script] as readonly string[]).toContain('TAYZU_OPERATOR_ID');
      expect(() => loadScriptConfig(script, without('TAYZU_OPERATOR_ID'))).toThrow(
        'TAYZU_OPERATOR_ID is required',
      );
      expect(() => loadScriptConfig(script, { ...FULL_ENV, TAYZU_OPERATOR_ID: '   ' })).toThrow(
        'TAYZU_OPERATOR_ID is required',
      );
    },
  );

  it.each(['someone@example.com', 'a b', 'x'.repeat(129)])(
    'rejects a malformed operator id without echoing it',
    (bad) => {
      let message = '';
      try {
        loadScriptConfig('reconcile-users', { ...FULL_ENV, TAYZU_OPERATOR_ID: bad });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain('TAYZU_OPERATOR_ID is malformed');
      expect(message).not.toContain(bad);
    },
  );

  it('the bootstrap CLI requires a long enough secret and never echoes it', () => {
    let message = '';
    try {
      loadScriptConfig('bootstrap-admin', { ...FULL_ENV, BETTER_AUTH_SECRETS: '1:short-secret' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('BETTER_AUTH_SECRETS is malformed');
    expect(message).not.toContain('short-secret');
  });

  it('never puts a value in a missing-variable error', () => {
    let message = '';
    try {
      loadScriptConfig('reconcile-users', without('CERBOS_ADDRESS'));
    } catch (error) {
      message = (error as Error).message;
    }
    for (const value of Object.values(FULL_ENV)) {
      expect(message).not.toContain(value);
    }
  });
});

describe('recover-admin-mfa script configuration (044 task 11.1)', () => {
  const RECOVER_ENV = {
    AUTH_DATABASE_URL: 'postgres://auth-recover@localhost:5432/recover-db',
    TAYZU_OPERATOR_ID: 'gh:recover-operator',
    EMAIL_PROVIDER: 'smtp',
    EMAIL_SENDER_ADDRESS: 'sender-recover@mail.example.test',
    EMAIL_RECIPIENT_DOMAIN_ALLOWLIST: 'allowed-recover.example.test',
    // 050 D3: the relay variables replace the retired endpoint.
    SMTP_HOST: 'relay-recover.mail.example.test',
    SMTP_PORT: '587',
    SMTP_USERNAME: 'relay-user-recover',
    SMTP_PASSWORD: 'relay-password-recover',
  } as const;

  function recoverWithout(name: string): Record<string, string> {
    return Object.fromEntries(Object.entries(RECOVER_ENV).filter(([key]) => key !== name));
  }

  function messageOf(run: () => unknown): string {
    try {
      run();
    } catch (error) {
      return (error as Error).message;
    }
    return '';
  }

  describe('The command holds no signing key', () => {
    it('declares exactly the eleven variables and none of the signing or app ones', () => {
      const declared = SCRIPT_VARIABLES['recover-admin-mfa'] as readonly string[];
      expect([...declared].sort()).toEqual(
        [
          'AUTH_DATABASE_URL',
          'TAYZU_OPERATOR_ID',
          'EMAIL_PROVIDER',
          'EMAIL_SENDER_ADDRESS',
          'EMAIL_RECIPIENT_DOMAIN_ALLOWLIST',
          ...SMTP_VARIABLES,
          'EMAIL_DISABLED_TENANT_IDS',
          'INVITATION_EMAIL_KILL_SWITCH',
        ].sort(),
      );
      // 050 D3: the relay variables are declared; neither retired ACS variable is, and the
      // sender needs no managed-identity client id.
      expect(declared).not.toContain('ACS_ENDPOINT');
      expect(declared).not.toContain('ACS_CONNECTION_STRING');
      expect(declared).not.toContain('AZURE_CLIENT_ID');
      expect(declared).not.toContain('BETTER_AUTH_SECRETS');
      expect(declared).not.toContain('BETTER_AUTH_SECRET');
      expect(declared).not.toContain('DATABASE_URL');
      expect(declared).not.toContain('CERBOS_ADDRESS');
    });

    it('never reads a variable it does not declare', () => {
      const { env, reads } = recordingEnv({ ...FULL_ENV, ...RECOVER_ENV });
      loadScriptConfig('recover-admin-mfa', env);
      const declared = SCRIPT_VARIABLES['recover-admin-mfa'] as readonly string[];
      for (const name of declaredReads(reads)) expect(declared).toContain(name);
      expect(reads.has('BETTER_AUTH_SECRETS')).toBe(false);
      expect(reads.has('BETTER_AUTH_SECRET')).toBe(false);
      expect(reads.has('DATABASE_URL')).toBe(false);
      expect(reads.has('CERBOS_ADDRESS')).toBe(false);
    });
  });

  it('an unset optional variable does not fail', () => {
    const config: Record<string, string | undefined> = loadScriptConfig(
      'recover-admin-mfa',
      RECOVER_ENV,
    );
    expect(config['EMAIL_DISABLED_TENANT_IDS']).toBeUndefined();
    expect(config['INVITATION_EMAIL_KILL_SWITCH']).toBeUndefined();
    expect(config['AUTH_DATABASE_URL']).toBe(RECOVER_ENV.AUTH_DATABASE_URL);
  });

  it('returns the optional variables when they are set', () => {
    const config: Record<string, string | undefined> = loadScriptConfig('recover-admin-mfa', {
      ...RECOVER_ENV,
      EMAIL_DISABLED_TENANT_IDS: 'tenant-a,tenant-b',
      INVITATION_EMAIL_KILL_SWITCH: 'true',
    });
    expect(config['EMAIL_DISABLED_TENANT_IDS']).toBe('tenant-a,tenant-b');
    expect(config['INVITATION_EMAIL_KILL_SWITCH']).toBe('true');
  });

  describe('the SMTP variables are required only for `smtp` and the allowlist only for a real provider', () => {
    const NONE_ENV = {
      AUTH_DATABASE_URL: RECOVER_ENV.AUTH_DATABASE_URL,
      TAYZU_OPERATOR_ID: RECOVER_ENV.TAYZU_OPERATOR_ID,
      EMAIL_PROVIDER: 'none',
    };

    it('provider none needs no SMTP variable, no sender address and no allowlist', () => {
      expect(() => loadScriptConfig('recover-admin-mfa', NONE_ENV)).not.toThrow();
    });

    it.each([...SMTP_VARIABLES, 'EMAIL_SENDER_ADDRESS'])('provider smtp requires %s', (name) => {
      expect(() => loadScriptConfig('recover-admin-mfa', recoverWithout(name))).toThrow(
        `${name} is required`,
      );
    });

    it('provider smtp requires the recipient allowlist', () => {
      expect(() =>
        loadScriptConfig('recover-admin-mfa', recoverWithout('EMAIL_RECIPIENT_DOMAIN_ALLOWLIST')),
      ).toThrow('EMAIL_RECIPIENT_DOMAIN_ALLOWLIST is required');
    });

    it('provider smtp succeeds with every variable present', () => {
      expect(() => loadScriptConfig('recover-admin-mfa', RECOVER_ENV)).not.toThrow();
    });
  });

  describe('a missing required variable throws naming the variable and never a value', () => {
    it.each(['AUTH_DATABASE_URL', 'TAYZU_OPERATOR_ID', 'EMAIL_PROVIDER'])(
      'names %s only',
      (name) => {
        const message = messageOf(() =>
          loadScriptConfig('recover-admin-mfa', recoverWithout(name)),
        );
        expect(message).toContain(`${name} is required`);
        for (const value of Object.values(RECOVER_ENV)) expect(message).not.toContain(value);
      },
    );
  });

  describe('the exported pattern equals the one TAYZU_OPERATOR_ID is checked with', () => {
    it('is the catalog id pattern', () => {
      expect(OPERATOR_ID_PATTERN.source).toBe('^[A-Za-z0-9_.:-]{1,128}$');
      expect(OPERATOR_ID_PATTERN.flags).toBe('');
    });

    it.each(['gh:12345', 'a', 'x'.repeat(128), 'someone@example.com', 'a b', '', 'x'.repeat(129)])(
      'accepts and rejects the same values as the loader (%#)',
      (value) => {
        const accepted = OPERATOR_ID_PATTERN.test(value);
        const loaderAccepts =
          messageOf(() =>
            loadScriptConfig('reconcile-users', { ...FULL_ENV, TAYZU_OPERATOR_ID: value }),
          ) === '';
        expect(loaderAccepts).toBe(accepted);
      },
    );
  });
});

describe('purge and reversal script configuration (045 task 1.3)', () => {
  const DELETION_ENV = {
    ...FULL_ENV,
    PURGE_DATABASE_URL: 'postgres://purge@localhost:5432/purge-db',
    REVERSAL_DATABASE_URL: 'postgres://reversal@localhost:5432/reversal-db',
  } as const;

  function deletionWithout(name: keyof typeof DELETION_ENV): Record<string, string> {
    return Object.fromEntries(Object.entries(DELETION_ENV).filter(([key]) => key !== name));
  }

  it('the two new variables are read by their scripts', () => {
    const purge = recordingEnv({ ...DELETION_ENV });
    expect(loadScriptConfig('purge-job', purge.env)).toEqual({
      PURGE_DATABASE_URL: DELETION_ENV.PURGE_DATABASE_URL,
    });
    expect(declaredReads(purge.reads)).toEqual(['PURGE_DATABASE_URL']);

    const reversal = recordingEnv({ ...DELETION_ENV });
    expect(loadScriptConfig('cancel-org-deletion', reversal.env)).toEqual({
      REVERSAL_DATABASE_URL: DELETION_ENV.REVERSAL_DATABASE_URL,
      TAYZU_OPERATOR_ID: DELETION_ENV.TAYZU_OPERATOR_ID,
    });
    expect(declaredReads(reversal.reads)).toEqual(['REVERSAL_DATABASE_URL', 'TAYZU_OPERATOR_ID']);
  });

  it('a script reads only its own variables', () => {
    const purge = recordingEnv({ ...DELETION_ENV });
    loadScriptConfig('purge-job', purge.env);
    expect(purge.reads.has('REVERSAL_DATABASE_URL')).toBe(false);
    expect(purge.reads.has('DATABASE_URL')).toBe(false);

    const reversal = recordingEnv({ ...DELETION_ENV });
    loadScriptConfig('cancel-org-deletion', reversal.env);
    expect(reversal.reads.has('PURGE_DATABASE_URL')).toBe(false);
    expect(reversal.reads.has('DATABASE_URL')).toBe(false);

    for (const script of Object.keys(SCRIPT_VARIABLES) as (keyof typeof SCRIPT_VARIABLES)[]) {
      const declared = SCRIPT_VARIABLES[script] as readonly string[];
      expect(declared.includes('PURGE_DATABASE_URL')).toBe(script === 'purge-job');
      expect(declared.includes('REVERSAL_DATABASE_URL')).toBe(script === 'cancel-org-deletion');
    }
  });

  it('a missing one fails only the script that needs it', () => {
    const noPurge = deletionWithout('PURGE_DATABASE_URL');
    expect(() => loadScriptConfig('purge-job', noPurge)).toThrow('PURGE_DATABASE_URL is required');
    expect(() => loadScriptConfig('cancel-org-deletion', noPurge)).not.toThrow();
    expect(() => loadScriptConfig('reconcile-users', noPurge)).not.toThrow();

    const noReversal = deletionWithout('REVERSAL_DATABASE_URL');
    expect(() => loadScriptConfig('cancel-org-deletion', noReversal)).toThrow(
      'REVERSAL_DATABASE_URL is required',
    );
    expect(() => loadScriptConfig('purge-job', noReversal)).not.toThrow();
    expect(() => loadScriptConfig('reconcile-users', noReversal)).not.toThrow();

    expect(() =>
      loadScriptConfig('cancel-org-deletion', deletionWithout('TAYZU_OPERATOR_ID')),
    ).toThrow('TAYZU_OPERATOR_ID is required');
  });

  it.each(['PURGE_DATABASE_URL', 'REVERSAL_DATABASE_URL'] as const)(
    'a missing %s names the variable and never a value',
    (name) => {
      const script = name === 'PURGE_DATABASE_URL' ? 'purge-job' : 'cancel-org-deletion';
      let message = '';
      try {
        loadScriptConfig(script, deletionWithout(name));
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain(`${name} is required`);
      for (const value of Object.values(DELETION_ENV)) expect(message).not.toContain(value);
    },
  );
});

describe('the scripts read BETTER_AUTH_SECRETS (048 task 4.4, design D4)', () => {
  const RETIRED_VALUE = 'retired-single-secret-value-0123456789';
  const RETIREMENT_MESSAGE = 'BETTER_AUTH_SECRET is retired: set BETTER_AUTH_SECRETS instead.';
  /** Every variable any script declares, plus both secret names. */
  const EVERY_ENV = {
    ...FULL_ENV,
    BETTER_AUTH_SECRET: RETIRED_VALUE,
    PURGE_DATABASE_URL: 'postgres://purge@localhost:5432/purge-db',
    REVERSAL_DATABASE_URL: 'postgres://reversal@localhost:5432/reversal-db',
    // 048 task 12.2: the warning job's own variables.
    PURGE_WARNING_DATABASE_URL: 'postgres://purge-warning@localhost:5432/purge-warning-db',
    IDENTITY_TOKEN_HMAC_SECRET: 'every-env-identity-hmac-secret-0123456789',
    EMAIL_PROVIDER: 'none',
    // 046 task 10.4: the rate-limit prune job's own variable.
    RATE_LIMIT_PRUNE_DATABASE_URL: 'postgres://rate-limit-prune@localhost:5432/prune-db',
    // 046 task 10a.4: the orphan-marker check's own variable.
    ORPHAN_CHECK_WORKSPACE_ID: SAMPLE_WORKSPACE_ID,
  } as const;

  const OTHER_SCRIPTS = (Object.keys(SCRIPT_VARIABLES) as (keyof typeof SCRIPT_VARIABLES)[]).filter(
    (script) => script !== 'bootstrap-admin',
  );

  function errorOf(run: () => unknown): unknown {
    try {
      run();
    } catch (error) {
      return error;
    }
    return undefined;
  }

  describe('bootstrap-admin declares and parses BETTER_AUTH_SECRETS', () => {
    it('declares BETTER_AUTH_SECRETS and not the retired name', () => {
      const declared = SCRIPT_VARIABLES['bootstrap-admin'] as readonly string[];
      expect(declared).toContain('BETTER_AUTH_SECRETS');
      expect(declared).not.toContain('BETTER_AUTH_SECRET');
    });

    it('loads a well-formed versioned list with several entries', () => {
      const list = `2:${SECRET}-two,1:${SECRET}`;
      const config = loadScriptConfig('bootstrap-admin', {
        ...FULL_ENV,
        BETTER_AUTH_SECRETS: list,
      });
      expect(config.BETTER_AUTH_SECRETS).toBe(list);
    });

    it.each([
      ['a duplicate version', `1:${SECRET},1:${SECRET}-other`],
      ['an entry with no version', SECRET],
      ['a signed version', `+1:${SECRET}`],
    ])('refuses %s without echoing a value', (_label, list) => {
      const error = errorOf(() =>
        loadScriptConfig('bootstrap-admin', { ...FULL_ENV, BETTER_AUTH_SECRETS: list }),
      );
      expect(error).toBeInstanceOf(FixedMessageError);
      const message = (error as Error).message;
      expect(message).toContain('BETTER_AUTH_SECRETS is malformed');
      expect(message).not.toContain(SECRET);
    });

    it('requires BETTER_AUTH_SECRETS even when the retired name is not set', () => {
      expect(() => loadScriptConfig('bootstrap-admin', without('BETTER_AUTH_SECRETS'))).toThrow(
        'BETTER_AUTH_SECRETS is required',
      );
    });
  });

  describe('every other script declares neither name', () => {
    it('enumerates at least the known non-bootstrap scripts', () => {
      expect(OTHER_SCRIPTS).toEqual(
        expect.arrayContaining([
          'backfill-user-blueprint',
          'reconcile-users',
          'recover-admin-mfa',
          'purge-job',
          'cancel-org-deletion',
          'purge-warning-job',
          'prune-rate-limit-job',
          'orphan-marker-check-job',
        ]),
      );
    });

    it.each(OTHER_SCRIPTS)('%s declares, reads and returns neither secret name', (script) => {
      const declared = SCRIPT_VARIABLES[script] as readonly string[];
      expect(declared).not.toContain('BETTER_AUTH_SECRETS');
      expect(declared).not.toContain('BETTER_AUTH_SECRET');
      const { env, reads } = recordingEnv({ ...EVERY_ENV });
      const config: Record<string, string | undefined> = loadScriptConfig(script, env);
      expect(reads.has('BETTER_AUTH_SECRETS')).toBe(false);
      expect(reads.has('BETTER_AUTH_SECRET')).toBe(false);
      expect(Object.keys(config)).not.toContain('BETTER_AUTH_SECRETS');
      expect(Object.keys(config)).not.toContain('BETTER_AUTH_SECRET');
      expect(Object.values(config)).not.toContain(FULL_ENV.BETTER_AUTH_SECRETS);
      expect(Object.values(config)).not.toContain(RETIRED_VALUE);
    });
  });

  describe('a script refuses a set BETTER_AUTH_SECRET', () => {
    it('bootstrap-admin fails with the fixed retirement message even beside a valid list', () => {
      const error = errorOf(() =>
        loadScriptConfig('bootstrap-admin', { ...FULL_ENV, BETTER_AUTH_SECRET: RETIRED_VALUE }),
      );
      expect(error).toBeInstanceOf(FixedMessageError);
      expect((error as Error).message).toBe(RETIREMENT_MESSAGE);
    });

    it('bootstrap-admin fails with the retirement message when only the retired name is set', () => {
      const error = errorOf(() =>
        loadScriptConfig('bootstrap-admin', {
          ...without('BETTER_AUTH_SECRETS'),
          BETTER_AUTH_SECRET: RETIRED_VALUE,
        }),
      );
      expect(error).toBeInstanceOf(FixedMessageError);
      expect((error as Error).message).toBe(RETIREMENT_MESSAGE);
    });

    it('the retirement message never contains either value', () => {
      const message = (
        errorOf(() =>
          loadScriptConfig('bootstrap-admin', { ...FULL_ENV, BETTER_AUTH_SECRET: RETIRED_VALUE }),
        ) as Error | undefined
      )?.message;
      expect(message).toBe(RETIREMENT_MESSAGE);
      expect(message).not.toContain(RETIRED_VALUE);
      expect(message).not.toContain(SECRET);
    });

    it('a blank BETTER_AUTH_SECRET counts as unset', () => {
      expect(() =>
        loadScriptConfig('bootstrap-admin', { ...FULL_ENV, BETTER_AUTH_SECRET: '   ' }),
      ).not.toThrow();
      expect(() =>
        loadScriptConfig('bootstrap-admin', { ...FULL_ENV, BETTER_AUTH_SECRET: '' }),
      ).not.toThrow();
    });
  });

  describe('The command holds no signing key', () => {
    it('recover-admin-mfa declares neither secret name and its config holds no signing key', () => {
      const declared = SCRIPT_VARIABLES['recover-admin-mfa'] as readonly string[];
      expect(declared).toContain('AUTH_DATABASE_URL');
      expect(declared).toContain('TAYZU_OPERATOR_ID');
      expect(declared).toContain('EMAIL_PROVIDER');
      expect(declared).not.toContain('BETTER_AUTH_SECRETS');
      expect(declared).not.toContain('BETTER_AUTH_SECRET');
      expect(declared).not.toContain('DATABASE_URL');
      expect(declared).not.toContain('CERBOS_ADDRESS');

      const { env, reads } = recordingEnv({ ...EVERY_ENV });
      const config: Record<string, string | undefined> = loadScriptConfig('recover-admin-mfa', env);
      expect(reads.has('BETTER_AUTH_SECRETS')).toBe(false);
      expect(reads.has('BETTER_AUTH_SECRET')).toBe(false);
      expect(config['BETTER_AUTH_SECRETS']).toBeUndefined();
      expect(config['BETTER_AUTH_SECRET']).toBeUndefined();
      for (const value of Object.values(config)) {
        expect(value).not.toContain(SECRET);
        expect(value).not.toContain(RETIRED_VALUE);
      }
    });
  });
});

/**
 * `050` task 3.4 (design D3, Resolved decision Q11): `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME` and
 * `SMTP_PASSWORD` replace `ACS_ENDPOINT` and `AZURE_CLIENT_ID` in the declarations of
 * `recover-admin-mfa` and `purge-warning-job`, optional unless `EMAIL_PROVIDER=smtp`; both
 * retired names, `ACS_CONNECTION_STRING` and `ACS_ENDPOINT`, are refused for every script. This
 * replaces the `048` task 11.4 suite, whose requirement `050` removes.
 *
 * Spec (identity-lifecycle-and-org-admin), scenario "The retired provider is refused": WHEN the
 * platform or a job starts with `EMAIL_PROVIDER=acs`, or with `ACS_CONNECTION_STRING` or
 * `ACS_ENDPOINT` set, whatever the provider and the environment, THEN startup fails, naming only
 * the variable.
 *
 * Production behaviour assumed: `loadScriptConfig(script, env)` throws a `FixedMessageError` for
 * any script whose env holds a non-blank retired variable, before reading any other variable; the
 * message is one text per variable for every script and every value, names only that variable,
 * and never holds the value. A blank value counts as unset. No script declares a retired name.
 */
describe('email scripts declare the SMTP variables, require them only for smtp and refuse both retired variables', () => {
  const ACCESS_KEY = 'scripts-acs-access-key-value-0123456789';
  const RETIRED_VALUES = {
    ACS_CONNECTION_STRING: `endpoint=https://scripts-retired.example.test/;accesskey=${ACCESS_KEY}`,
    ACS_ENDPOINT: 'https://scripts-retired-endpoint.example.test/',
  } as const;
  const OTHER_RETIRED_VALUES = {
    ACS_CONNECTION_STRING: 'endpoint=https://other.example.test/;accesskey=other-key-marker-marker',
    ACS_ENDPOINT: 'https://other-retired-endpoint.example.test/',
  } as const;
  const RETIRED = ['ACS_CONNECTION_STRING', 'ACS_ENDPOINT'] as const;
  const EMAIL_SCRIPTS = ['recover-admin-mfa', 'purge-warning-job'] as const;
  /** Every variable any script declares, valid, with the real email provider. */
  const EVERY_ENV = {
    ...FULL_ENV,
    PURGE_DATABASE_URL: 'postgres://purge@localhost:5432/purge-db',
    REVERSAL_DATABASE_URL: 'postgres://reversal@localhost:5432/reversal-db',
    // 048 task 12.2: the warning job's own variables.
    PURGE_WARNING_DATABASE_URL: 'postgres://purge-warning@localhost:5432/purge-warning-db',
    IDENTITY_TOKEN_HMAC_SECRET: 'scripts-identity-hmac-secret-0123456789',
    EMAIL_PROVIDER: 'smtp',
    EMAIL_SENDER_ADDRESS: 'sender-scripts@mail.example.test',
    EMAIL_RECIPIENT_DOMAIN_ALLOWLIST: 'allowed-scripts.example.test',
    SMTP_HOST: 'relay-scripts.mail.example.test',
    SMTP_PORT: '465',
    SMTP_USERNAME: 'relay-user-scripts',
    SMTP_PASSWORD: 'relay-password-scripts',
    // 046 task 10.4: the rate-limit prune job's own variable.
    RATE_LIMIT_PRUNE_DATABASE_URL: 'postgres://rate-limit-prune@localhost:5432/prune-db',
    // 046 task 10a.4: the orphan-marker check's own variable.
    ORPHAN_CHECK_WORKSPACE_ID: SAMPLE_WORKSPACE_ID,
  } as const;

  const SCRIPTS = Object.keys(SCRIPT_VARIABLES) as (keyof typeof SCRIPT_VARIABLES)[];

  function errorOf(run: () => unknown): unknown {
    try {
      run();
    } catch (error) {
      return error;
    }
    return undefined;
  }

  it('the email-sending scripts declare the SMTP variables and no script declares a retired name', () => {
    expect(SCRIPTS).toEqual(
      expect.arrayContaining([
        'backfill-user-blueprint',
        'reconcile-users',
        'bootstrap-admin',
        'recover-admin-mfa',
        'purge-job',
        'cancel-org-deletion',
        'purge-warning-job',
        'prune-rate-limit-job',
        'orphan-marker-check-job',
      ]),
    );
    for (const script of EMAIL_SCRIPTS) {
      const declared = SCRIPT_VARIABLES[script] as readonly string[];
      for (const name of SMTP_VARIABLES) expect(declared, `${script} ${name}`).toContain(name);
      expect(declared, script).not.toContain('AZURE_CLIENT_ID');
    }
    for (const script of SCRIPTS) {
      const declared = SCRIPT_VARIABLES[script] as readonly string[];
      for (const name of RETIRED) expect(declared, `${script} ${name}`).not.toContain(name);
      // A script sends email exactly when it declares the provider; then it declares the relay.
      for (const name of SMTP_VARIABLES) {
        expect(declared.includes(name), `${script} ${name}`).toBe(
          declared.includes('EMAIL_PROVIDER'),
        );
      }
    }
  });

  it('every script starts with the SMTP configuration and no retired variable', () => {
    for (const script of SCRIPTS) {
      expect(() => loadScriptConfig(script, { ...EVERY_ENV }), script).not.toThrow();
    }
  });

  it.each(EMAIL_SCRIPTS)('%s carries the SMTP variables for provider smtp', (script) => {
    const config: Record<string, string | undefined> = loadScriptConfig(script, { ...EVERY_ENV });
    for (const name of SMTP_VARIABLES) expect(config[name], name).toBe(EVERY_ENV[name]);
    for (const name of RETIRED) expect(config[name], name).toBeUndefined();
    expect(config['AZURE_CLIENT_ID']).toBeUndefined();
  });

  it.each(
    EMAIL_SCRIPTS.flatMap((script) =>
      SMTP_VARIABLES.flatMap((name) =>
        [undefined, '   '].map((value) => [script, name, value] as const),
      ),
    ),
  )('%s with provider smtp requires %s (%j)', (script, name, value) => {
    const error = errorOf(() => loadScriptConfig(script, { ...EVERY_ENV, [name]: value }));
    expect(error).toBeInstanceOf(FixedMessageError);
    const message = (error as Error).message;
    expect(message).toContain(`${name} is required`);
    for (const other of SMTP_VARIABLES.filter((candidate) => candidate !== name)) {
      expect(message).not.toContain(other);
    }
  });

  it.each(EMAIL_SCRIPTS)('%s with provider none needs no SMTP variable', (script) => {
    const env: Record<string, string> = Object.fromEntries(
      Object.entries(EVERY_ENV).filter(
        ([name]) => !(SMTP_VARIABLES as readonly string[]).includes(name),
      ),
    );
    expect(() => loadScriptConfig(script, { ...env, EMAIL_PROVIDER: 'none' })).not.toThrow();
  });

  it.each(EMAIL_SCRIPTS)('%s refuses EMAIL_PROVIDER=acs with a fixed message', (script) => {
    const error = errorOf(() => loadScriptConfig(script, { ...EVERY_ENV, EMAIL_PROVIDER: 'acs' }));
    expect(error).toBeInstanceOf(FixedMessageError);
    const message = (error as Error).message;
    expect(message).toContain('EMAIL_PROVIDER');
    for (const name of [...RETIRED, ...SMTP_VARIABLES]) expect(message).not.toContain(name);
  });

  const retiredCases = RETIRED.flatMap((name) => SCRIPTS.map((script) => [script, name] as const));

  it.each(retiredCases)(
    '%s refuses a set %s with a fixed message that names only it and never holds the value',
    (script, name) => {
      const error = errorOf(() =>
        loadScriptConfig(script, { ...EVERY_ENV, [name]: RETIRED_VALUES[name] }),
      );
      expect(error).toBeInstanceOf(FixedMessageError);
      const message = (error as Error).message;
      expect(message).toContain(name);
      for (const other of RETIRED.filter((candidate) => candidate !== name)) {
        expect(message).not.toContain(other);
      }
      expect(message).not.toContain('EMAIL_PROVIDER');
      expect(message).not.toContain('SMTP_');
      expect(message).not.toContain(RETIRED_VALUES[name]);
      expect(message).not.toContain(ACCESS_KEY);
      expect(message).not.toContain('accesskey');
      expect(message).not.toContain('example.test');
    },
  );

  it.each(retiredCases)(
    '%s refuses a set %s even when its other variables are missing',
    (script, name) => {
      const error = errorOf(() => loadScriptConfig(script, { [name]: RETIRED_VALUES[name] }));
      expect(error).toBeInstanceOf(FixedMessageError);
      const message = (error as Error).message;
      expect(message).toContain(name);
      expect(message).not.toContain(RETIRED_VALUES[name]);
    },
  );

  it.each(RETIRED)(
    'the refusal of %s is one fixed text for every script and every value',
    (name) => {
      const messages = new Set<string>();
      for (const script of SCRIPTS) {
        for (const provider of ['smtp', 'none']) {
          for (const value of [RETIRED_VALUES[name], OTHER_RETIRED_VALUES[name], 'x']) {
            const error = errorOf(() =>
              loadScriptConfig(script, { ...EVERY_ENV, EMAIL_PROVIDER: provider, [name]: value }),
            );
            expect(
              error,
              `${script} refuses ${value === 'x' ? 'a short value' : 'a value'}`,
            ).toBeInstanceOf(FixedMessageError);
            messages.add((error as Error).message);
          }
        }
      }
      expect(messages.size).toBe(1);
      const [message] = [...messages];
      expect(message).not.toContain(OTHER_RETIRED_VALUES[name]);
    },
  );

  it.each(RETIRED.flatMap((name) => ['', '   '].map((blank) => [name, blank] as const)))(
    'a blank %s (%j) is unset and accepted',
    (name, blank) => {
      for (const script of SCRIPTS) {
        expect(
          () => loadScriptConfig(script, { ...EVERY_ENV, [name]: blank }),
          script,
        ).not.toThrow();
      }
    },
  );

  it('a retired name is never returned in a configuration', () => {
    for (const script of SCRIPTS) {
      const config: Record<string, string | undefined> = loadScriptConfig(script, {
        ...EVERY_ENV,
        ACS_CONNECTION_STRING: '  ',
        ACS_ENDPOINT: '  ',
      });
      for (const name of RETIRED)
        expect(Object.keys(config), `${script} ${name}`).not.toContain(name);
    }
  });
});

/**
 * `048` task 12.2 (design D13 and D14, Resolved decisions Q13 and Q23): the pre-purge warning
 * job `purge-warning-job` holds `tayzu_purge_warning` (`PURGE_WARNING_DATABASE_URL`, read by no
 * other script) and `tayzu_auth` (`AUTH_DATABASE_URL`, the administrators' addresses and the
 * notice buckets), the per-recipient notice key `IDENTITY_TOKEN_HMAC_SECRET`, the email
 * variables (`050` D3: the four `SMTP_*` variables replace `ACS_ENDPOINT` and `AZURE_CLIENT_ID`),
 * `EMAIL_DISABLED_TENANT_IDS` and `INVITATION_EMAIL_KILL_SWITCH`. It reads only those variables.
 *
 * Production behaviour assumed: the two database URLs, the HMAC secret and `EMAIL_PROVIDER`
 * (`smtp` or `none`) are required; the `SMTP_*` variables and `EMAIL_SENDER_ADDRESS` are required
 * for `smtp` only; the allowlist, the disabled tenants and the kill switch may be unset (a blank
 * value counts as unset). Every refusal is a `FixedMessageError` that names the
 * variable and never a value.
 *
 * The telemetry refusal of D14 (`TAYZU_TELEMETRY_DISABLED=true` or no OTLP endpoint, under any
 * `NODE_ENV`) is not here: like `purge-job`, `cancel-org-deletion` and `recover-admin-mfa`, the
 * job's entry point checks it before `loadScriptConfig` (task 12.8, "The warning job needs
 * telemetry"), and no script declares the telemetry variables in `SCRIPT_VARIABLES`.
 */
describe('purge-warning-job script configuration (048 task 12.2, design D14)', () => {
  const WARNING_SCRIPT = 'purge-warning-job';
  const HMAC_SECRET = 'warning-job-identity-hmac-s3cr3t-0123456789';
  /** The job's required variables and the real provider's pair. */
  const WARNING_ENV = {
    PURGE_WARNING_DATABASE_URL: 'postgres://purge-warning@localhost:5432/warning-db',
    AUTH_DATABASE_URL: 'postgres://auth-warning@localhost:5432/warning-auth-db',
    IDENTITY_TOKEN_HMAC_SECRET: HMAC_SECRET,
    EMAIL_PROVIDER: 'smtp',
    EMAIL_SENDER_ADDRESS: 'sender-warning@mail.example.test',
    EMAIL_RECIPIENT_DOMAIN_ALLOWLIST: 'allowed-warning.example.test',
    SMTP_HOST: 'relay-warning.mail.example.test',
    SMTP_PORT: '587',
    SMTP_USERNAME: 'relay-user-warning',
    SMTP_PASSWORD: 'relay-password-warning',
  } as const;
  /** The optional controls, set. */
  const WARNING_OPTIONALS = {
    EMAIL_DISABLED_TENANT_IDS: 'warning-tenant-a,warning-tenant-b',
    INVITATION_EMAIL_KILL_SWITCH: 'true',
  } as const;
  /** Every other script's variables, valid, and the telemetry variables. */
  const OTHER_ENV = {
    ...FULL_ENV,
    PURGE_DATABASE_URL: 'postgres://purge@localhost:5432/purge-db',
    REVERSAL_DATABASE_URL: 'postgres://reversal@localhost:5432/reversal-db',
    // 046 task 10.4: the rate-limit prune job's own variable.
    RATE_LIMIT_PRUNE_DATABASE_URL: 'postgres://rate-limit-prune@localhost:5432/prune-db',
    // 046 task 10a.4: the orphan-marker check's own variable.
    ORPHAN_CHECK_WORKSPACE_ID: SAMPLE_WORKSPACE_ID,
    TAYZU_TELEMETRY_DISABLED: 'false',
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector.example.test:4318',
    NODE_ENV: 'production',
  } as const;

  /**
   * In the order the job's needs read: the database URLs, the secret, the email variables of
   * `050` D3, then the two controls.
   */
  const EXPECTED_VARIABLES = [
    'PURGE_WARNING_DATABASE_URL',
    'AUTH_DATABASE_URL',
    'IDENTITY_TOKEN_HMAC_SECRET',
    'EMAIL_PROVIDER',
    'EMAIL_SENDER_ADDRESS',
    'EMAIL_RECIPIENT_DOMAIN_ALLOWLIST',
    ...SMTP_VARIABLES,
    'EMAIL_DISABLED_TENANT_IDS',
    'INVITATION_EMAIL_KILL_SWITCH',
  ] as const;

  const SCRIPTS = Object.keys(SCRIPT_VARIABLES) as (keyof typeof SCRIPT_VARIABLES)[];

  function warningWithout(name: keyof typeof WARNING_ENV): Record<string, string> {
    return Object.fromEntries(Object.entries(WARNING_ENV).filter(([key]) => key !== name));
  }

  function errorOf(run: () => unknown): unknown {
    try {
      run();
    } catch (error) {
      return error;
    }
    return undefined;
  }

  /**
   * The enumerated words (`smtp`, `true`, `false`, `production`, the ports `587` and `465`) may
   * name an allowed value.
   */
  const ENUMERATED = new Set([
    'EMAIL_PROVIDER',
    'SMTP_PORT',
    'INVITATION_EMAIL_KILL_SWITCH',
    'TAYZU_TELEMETRY_DISABLED',
    'NODE_ENV',
  ]);

  function expectNoValue(message: string): void {
    const values = Object.entries({ ...OTHER_ENV, ...WARNING_ENV, ...WARNING_OPTIONALS })
      .filter(([name]) => !ENUMERATED.has(name))
      .map(([, value]) => value);
    for (const [index, value] of values.entries()) {
      expect(message.includes(value), `the message must not hold value #${String(index)}`).toBe(
        false,
      );
    }
  }

  describe('the job declares its own variables', () => {
    it('declares exactly the database URLs, the HMAC secret, the email variables and the controls', () => {
      const declared = SCRIPT_VARIABLES[WARNING_SCRIPT] as readonly string[];
      expect([...declared].sort()).toEqual([...EXPECTED_VARIABLES].sort());
      expect(new Set(declared).size).toBe(declared.length);
    });

    it('declares none of the other roles, the signing keys, the operator id or the retired names', () => {
      const declared = SCRIPT_VARIABLES[WARNING_SCRIPT] as readonly string[];
      for (const name of [
        'DATABASE_URL',
        'PURGE_DATABASE_URL',
        'REVERSAL_DATABASE_URL',
        'BETTER_AUTH_SECRETS',
        'BETTER_AUTH_SECRET',
        'CERBOS_ADDRESS',
        'TAYZU_OPERATOR_ID',
        'ACS_CONNECTION_STRING',
        'ACS_ENDPOINT',
        'AZURE_CLIENT_ID',
      ]) {
        expect(declared, name).not.toContain(name);
      }
    });

    it('PURGE_WARNING_DATABASE_URL is declared by the warning job alone', () => {
      for (const script of SCRIPTS) {
        const declared = SCRIPT_VARIABLES[script] as readonly string[];
        expect(declared.includes('PURGE_WARNING_DATABASE_URL'), script).toBe(
          script === WARNING_SCRIPT,
        );
      }
    });
  });

  describe('the job reads only its own variables', () => {
    it('reads no variable it does not declare, beside every other script variable and telemetry', () => {
      const { env, reads } = recordingEnv({ ...OTHER_ENV, ...WARNING_ENV, ...WARNING_OPTIONALS });
      loadScriptConfig(WARNING_SCRIPT, env);
      const declared = SCRIPT_VARIABLES[WARNING_SCRIPT] as readonly string[];
      for (const name of declaredReads(reads)) expect(declared, name).toContain(name);
      for (const name of [
        'DATABASE_URL',
        'PURGE_DATABASE_URL',
        'REVERSAL_DATABASE_URL',
        'BETTER_AUTH_SECRETS',
        'BETTER_AUTH_SECRET',
        'CERBOS_ADDRESS',
        'TAYZU_OPERATOR_ID',
        'TAYZU_TELEMETRY_DISABLED',
        'OTEL_EXPORTER_OTLP_ENDPOINT',
        'NODE_ENV',
      ]) {
        expect(reads.has(name), name).toBe(false);
      }
    });

    it('returns exactly its own variables when all are set', () => {
      const config: Record<string, string | undefined> = loadScriptConfig(WARNING_SCRIPT, {
        ...OTHER_ENV,
        ...WARNING_ENV,
        ...WARNING_OPTIONALS,
      });
      expect(config).toEqual({ ...WARNING_ENV, ...WARNING_OPTIONALS });
    });

    it('succeeds with only its own variables set', () => {
      expect(() => loadScriptConfig(WARNING_SCRIPT, { ...WARNING_ENV })).not.toThrow();
    });

    it('no other script reads PURGE_WARNING_DATABASE_URL or IDENTITY_TOKEN_HMAC_SECRET', () => {
      for (const script of SCRIPTS.filter((name) => name !== WARNING_SCRIPT)) {
        const { env, reads } = recordingEnv({
          ...OTHER_ENV,
          ...WARNING_ENV,
          EMAIL_PROVIDER: 'none',
        });
        loadScriptConfig(script, env);
        expect(reads.has('PURGE_WARNING_DATABASE_URL'), script).toBe(false);
        expect(reads.has('IDENTITY_TOKEN_HMAC_SECRET'), script).toBe(false);
      }
    });

    it('a missing PURGE_WARNING_DATABASE_URL fails only the warning job', () => {
      const env = { ...OTHER_ENV, ...warningWithout('PURGE_WARNING_DATABASE_URL') };
      expect(() => loadScriptConfig(WARNING_SCRIPT, env)).toThrow(
        'PURGE_WARNING_DATABASE_URL is required',
      );
      for (const script of SCRIPTS.filter((name) => name !== WARNING_SCRIPT)) {
        expect(() => loadScriptConfig(script, env), script).not.toThrow();
      }
    });
  });

  describe('a missing required variable throws naming the variable and never a value', () => {
    it.each([
      'PURGE_WARNING_DATABASE_URL',
      'AUTH_DATABASE_URL',
      'IDENTITY_TOKEN_HMAC_SECRET',
      'EMAIL_PROVIDER',
    ] as const)('names %s only', (name) => {
      const error = errorOf(() =>
        loadScriptConfig(WARNING_SCRIPT, { ...warningWithout(name), ...WARNING_OPTIONALS }),
      );
      expect(error).toBeInstanceOf(FixedMessageError);
      const message = (error as Error).message;
      expect(message).toContain(`${name} is required`);
      expectNoValue(message);
    });

    it.each([
      'PURGE_WARNING_DATABASE_URL',
      'AUTH_DATABASE_URL',
      'IDENTITY_TOKEN_HMAC_SECRET',
    ] as const)('a blank %s counts as missing', (name) => {
      expect(() => loadScriptConfig(WARNING_SCRIPT, { ...WARNING_ENV, [name]: '   ' })).toThrow(
        `${name} is required`,
      );
    });
  });

  describe('the SMTP variables are required only for `smtp`', () => {
    it('provider none needs no relay variable, sender address or allowlist', () => {
      const config: Record<string, string | undefined> = loadScriptConfig(WARNING_SCRIPT, {
        PURGE_WARNING_DATABASE_URL: WARNING_ENV.PURGE_WARNING_DATABASE_URL,
        AUTH_DATABASE_URL: WARNING_ENV.AUTH_DATABASE_URL,
        IDENTITY_TOKEN_HMAC_SECRET: WARNING_ENV.IDENTITY_TOKEN_HMAC_SECRET,
        EMAIL_PROVIDER: 'none',
      });
      expect(config).toEqual({
        PURGE_WARNING_DATABASE_URL: WARNING_ENV.PURGE_WARNING_DATABASE_URL,
        AUTH_DATABASE_URL: WARNING_ENV.AUTH_DATABASE_URL,
        IDENTITY_TOKEN_HMAC_SECRET: WARNING_ENV.IDENTITY_TOKEN_HMAC_SECRET,
        EMAIL_PROVIDER: 'none',
      });
    });

    it.each([...SMTP_VARIABLES, 'EMAIL_SENDER_ADDRESS'] as const)(
      'provider smtp requires %s and never echoes a value',
      (name) => {
        const error = errorOf(() => loadScriptConfig(WARNING_SCRIPT, warningWithout(name)));
        expect(error).toBeInstanceOf(FixedMessageError);
        const message = (error as Error).message;
        expect(message).toContain(`${name} is required`);
        expectNoValue(message);
      },
    );

    it('provider smtp succeeds with the relay variables and the sender address', () => {
      const config: Record<string, string | undefined> = loadScriptConfig(WARNING_SCRIPT, {
        ...WARNING_ENV,
      });
      for (const name of SMTP_VARIABLES) expect(config[name], name).toBe(WARNING_ENV[name]);
      expect(config['EMAIL_SENDER_ADDRESS']).toBe(WARNING_ENV.EMAIL_SENDER_ADDRESS);
    });

    it.each(['resend', 'ACS', 'SMTP', ''])(
      'refuses the provider %j with a fixed message that never echoes it',
      (provider) => {
        const error = errorOf(() =>
          loadScriptConfig(WARNING_SCRIPT, { ...WARNING_ENV, EMAIL_PROVIDER: provider }),
        );
        expect(error).toBeInstanceOf(FixedMessageError);
        const message = (error as Error).message;
        expect(message).toContain('EMAIL_PROVIDER');
        if (provider !== '') expect(message).not.toContain(provider);
        expectNoValue(message);
      },
    );
  });

  describe('the two controls are optional', () => {
    it('unset, they do not fail and are not returned', () => {
      const config: Record<string, string | undefined> = loadScriptConfig(WARNING_SCRIPT, {
        ...WARNING_ENV,
      });
      expect(config['EMAIL_DISABLED_TENANT_IDS']).toBeUndefined();
      expect(config['INVITATION_EMAIL_KILL_SWITCH']).toBeUndefined();
    });

    it('set, they are returned as they are', () => {
      const config: Record<string, string | undefined> = loadScriptConfig(WARNING_SCRIPT, {
        ...WARNING_ENV,
        ...WARNING_OPTIONALS,
      });
      expect(config['EMAIL_DISABLED_TENANT_IDS']).toBe(WARNING_OPTIONALS.EMAIL_DISABLED_TENANT_IDS);
      expect(config['INVITATION_EMAIL_KILL_SWITCH']).toBe(
        WARNING_OPTIONALS.INVITATION_EMAIL_KILL_SWITCH,
      );
    });

    it.each(['', '   '])('a blank value (%j) counts as unset', (blank) => {
      const config: Record<string, string | undefined> = loadScriptConfig(WARNING_SCRIPT, {
        ...WARNING_ENV,
        EMAIL_DISABLED_TENANT_IDS: blank,
        INVITATION_EMAIL_KILL_SWITCH: blank,
      });
      expect(config['EMAIL_DISABLED_TENANT_IDS']).toBeUndefined();
      expect(config['INVITATION_EMAIL_KILL_SWITCH']).toBeUndefined();
    });
  });

  it('refuses a set ACS_CONNECTION_STRING with the fixed message (048 D13)', () => {
    const accessKey = 'warning-acs-access-key-value-0123456789';
    const error = errorOf(() =>
      loadScriptConfig(WARNING_SCRIPT, {
        ...WARNING_ENV,
        ACS_CONNECTION_STRING: `endpoint=https://warning.example.test/;accesskey=${accessKey}`,
      }),
    );
    expect(error).toBeInstanceOf(FixedMessageError);
    const message = (error as Error).message;
    expect(message).toBe('ACS_CONNECTION_STRING is retired and must not be set.');
    expect(message).not.toContain(accessKey);
  });
});

/**
 * `046` task 10.4 (design D12 "Prune of `auth.rate_limit`", the Job bullet; Resolved decision
 * Q31, b5): "**Job**: `apps/api/scripts/prune-rate-limit-job.ts`, package script
 * `auth:prune-rate-limit`, daily ACA job. In `script-config.ts` it declares only
 * `RATE_LIMIT_PRUNE_DATABASE_URL`; its entry point refuses to start without telemetry (`045`
 * Q178), as the warning job's does (b5)". The job holds `tayzu_rate_limit_prune` and nothing
 * else: D12 rejects running it as `tayzu_auth` (`AUTH_DATABASE_URL`), and no script declares a
 * rate-limit window variable (b4: the window bound lives in `config.ts` only).
 *
 * Production behaviour assumed: `SCRIPT_VARIABLES['prune-rate-limit-job']` is exactly
 * `['RATE_LIMIT_PRUNE_DATABASE_URL']`, read by no other script; the variable is required (a
 * blank value counts as missing), and the refusal is a `FixedMessageError` that names the
 * variable and never a value. Like the warning job, the telemetry refusal lives in the entry
 * point (task 10.7, "The prune job needs telemetry"), not in `SCRIPT_VARIABLES`.
 */
describe('prune-rate-limit-job script configuration (046 task 10.4, design D12, Q31)', () => {
  const PRUNE_SCRIPT = 'prune-rate-limit-job';
  const PRUNE_VARIABLE = 'RATE_LIMIT_PRUNE_DATABASE_URL';
  const PRUNE_URL =
    'postgres://tayzu_rate_limit_prune:prune-p4ssw0rd-0123456789@prune-host.example.test:5432/prune-db?sslmode=verify-full';
  /** Every other script's variables, valid, the telemetry variables and the window variables. */
  const OTHER_ENV = {
    ...FULL_ENV,
    PURGE_DATABASE_URL: 'postgres://purge@localhost:5432/purge-db',
    REVERSAL_DATABASE_URL: 'postgres://reversal@localhost:5432/reversal-db',
    PURGE_WARNING_DATABASE_URL: 'postgres://purge-warning@localhost:5432/purge-warning-db',
    IDENTITY_TOKEN_HMAC_SECRET: 'prune-block-identity-hmac-secret-0123456789',
    EMAIL_PROVIDER: 'none',
    // 046 task 10a.4: the orphan-marker check's own variable.
    ORPHAN_CHECK_WORKSPACE_ID: SAMPLE_WORKSPACE_ID,
    TAYZU_TELEMETRY_DISABLED: 'false',
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector.example.test:4318',
    NODE_ENV: 'production',
    RATE_LIMIT_MAX: '100',
    RATE_LIMIT_WINDOW_SECONDS: '60',
  } as const;

  const SCRIPTS = Object.keys(SCRIPT_VARIABLES) as (keyof typeof SCRIPT_VARIABLES)[];

  function errorOf(run: () => unknown): unknown {
    try {
      run();
    } catch (error) {
      return error;
    }
    return undefined;
  }

  /** The enumerated words (`none`, `false`, `production`) and the small numbers may be named. */
  const ENUMERATED = new Set([
    'EMAIL_PROVIDER',
    'TAYZU_TELEMETRY_DISABLED',
    'NODE_ENV',
    'RATE_LIMIT_MAX',
    'RATE_LIMIT_WINDOW_SECONDS',
  ]);

  function expectNoValue(message: string): void {
    const values = Object.entries({ ...OTHER_ENV, [PRUNE_VARIABLE]: PRUNE_URL })
      .filter(([name]) => !ENUMERATED.has(name))
      .map(([, value]) => value);
    for (const [index, value] of values.entries()) {
      expect(message.includes(value), `the message must not hold value #${String(index)}`).toBe(
        false,
      );
    }
    for (const fragment of ['prune-p4ssw0rd', 'prune-host.example.test', 'postgres://']) {
      expect(message, 'the message must not hold a part of the URL').not.toContain(fragment);
    }
  }

  describe('the job declares only its own variable', () => {
    it('declares exactly RATE_LIMIT_PRUNE_DATABASE_URL', () => {
      expect(SCRIPTS).toContain(PRUNE_SCRIPT);
      expect([...(SCRIPT_VARIABLES[PRUNE_SCRIPT] as readonly string[])]).toEqual([PRUNE_VARIABLE]);
    });

    it('declares none of the other roles, the signing keys, the email variables, the telemetry or the window variables', () => {
      const declared = SCRIPT_VARIABLES[PRUNE_SCRIPT] as readonly string[];
      for (const name of [
        'DATABASE_URL',
        'AUTH_DATABASE_URL',
        'PURGE_DATABASE_URL',
        'REVERSAL_DATABASE_URL',
        'PURGE_WARNING_DATABASE_URL',
        'MIGRATION_DATABASE_URL',
        'BETTER_AUTH_SECRETS',
        'BETTER_AUTH_SECRET',
        'IDENTITY_TOKEN_HMAC_SECRET',
        'CERBOS_ADDRESS',
        'TAYZU_OPERATOR_ID',
        'EMAIL_PROVIDER',
        'ACS_ENDPOINT',
        'ACS_CONNECTION_STRING',
        'AZURE_CLIENT_ID',
        'TAYZU_TELEMETRY_DISABLED',
        'OTEL_EXPORTER_OTLP_ENDPOINT',
        'RATE_LIMIT_WINDOW_SECONDS',
      ]) {
        expect(declared, name).not.toContain(name);
      }
    });

    it('RATE_LIMIT_PRUNE_DATABASE_URL is declared by the prune job alone', () => {
      for (const script of SCRIPTS) {
        const declared = SCRIPT_VARIABLES[script] as readonly string[];
        expect(declared.includes(PRUNE_VARIABLE), script).toBe(script === PRUNE_SCRIPT);
      }
    });
  });

  describe('the job reads only its own variable', () => {
    it('reads RATE_LIMIT_PRUNE_DATABASE_URL and nothing else, beside every other script variable, telemetry and the windows', () => {
      const { env, reads } = recordingEnv({ ...OTHER_ENV, [PRUNE_VARIABLE]: PRUNE_URL });
      loadScriptConfig(PRUNE_SCRIPT, env);
      expect(declaredReads(reads)).toEqual([PRUNE_VARIABLE]);
    });

    it('returns exactly its own variable when every variable is set', () => {
      const config: Record<string, string | undefined> = loadScriptConfig(PRUNE_SCRIPT, {
        ...OTHER_ENV,
        [PRUNE_VARIABLE]: PRUNE_URL,
      });
      expect(config).toEqual({ [PRUNE_VARIABLE]: PRUNE_URL });
    });

    it('succeeds with only its own variable set', () => {
      expect(loadScriptConfig(PRUNE_SCRIPT, { [PRUNE_VARIABLE]: PRUNE_URL })).toEqual({
        [PRUNE_VARIABLE]: PRUNE_URL,
      });
    });

    it('no other script reads RATE_LIMIT_PRUNE_DATABASE_URL', () => {
      for (const script of SCRIPTS.filter((name) => name !== PRUNE_SCRIPT)) {
        const { env, reads } = recordingEnv({ ...OTHER_ENV, [PRUNE_VARIABLE]: PRUNE_URL });
        const config: Record<string, string | undefined> = loadScriptConfig(script, env);
        expect(reads.has(PRUNE_VARIABLE), script).toBe(false);
        expect(Object.values(config), script).not.toContain(PRUNE_URL);
      }
    });

    it('a missing RATE_LIMIT_PRUNE_DATABASE_URL fails only the prune job', () => {
      expect(() => loadScriptConfig(PRUNE_SCRIPT, { ...OTHER_ENV })).toThrow(
        'RATE_LIMIT_PRUNE_DATABASE_URL is required',
      );
      for (const script of SCRIPTS.filter((name) => name !== PRUNE_SCRIPT)) {
        expect(() => loadScriptConfig(script, { ...OTHER_ENV }), script).not.toThrow();
      }
    });
  });

  describe('a missing or blank RATE_LIMIT_PRUNE_DATABASE_URL is refused, naming the variable and never a value', () => {
    it('refuses a missing value with the fixed message, beside every other variable', () => {
      const error = errorOf(() => loadScriptConfig(PRUNE_SCRIPT, { ...OTHER_ENV }));
      expect(error).toBeInstanceOf(FixedMessageError);
      const message = (error as Error).message;
      expect(message).toBe('RATE_LIMIT_PRUNE_DATABASE_URL is required.');
      expectNoValue(message);
    });

    it('refuses an empty environment with the same fixed message', () => {
      const error = errorOf(() => loadScriptConfig(PRUNE_SCRIPT, {}));
      expect(error).toBeInstanceOf(FixedMessageError);
      expect((error as Error).message).toBe('RATE_LIMIT_PRUNE_DATABASE_URL is required.');
    });

    it.each(['', '   ', '\t\n'])('a blank value (%j) counts as missing', (blank) => {
      const error = errorOf(() =>
        loadScriptConfig(PRUNE_SCRIPT, { ...OTHER_ENV, [PRUNE_VARIABLE]: blank }),
      );
      expect(error).toBeInstanceOf(FixedMessageError);
      const message = (error as Error).message;
      expect(message).toBe('RATE_LIMIT_PRUNE_DATABASE_URL is required.');
      expectNoValue(message);
    });

    it('refuses a set ACS_CONNECTION_STRING with the fixed message that never holds the value (048 D13)', () => {
      const accessKey = 'prune-acs-access-key-value-0123456789';
      const error = errorOf(() =>
        loadScriptConfig(PRUNE_SCRIPT, {
          [PRUNE_VARIABLE]: PRUNE_URL,
          ACS_CONNECTION_STRING: `endpoint=https://prune.example.test/;accesskey=${accessKey}`,
        }),
      );
      expect(error).toBeInstanceOf(FixedMessageError);
      const message = (error as Error).message;
      expect(message).toBe('ACS_CONNECTION_STRING is retired and must not be set.');
      expect(message).not.toContain(accessKey);
      expectNoValue(message);
    });
  });
});

/**
 * `046` task 10a.4 (design D19 "The orphan-marker check", the Job bullet; Resolved decision Q96):
 * "**Job**: `apps/api/scripts/orphan-marker-check-job.ts`, package script
 * `identity:orphan-marker-check`, daily ACA job `tayzu-orphan-marker-check` in
 * `infra/workloads.json`. It has no database access. Its entry point refuses to start without
 * telemetry, as the warning job's does. In `script-config.ts` it declares only
 * `ORPHAN_CHECK_WORKSPACE_ID`, the workspace's customer id, which is configuration, not a
 * secret."
 *
 * Choice this block makes, where the design leaves the form open: the workspace's customer id is
 * a GUID (Azure's `customerId` of a Log Analytics workspace), so, like `TAYZU_OPERATOR_ID`, the
 * loader checks its format and refuses anything else with a fixed message that names the
 * variable and never the value (it is placed in the query URL's path, D19). Upper-case hex is
 * left open.
 *
 * Production behaviour assumed: `SCRIPT_VARIABLES['orphan-marker-check-job']` is exactly
 * `['ORPHAN_CHECK_WORKSPACE_ID']`, read by no other script; the variable is required (a blank
 * value counts as missing) and must be a dashed lower-case GUID. Every refusal is a
 * `FixedMessageError`: `ORPHAN_CHECK_WORKSPACE_ID is required.` or a message starting with
 * `ORPHAN_CHECK_WORKSPACE_ID is malformed`. The managed identity's `AZURE_CLIENT_ID` is a platform
 * identity variable every job receives (task 6.1), read by the entry point, not declared here;
 * the telemetry refusal lives in the entry point too (`scripts-smoke.test.ts`).
 */
describe('orphan-marker-check-job script configuration (046 task 10a.4, design D19, Q96)', () => {
  const ORPHAN_SCRIPT = 'orphan-marker-check-job';
  /** The script as the loader names it; widened so that this block compiles before it is declared. */
  const ORPHAN_SCRIPT_NAME = ORPHAN_SCRIPT as string as keyof typeof SCRIPT_VARIABLES;
  const ORPHAN_VARIABLE = 'ORPHAN_CHECK_WORKSPACE_ID';
  const WORKSPACE_ID = 'c0ffee00-1234-4abc-8def-0123456789ab';
  /** Every other script's variables, valid, the identity and telemetry variables and a window. */
  const OTHER_ENV = {
    ...FULL_ENV,
    PURGE_DATABASE_URL: 'postgres://purge@localhost:5432/purge-db',
    REVERSAL_DATABASE_URL: 'postgres://reversal@localhost:5432/reversal-db',
    PURGE_WARNING_DATABASE_URL: 'postgres://purge-warning@localhost:5432/purge-warning-db',
    IDENTITY_TOKEN_HMAC_SECRET: 'orphan-block-identity-hmac-secret-0123456789',
    EMAIL_PROVIDER: 'none',
    RATE_LIMIT_PRUNE_DATABASE_URL: 'postgres://rate-limit-prune@localhost:5432/prune-db',
    AZURE_CLIENT_ID: '00000000-0000-4000-8000-0000000c11d0',
    TAYZU_TELEMETRY_DISABLED: 'false',
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector.example.test:4318',
    NODE_ENV: 'production',
    RATE_LIMIT_WINDOW_SECONDS: '60',
  } as const;

  const SCRIPTS = Object.keys(SCRIPT_VARIABLES) as (keyof typeof SCRIPT_VARIABLES)[];

  /** The orphan-marker check's declaration; empty while it has none. */
  function declaredByOrphan(): readonly string[] {
    return (
      (SCRIPT_VARIABLES as Readonly<Record<string, readonly string[] | undefined>>)[
        ORPHAN_SCRIPT
      ] ?? []
    );
  }

  /** `loadScriptConfig` for the orphan-marker check, once the script is declared. */
  function loadOrphan(env: Readonly<Record<string, string | undefined>>) {
    expect(SCRIPTS, 'SCRIPT_VARIABLES declares orphan-marker-check-job').toContain(ORPHAN_SCRIPT);
    return loadScriptConfig(ORPHAN_SCRIPT_NAME, env);
  }

  function errorOf(run: () => unknown): unknown {
    try {
      run();
    } catch (error) {
      return error;
    }
    return undefined;
  }

  /** The enumerated words (`none`, `false`, `production`) and the small number may be named. */
  const ENUMERATED = new Set([
    'EMAIL_PROVIDER',
    'TAYZU_TELEMETRY_DISABLED',
    'NODE_ENV',
    'RATE_LIMIT_WINDOW_SECONDS',
  ]);

  function expectNoValue(message: string, extra: readonly string[] = []): void {
    const values = [
      ...Object.entries({ ...OTHER_ENV, [ORPHAN_VARIABLE]: WORKSPACE_ID })
        .filter(([name]) => !ENUMERATED.has(name))
        .map(([, value]) => value),
      ...extra,
    ].filter((value) => value.trim() !== '');
    for (const [index, value] of values.entries()) {
      expect(message.includes(value), `the message must not hold value #${String(index)}`).toBe(
        false,
      );
    }
  }

  describe('the job declares only its own variable', () => {
    it('declares exactly ORPHAN_CHECK_WORKSPACE_ID', () => {
      expect(SCRIPTS).toContain(ORPHAN_SCRIPT);
      expect([...declaredByOrphan()]).toEqual([ORPHAN_VARIABLE]);
    });

    it('declares no database URL, signing key, email variable, operator id, identity or telemetry variable: it has no database access', () => {
      const declared = declaredByOrphan();
      expect(declared.length, 'the script is declared').toBeGreaterThan(0);
      for (const name of [
        'DATABASE_URL',
        'AUTH_DATABASE_URL',
        'PURGE_DATABASE_URL',
        'REVERSAL_DATABASE_URL',
        'PURGE_WARNING_DATABASE_URL',
        'RATE_LIMIT_PRUNE_DATABASE_URL',
        'MIGRATION_DATABASE_URL',
        'BETTER_AUTH_SECRETS',
        'BETTER_AUTH_SECRET',
        'IDENTITY_TOKEN_HMAC_SECRET',
        'CERBOS_ADDRESS',
        'TAYZU_OPERATOR_ID',
        'EMAIL_PROVIDER',
        'ACS_ENDPOINT',
        'ACS_CONNECTION_STRING',
        'AZURE_CLIENT_ID',
        'TAYZU_TELEMETRY_DISABLED',
        'OTEL_EXPORTER_OTLP_ENDPOINT',
      ]) {
        expect(declared, name).not.toContain(name);
      }
      expect(
        declared.filter((name) => name.endsWith('_DATABASE_URL') || name === 'DATABASE_URL'),
        'no database URL of any role',
      ).toEqual([]);
    });

    it('ORPHAN_CHECK_WORKSPACE_ID is declared by the orphan-marker check alone', () => {
      expect(SCRIPTS).toContain(ORPHAN_SCRIPT);
      for (const script of SCRIPTS) {
        const declared = SCRIPT_VARIABLES[script] as readonly string[];
        expect(declared.includes(ORPHAN_VARIABLE), script).toBe(script === ORPHAN_SCRIPT_NAME);
      }
    });
  });

  describe('the job reads only its own variable', () => {
    it('reads ORPHAN_CHECK_WORKSPACE_ID and nothing else, beside every other script variable, the identity and telemetry variables and a window', () => {
      const { env, reads } = recordingEnv({ ...OTHER_ENV, [ORPHAN_VARIABLE]: WORKSPACE_ID });
      loadOrphan(env);
      expect(declaredReads(reads)).toEqual([ORPHAN_VARIABLE]);
    });

    it('returns exactly its own variable, unchanged, when every variable is set', () => {
      const config: Record<string, string | undefined> = loadOrphan({
        ...OTHER_ENV,
        [ORPHAN_VARIABLE]: WORKSPACE_ID,
      });
      expect(config).toEqual({ [ORPHAN_VARIABLE]: WORKSPACE_ID });
    });

    it('succeeds with only its own variable set', () => {
      expect(
        loadOrphan({
          [ORPHAN_VARIABLE]: WORKSPACE_ID,
        }),
      ).toEqual({ [ORPHAN_VARIABLE]: WORKSPACE_ID });
    });

    it('no other script reads ORPHAN_CHECK_WORKSPACE_ID', () => {
      expect(SCRIPTS).toContain(ORPHAN_SCRIPT);
      for (const script of SCRIPTS.filter((name) => name !== ORPHAN_SCRIPT_NAME)) {
        const { env, reads } = recordingEnv({ ...OTHER_ENV, [ORPHAN_VARIABLE]: WORKSPACE_ID });
        const config: Record<string, string | undefined> = loadScriptConfig(script, env);
        expect(reads.has(ORPHAN_VARIABLE), script).toBe(false);
        expect(Object.values(config), script).not.toContain(WORKSPACE_ID);
      }
    });

    it('a missing ORPHAN_CHECK_WORKSPACE_ID fails only the orphan-marker check', () => {
      expect(() => loadOrphan({ ...OTHER_ENV })).toThrow('ORPHAN_CHECK_WORKSPACE_ID is required');
      for (const script of SCRIPTS.filter((name) => name !== ORPHAN_SCRIPT_NAME)) {
        expect(() => loadScriptConfig(script, { ...OTHER_ENV }), script).not.toThrow();
      }
    });
  });

  describe('a missing, blank or malformed ORPHAN_CHECK_WORKSPACE_ID is refused, naming the variable and never a value', () => {
    it('refuses a missing value with the fixed message, beside every other variable', () => {
      const error = errorOf(() => loadOrphan({ ...OTHER_ENV }));
      expect(error).toBeInstanceOf(FixedMessageError);
      const message = (error as Error).message;
      expect(message).toBe('ORPHAN_CHECK_WORKSPACE_ID is required.');
      expectNoValue(message);
    });

    it('refuses an empty environment with the same fixed message', () => {
      const error = errorOf(() => loadOrphan({}));
      expect(error).toBeInstanceOf(FixedMessageError);
      expect((error as Error).message).toBe('ORPHAN_CHECK_WORKSPACE_ID is required.');
    });

    it.each(['', '   ', '\t\n'])('a blank value (%j) counts as missing', (blank) => {
      const error = errorOf(() =>
        loadOrphan({
          ...OTHER_ENV,
          [ORPHAN_VARIABLE]: blank,
        }),
      );
      expect(error).toBeInstanceOf(FixedMessageError);
      const message = (error as Error).message;
      expect(message).toBe('ORPHAN_CHECK_WORKSPACE_ID is required.');
      expectNoValue(message);
    });

    it.each([
      { label: 'a word', value: 'tayzu-production-log' },
      { label: 'a GUID without dashes', value: 'c0ffee0012344abc8def0123456789ab' },
      { label: 'a braced GUID', value: `{${WORKSPACE_ID}}` },
      { label: 'a GUID one digit short', value: WORKSPACE_ID.slice(0, -1) },
      { label: 'a GUID one digit long', value: `${WORKSPACE_ID}0` },
      { label: 'a non-hex digit', value: `${WORKSPACE_ID.slice(0, -1)}g` },
      { label: 'a GUID with a path after it', value: `${WORKSPACE_ID}/query?timespan=P1D` },
      { label: 'a path before a GUID', value: `../${WORKSPACE_ID}` },
      { label: 'a GUID with surrounding space', value: ` ${WORKSPACE_ID} ` },
      { label: 'a GUID with a line break', value: `${WORKSPACE_ID}\nX-Injected: 1` },
      {
        label: 'a resource id',
        value:
          '/subscriptions/0000/resourceGroups/tayzu-sandbox/providers/Microsoft.OperationalInsights/workspaces/tayzu-sandbox-log',
      },
    ])('refuses $label: not a GUID, with a fixed message that holds no value', ({ value }) => {
      const error = errorOf(() =>
        loadOrphan({
          ...OTHER_ENV,
          [ORPHAN_VARIABLE]: value,
        }),
      );
      expect(error, 'a malformed workspace id is refused').toBeInstanceOf(FixedMessageError);
      const message = (error as Error).message;
      expect(message.startsWith('ORPHAN_CHECK_WORKSPACE_ID is malformed'), message).toBe(true);
      expectNoValue(message, [value, value.trim()]);
      expect(message, 'not even the GUID part of the value').not.toContain(WORKSPACE_ID);
      expect(message, 'no part of the value').not.toMatch(/c0ffee|tayzu-|subscriptions|query/);
    });

    it('accepts a dashed lower-case GUID, as Azure reports a workspace customer id', () => {
      for (const id of [
        WORKSPACE_ID,
        SAMPLE_WORKSPACE_ID,
        '00000000-0000-0000-0000-000000000000',
      ]) {
        expect(
          loadOrphan({
            [ORPHAN_VARIABLE]: id,
          }),
          id,
        ).toEqual({ [ORPHAN_VARIABLE]: id });
      }
    });

    it('refuses a set ACS_CONNECTION_STRING with the fixed message that never holds the value (048 D13)', () => {
      const accessKey = 'orphan-acs-access-key-value-0123456789';
      const error = errorOf(() =>
        loadOrphan({
          [ORPHAN_VARIABLE]: WORKSPACE_ID,
          ACS_CONNECTION_STRING: `endpoint=https://orphan.example.test/;accesskey=${accessKey}`,
        }),
      );
      expect(error).toBeInstanceOf(FixedMessageError);
      const message = (error as Error).message;
      expect(message).toBe('ACS_CONNECTION_STRING is retired and must not be set.');
      expect(message).not.toContain(accessKey);
      expectNoValue(message);
    });
  });
});

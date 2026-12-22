/**
 * Task 13.3 of openspec/changes/archive/2026-10-14-043-identity-lifecycle-and-org-admin (Resolved
 * decision Q74; `002` Q42): the user, credential and bootstrap lifecycle events
 * are declared in the separate identity contract module, before any route
 * mounts them.
 *
 * Verify clause: "`identity-contract.test.ts` ... asserts the four names are
 * declared in the module, with both forms of `catalog.audit.user_created`."
 *
 * Design, log events table: `catalog.audit.user_created` carries
 * `tayzu.actor.id` (the admin) for the source `admin`, and
 * `tayzu.identity.operator.id` in its place for the source `bootstrap`
 * (Resolved decision Q116).
 *
 * ## Production symbols expected
 *
 * `IDENTITY_LOG_EVENTS` (`./identity-contract.js`) lists the four names
 * `catalog.audit.user_created`, `catalog.audit.credential_created`,
 * `catalog.audit.credential_rotated` and `catalog.security.credential_revoked`.
 * An entry is either the bare name or an object with a `name` field. The entry
 * of `catalog.audit.user_created` must describe both forms, so a bare string
 * cannot express it: it is an object that names `tayzu.actor.id`,
 * `tayzu.identity.operator.id` and the two sources `admin` and `bootstrap`.
 *
 * ## Why this fails right now
 *
 * `IDENTITY_LOG_EVENTS` is empty (assertion failure).
 */
import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  EXPECTED_ATTRIBUTE_VALUES,
  EXPECTED_LOG_EVENTS,
  EXPECTED_METRICS,
  EXPECTED_SPANS,
} from '../__fixtures__/identity-contract-expected.js';
import * as identityContract from './identity-contract.js';
import { IDENTITY_LOG_EVENTS, type IdentityLogEventDeclaration } from './identity-contract.js';

function nameOf(entry: unknown): string | undefined {
  if (typeof entry === 'string') return entry;
  if (typeof entry === 'object' && entry !== null) {
    const { name } = entry as { name?: unknown };
    return typeof name === 'string' ? name : undefined;
  }
  return undefined;
}

function entryOf(name: string): unknown {
  return (IDENTITY_LOG_EVENTS as readonly unknown[]).find((entry) => nameOf(entry) === name);
}

describe('the identity contract declares the 002 Q42 lifecycle events (task 13.3)', () => {
  it.each([
    'catalog.audit.user_created',
    'catalog.audit.credential_created',
    'catalog.audit.credential_rotated',
    'catalog.security.credential_revoked',
  ])('declares %s exactly once', (name) => {
    const matches = (IDENTITY_LOG_EVENTS as readonly unknown[]).filter(
      (entry) => nameOf(entry) === name,
    );
    expect(matches).toHaveLength(1);
  });

  it('declares both forms of catalog.audit.user_created: the admin form and the bootstrap form with the operator id in place of the actor id', () => {
    const entry = entryOf('catalog.audit.user_created');
    expect(entry, 'the event is declared').toBeDefined();
    expect(typeof entry, 'an object, because a bare name cannot carry two forms').toBe('object');
    const serialized = JSON.stringify(entry);
    expect(serialized).toContain('tayzu.actor.id');
    expect(serialized).toContain('tayzu.identity.operator.id');
    expect(serialized).toContain('tayzu.identity.user.source');
    expect(serialized).toContain('"admin"');
    expect(serialized).toContain('"bootstrap"');
  });

  it('declares no catalog name in the authz-pinned contract.ts (it stays untouched)', async () => {
    const authContract = await import('./contract.js');
    const names = authContract.LOG_EVENTS.map((event) => event.name);
    expect(names.filter((name) => name.startsWith('catalog.'))).toEqual([]);
  });
});

/*
 * Task 15.1 (Resolved decision Q74): the rest of design.md's Observability
 * contract. Verify clause: "`identity-contract.test.ts` snapshot-asserts every
 * declared name and the attributes of every declared event (the invitation
 * events above, every form of `catalog.audit.user_status_changed` and both forms
 * of `catalog.audit.user_created` included)".
 *
 * ## Production symbols expected (`./identity-contract.js`)
 *
 * - `IDENTITY_SPANS`: `{ name, attributes }[]` (the required attributes).
 * - `IDENTITY_METRICS`: `{ name, attributes }[]`.
 * - `IDENTITY_LOG_EVENTS`: `{ name, severity, attributes? | forms?, conditional? }[]`;
 *   every entry an object (the four names of 13.3 gain their attributes and
 *   severity). `forms` keys the attribute list of each form; `conditional` lists
 *   attributes that a write may omit.
 * - `IDENTITY_ATTRIBUTE_VALUES`: `Record<attributeKey, string[]>`, the closed
 *   value set of each bounded attribute, plus the constant `invalid` of
 *   `tayzu.identity.invitation.id` and the value `sso_link_shed` of
 *   `tayzu.auth.revocation.reason`.
 *
 * The expectations live in `../__fixtures__/identity-contract-expected.ts`.
 * `catalog.security.authz_denied` is reused from 001/002 and is not declared here.
 */
interface Declared {
  readonly name: string;
  readonly severity?: string;
  readonly attributes?: readonly string[];
  readonly forms?: Readonly<Record<string, readonly string[]>>;
  readonly conditional?: readonly string[];
  /** 048 Q39: span-scoped closed value sets (see the fixture's `ExpectedSpan.values`). */
  readonly values?: Readonly<Record<string, readonly string[]>>;
}

function asDeclared(list: unknown): Declared[] {
  return (list as readonly unknown[]).map((entry) =>
    typeof entry === 'string' ? { name: entry } : (entry as Declared),
  );
}

function byName(list: readonly Declared[], name: string): Declared | undefined {
  return list.find((entry) => entry.name === name);
}

function sorted(values: readonly string[] | undefined): string[] {
  return [...(values ?? [])].sort();
}

describe('the identity contract declares every remaining span, metric and log event (task 15.1)', () => {
  const spans = asDeclared((identityContract as Record<string, unknown>).IDENTITY_SPANS);
  const metrics = asDeclared((identityContract as Record<string, unknown>).IDENTITY_METRICS);
  const events = asDeclared(IDENTITY_LOG_EVENTS);

  it('declares exactly the spans of the design, each once', () => {
    expect(spans.map((s) => s.name).sort()).toEqual(EXPECTED_SPANS.map((s) => s.name).sort());
  });

  it.each(EXPECTED_SPANS.map((span) => [span.name, span] as const))(
    'span %s carries its required attributes',
    (name, expected) => {
      expect(sorted(byName(spans, name)?.attributes)).toEqual(sorted(expected.attributes));
    },
  );

  // 048 Q39: every span's conditional attributes and span-scoped value sets equal the fixture's
  // (a span with none in the fixture declares none).
  it.each(EXPECTED_SPANS.map((span) => [span.name, span] as const))(
    'span %s declares exactly its conditional attributes and span-scoped value sets',
    (name, expected) => {
      const declared = byName(spans, name);
      expect(declared, `${name} is declared`).toBeDefined();
      expect(sorted(declared?.conditional)).toEqual(sorted(expected.conditional));
      expect(declared?.values ?? {}).toEqual(expected.values ?? {});
    },
  );

  it('declares exactly the metrics of the design, each once', () => {
    expect(metrics.map((m) => m.name).sort()).toEqual(EXPECTED_METRICS.map((m) => m.name).sort());
  });

  it.each(EXPECTED_METRICS.map((metric) => [metric.name, metric] as const))(
    'metric %s carries exactly its attributes (no invited email, token or credential name)',
    (name, expected) => {
      expect(sorted(byName(metrics, name)?.attributes)).toEqual(sorted(expected.attributes));
    },
  );

  it('declares exactly the log events of the design, each once, and not the reused authz_denied', () => {
    const names = events.map((e) => e.name).sort();
    expect(names).toEqual(EXPECTED_LOG_EVENTS.map((e) => e.name).sort());
    expect(names).not.toContain('catalog.security.authz_denied');
  });

  it.each(EXPECTED_LOG_EVENTS.map((event) => [event.name, event] as const))(
    'log event %s carries its severity and attributes',
    (name, expected) => {
      const declared = byName(events, name);
      expect(declared, 'declared').toBeDefined();
      expect(declared?.severity).toBe(expected.severity);
      if (expected.forms === undefined) {
        expect(declared?.forms).toBeUndefined();
        expect(sorted(declared?.attributes)).toEqual(sorted(expected.attributes));
      } else {
        expect(Object.keys(declared?.forms ?? {}).sort()).toEqual(
          Object.keys(expected.forms).sort(),
        );
        for (const [form, attributes] of Object.entries(expected.forms)) {
          expect(sorted(declared?.forms?.[form]), `form ${form}`).toEqual(sorted(attributes));
        }
      }
      expect(sorted(declared?.conditional)).toEqual(sorted(expected.conditional));
    },
  );

  it('declares catalog.audit.user_status_changed with status.from conditional (absent for a created row) and a form without any principal for the ban hook', () => {
    const declared = byName(events, 'catalog.audit.user_status_changed');
    expect(declared?.conditional).toContain('tayzu.identity.user.status.from');
    const banHook = declared?.forms?.ban_hook ?? [];
    expect(banHook).not.toContain('tayzu.actor.id');
    expect(banHook).not.toContain('tayzu.identity.operator.id');
    expect(declared?.forms?.service_account).toContain('tayzu.identity.service_account.id');
    expect(declared?.forms?.service_account).not.toContain('tayzu.identity.user.id');
    expect(declared?.forms?.invitation).toContain('tayzu.identity.invitation.id');
  });

  it('declares the closed value set of every bounded attribute, including the new values', () => {
    const values = (identityContract as Record<string, unknown>).IDENTITY_ATTRIBUTE_VALUES as
      Readonly<Record<string, readonly string[]>> | undefined;
    expect(values, 'IDENTITY_ATTRIBUTE_VALUES is exported').toBeDefined();
    for (const [key, expected] of Object.entries(EXPECTED_ATTRIBUTE_VALUES)) {
      expect(sorted(values?.[key]), key).toEqual(sorted(expected));
    }
  });

  it('declares no attribute that names an invited email, token, secret or credential name', () => {
    const everyKey = [
      ...spans.flatMap((s) => s.attributes ?? []),
      ...metrics.flatMap((m) => m.attributes ?? []),
      ...events.flatMap((e) => [
        ...(e.attributes ?? []),
        ...Object.values(e.forms ?? {}).flat(),
        ...(e.conditional ?? []),
      ]),
    ];
    expect(everyKey.length).toBeGreaterThan(0);
    for (const key of everyKey) {
      // D15 (044): email.outcome is a closed value set (sent, suppressed, failed), never an address.
      // 050 D5: email.failure_class is the closed set of seven failure classes, never an address.
      expect(key).not.toMatch(
        /email(?!\.(template|outcome|failure_class$))|token|secret|\.name$|password|\bsub\b/,
      );
    }
  });
});

/*
 * Task 12.1 of openspec/changes/archive/2026-11-16-044-password-reset-and-account-recovery (design D15).
 *
 * ## Production symbols expected (`./identity-contract.js`)
 *
 * - `IDENTITY_SPANS` gains `identity.password_reset.request` (no attributes),
 *   `identity.password_reset.confirm` (no required attribute; `conditional:
 *   ['tayzu.identity.reset.mfa']`, a new optional `conditional` field on
 *   `IdentitySpanDeclaration`) and `identity.mfa.reset`
 *   (`tayzu.identity.mfa_reset.path`).
 * - `IDENTITY_METRICS` gains the four 044 counters.
 * - `IDENTITY_LOG_EVENTS` gains the six 044 events (`catalog.audit.mfa_reset`
 *   with forms `admin` and `operator`).
 * - `IDENTITY_ATTRIBUTE_VALUES` gains the 044 value sets and extends
 *   `tayzu.identity.email.template`, `tayzu.identity.conflict.reason` and
 *   `tayzu.auth.revocation.reason`.
 *
 * The expectations are in the fixture (`EXPECTED_*`), written from design D15.
 * The existing 043 cases above compare against the same fixture, so they also
 * cover every 044 name and attribute once those are declared.
 */
const EXPECTED_044_NAMES = {
  spans: [
    'identity.password_reset.request',
    'identity.password_reset.confirm',
    'identity.mfa.reset',
  ],
  metrics: [
    'tayzu.identity.password_reset_requests',
    'tayzu.identity.password_reset_confirms',
    'tayzu.identity.mfa_resets',
    'tayzu.identity.recovery_emails',
  ],
  events: [
    'catalog.audit.password_reset_requested',
    'catalog.audit.password_reset_completed',
    'catalog.audit.mfa_reset',
    'catalog.security.password_reset_denied',
    'catalog.security.recovery_email_suppressed',
    'catalog.security.self_mfa_reset_denied',
  ],
};

const VALUES_044 = [
  'tayzu.identity.reset.mfa',
  'tayzu.identity.reset.request_outcome',
  'tayzu.identity.reset.confirm_outcome',
  'tayzu.identity.reset.denial_reason',
  'tayzu.identity.recovery.suppression',
  'tayzu.identity.mfa_reset.path',
  'tayzu.identity.mfa_reset.reason',
  'tayzu.identity.conflict.reason',
  'tayzu.identity.email.template',
  'tayzu.identity.email.outcome',
  'tayzu.auth.revocation.reason',
];

describe('the identity contract declares the 044 telemetry of design D15 (task 12.1)', () => {
  const contract = identityContract as unknown as {
    IDENTITY_SPANS: readonly (Declared & { attributes: readonly string[] })[];
    IDENTITY_METRICS: readonly Declared[];
    IDENTITY_ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>>;
  };
  const events = asDeclared(IDENTITY_LOG_EVENTS);

  it('every declared name and attribute equals the expected fixture', () => {
    for (const name of EXPECTED_044_NAMES.spans) {
      const expected = EXPECTED_SPANS.find((s) => s.name === name);
      expect(expected, `fixture has ${name}`).toBeDefined();
      const declared = byName(asDeclared(contract.IDENTITY_SPANS), name);
      expect(declared, `${name} declared`).toBeDefined();
      expect(sorted(declared?.attributes)).toEqual(sorted(expected?.attributes));
      expect(sorted(declared?.conditional)).toEqual(sorted(expected?.conditional));
    }
    for (const name of EXPECTED_044_NAMES.metrics) {
      const expected = EXPECTED_METRICS.find((m) => m.name === name);
      expect(expected, `fixture has ${name}`).toBeDefined();
      const declared = byName(asDeclared(contract.IDENTITY_METRICS), name);
      expect(declared, `${name} declared`).toBeDefined();
      expect(sorted(declared?.attributes)).toEqual(sorted(expected?.attributes));
    }
    for (const name of EXPECTED_044_NAMES.events) {
      const expected = EXPECTED_LOG_EVENTS.find((e) => e.name === name);
      expect(expected, `fixture has ${name}`).toBeDefined();
      const declared = byName(events, name);
      expect(declared, `${name} declared`).toBeDefined();
      expect(declared?.severity).toBe(expected?.severity);
      if (expected?.forms === undefined) {
        expect(declared?.forms).toBeUndefined();
        expect(sorted(declared?.attributes)).toEqual(sorted(expected?.attributes));
      } else {
        expect(Object.keys(declared?.forms ?? {}).sort()).toEqual(
          Object.keys(expected.forms).sort(),
        );
        for (const [form, attributes] of Object.entries(expected.forms)) {
          expect(sorted(declared?.forms?.[form]), `form ${form}`).toEqual(sorted(attributes));
        }
      }
      expect(sorted(declared?.conditional)).toEqual(sorted(expected?.conditional));
    }
  });

  it('declares the two denial and suppression events with the user id conditional', () => {
    expect(byName(events, 'catalog.security.password_reset_denied')?.conditional).toEqual([
      'tayzu.identity.user.id',
    ]);
    expect(byName(events, 'catalog.security.recovery_email_suppressed')?.conditional).toEqual([
      'tayzu.identity.user.id',
    ]);
    const operator = byName(events, 'catalog.audit.mfa_reset')?.forms?.operator ?? [];
    expect(operator).toContain('tayzu.identity.approver.id');
    expect(operator).toContain('tayzu.identity.operator.id');
  });

  it('the value sets equal design D15', () => {
    for (const key of VALUES_044) {
      expect(sorted(contract.IDENTITY_ATTRIBUTE_VALUES[key]), key).toEqual(
        sorted(EXPECTED_ATTRIBUTE_VALUES[key]),
      );
    }
    expect(
      sorted(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.reset.denial_reason']),
    ).toEqual(
      sorted([
        'malformed_request',
        'csrf_rejected',
        'origin_rejected',
        'not_found',
        'expired',
        'token_mismatch',
        'not_eligible',
        'factor_invalid',
        'factor_state_inconsistent',
        'attempts_exhausted',
        'policy_violation',
        'breached',
        'breach_check_unavailable',
        'consume_conflict',
      ]),
    );
    expect(
      sorted(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.recovery.suppression']),
    ).toEqual(
      sorted([
        'unknown_address',
        'no_credential_account',
        'banned',
        'disabled_everywhere',
        'no_membership',
        'kill_switch',
        'recipient_domain_blocked',
        'tenants_email_disabled',
        'recipient_cap',
        'ip_cap',
        'global_cap',
        'tenant_cap',
        'provider_failure',
        'token_issue_failure',
        // Resolved decision Q35: design D15 gained the value (a superseded pin).
        'dependency_failure',
      ]),
    );
    expect(sorted(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.conflict.reason'])).toEqual(
      sorted([
        'account_exists',
        'target_in_other_tenant',
        'sub_already_linked',
        'target_is_admin_or_owner',
        'no_enrolled_factor',
      ]),
    );
    expect(sorted(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.email.template'])).toEqual(
      sorted([
        'invitation',
        'admin_accepted',
        'password_reset',
        'password_changed',
        'mfa_changed',
        'mfa_reset',
        'account_created',
        // 045 task 9.1: the eighth template `org_deletion` (a superseded pin).
        'org_deletion',
        // 048 task 12.3 (design D14): the ninth template (a superseded pin).
        'org_deletion_warning',
      ]),
    );
  });

  it('the `tayzu.auth.revocation.reason` set equals `sso_link_shed`, `password_reset`, `mfa_reset`', () => {
    expect(sorted(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.auth.revocation.reason'])).toEqual([
      'mfa_reset',
      'password_reset',
      'sso_link_shed',
    ]);
  });

  it('`tayzu.identity.reset.mfa` is conditional on the confirm span', () => {
    const confirm = byName(asDeclared(contract.IDENTITY_SPANS), 'identity.password_reset.confirm');
    expect(confirm, 'declared').toBeDefined();
    expect(confirm?.attributes ?? []).not.toContain('tayzu.identity.reset.mfa');
    expect(confirm?.conditional).toEqual(['tayzu.identity.reset.mfa']);
    const request = byName(asDeclared(contract.IDENTITY_SPANS), 'identity.password_reset.request');
    expect(request?.attributes ?? []).toEqual([]);
    expect(request?.conditional ?? []).toEqual([]);
  });

  it('`tayzu.identity.notice.template` is unchanged by 044 (045 appends `org_deletion`)', () => {
    expect(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.notice.template']).toEqual([
      'admin_accepted',
      // 045 task 9.1 (a superseded pin).
      'org_deletion',
      // 048 task 12.3, design D14 (a superseded pin).
      'org_deletion_warning',
    ]);
  });
});

/*
 * Task 9.1 of openspec/changes/archive/2026-11-18-045-org-deletion-and-data-retention (design "Observability
 * contract"). Verify clause: "`identity-contract.test.ts` snapshot-asserts every added name
 * against the fixture `packages/auth/src/__fixtures__/identity-contract-expected.ts`
 * (extended)".
 *
 * ## Production symbols expected (`./identity-contract.js`)
 *
 * - `IDENTITY_SPANS` gains `identity.organization.delete` (`tayzu.tenant.id`),
 *   `identity.organization.cancel_deletion` (`tayzu.tenant.id`, `tayzu.identity.operator.id`)
 *   and `identity.organization.purge` (`tayzu.tenant.id` required,
 *   `tayzu.identity.org_deletion.step`, `tayzu.identity.org_deletion.entities_removed`).
 * - `IDENTITY_METRICS` gains `tayzu.identity.org_deletions`
 *   (`tayzu.identity.org_deletion.outcome`).
 * - `IDENTITY_LOG_EVENTS` gains the seven 045 events; `catalog.security.org_deletion_cancel_refused`
 *   has `conditional: ['tayzu.tenant.id']`.
 * - `IDENTITY_ATTRIBUTE_VALUES` gains `tenant_pending_deletion` in
 *   `tayzu.identity.rejection.reason` and `tayzu.identity.invitation.denial_reason`, `org_deletion`
 *   in `tayzu.identity.invitation.reason`, `tayzu.identity.notice.template` and (the eighth,
 *   after 044's five) `tayzu.identity.email.template`, and the three new keys
 *   `tayzu.identity.org_deletion.outcome`, `.step` and `.cancel_refusal`.
 *
 * ## Why this fails right now
 *
 * The module declares none of these names or values (assertion failures). The 043 and 044
 * cases above compare against the same extended fixture, so they fail for the same reason.
 */
const EXPECTED_045_NAMES = {
  spans: [
    'identity.organization.delete',
    'identity.organization.cancel_deletion',
    'identity.organization.purge',
  ],
  metrics: ['tayzu.identity.org_deletions'],
  events: [
    'catalog.audit.org_deletion_requested',
    'catalog.audit.org_deletion_cancelled',
    'catalog.audit.org_deletion_completed',
    'catalog.security.org_deletion_notice_failed',
    'catalog.security.org_deletion_failed',
    'catalog.security.org_deletion_repeated',
    'catalog.security.org_deletion_cancel_refused',
  ],
};

const VALUES_045 = [
  'tayzu.identity.rejection.reason',
  'tayzu.identity.invitation.denial_reason',
  'tayzu.identity.invitation.reason',
  'tayzu.identity.email.template',
  'tayzu.identity.notice.template',
  'tayzu.identity.org_deletion.outcome',
  'tayzu.identity.org_deletion.step',
  'tayzu.identity.org_deletion.cancel_refusal',
];

describe('the identity contract declares the 045 org-deletion telemetry (task 9.1)', () => {
  const contract = identityContract as unknown as {
    IDENTITY_SPANS: readonly Declared[];
    IDENTITY_METRICS: readonly Declared[];
    IDENTITY_ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>>;
  };
  const spans = asDeclared(contract.IDENTITY_SPANS);
  const metrics = asDeclared(contract.IDENTITY_METRICS);
  const events = asDeclared(IDENTITY_LOG_EVENTS);

  it.each(EXPECTED_045_NAMES.spans)(
    'span %s is declared exactly once and equals the fixture',
    (name) => {
      const expected = EXPECTED_SPANS.find((s) => s.name === name);
      expect(expected, `fixture has ${name}`).toBeDefined();
      expect(spans.filter((s) => s.name === name)).toHaveLength(1);
      const declared = byName(spans, name);
      expect(sorted(declared?.attributes)).toEqual(sorted(expected?.attributes));
      expect(sorted(declared?.conditional)).toEqual(sorted(expected?.conditional));
    },
  );

  it.each(EXPECTED_045_NAMES.metrics)(
    'metric %s is declared exactly once and equals the fixture',
    (name) => {
      const expected = EXPECTED_METRICS.find((m) => m.name === name);
      expect(expected, `fixture has ${name}`).toBeDefined();
      expect(metrics.filter((m) => m.name === name)).toHaveLength(1);
      expect(sorted(byName(metrics, name)?.attributes)).toEqual(sorted(expected?.attributes));
    },
  );

  it.each(EXPECTED_045_NAMES.events)(
    'log event %s is declared exactly once and equals the fixture',
    (name) => {
      const expected = EXPECTED_LOG_EVENTS.find((e) => e.name === name);
      expect(expected, `fixture has ${name}`).toBeDefined();
      expect(events.filter((e) => e.name === name)).toHaveLength(1);
      const declared = byName(events, name);
      expect(declared?.severity).toBe(expected?.severity);
      expect(declared?.forms).toBeUndefined();
      expect(sorted(declared?.attributes)).toEqual(sorted(expected?.attributes));
      expect(sorted(declared?.conditional)).toEqual(sorted(expected?.conditional));
    },
  );

  it('the purge span carries `tayzu.tenant.id` as a required attribute, not a conditional one', () => {
    const purge = byName(spans, 'identity.organization.purge');
    expect(purge, 'declared').toBeDefined();
    expect(purge?.attributes).toContain('tayzu.tenant.id');
    expect(purge?.conditional ?? []).not.toContain('tayzu.tenant.id');
  });

  it('catalog.security.org_deletion_cancel_refused requires the operator id and the refusal, with the tenant conditional', () => {
    const refused = byName(events, 'catalog.security.org_deletion_cancel_refused');
    expect(refused, 'declared').toBeDefined();
    expect(sorted(refused?.attributes)).toEqual([
      'tayzu.identity.operator.id',
      'tayzu.identity.org_deletion.cancel_refusal',
    ]);
    expect(refused?.conditional).toEqual(['tayzu.tenant.id']);
  });

  it('the value sets equal the design, the extended ones included', () => {
    for (const key of VALUES_045) {
      expect(sorted(contract.IDENTITY_ATTRIBUTE_VALUES[key]), key).toEqual(
        sorted(EXPECTED_ATTRIBUTE_VALUES[key]),
      );
    }
    expect(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.rejection.reason']).toContain(
      'tenant_pending_deletion',
    );
    expect(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.invitation.denial_reason']).toContain(
      'tenant_pending_deletion',
    );
    expect(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.invitation.reason']).toContain(
      'org_deletion',
    );
    expect(sorted(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.notice.template'])).toEqual([
      'admin_accepted',
      'org_deletion',
      // 048 task 12.3, design D14 (a superseded pin).
      'org_deletion_warning',
    ]);
    expect(
      sorted(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.org_deletion.outcome']),
    ).toEqual(['cancelled', 'completed', 'failed', 'requested']);
    expect(sorted(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.org_deletion.step'])).toEqual([
      'auth',
      'catalog',
    ]);
    expect(
      sorted(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.org_deletion.cancel_refusal']),
    ).toEqual(['invalid_tenant', 'no_pending_marker', 'purge_begun', 'purge_date_passed']);
  });

  it("`org_deletion` is the eighth email template, appended after 044's five", () => {
    expect(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.email.template']).toEqual([
      'invitation',
      'admin_accepted',
      'password_reset',
      'password_changed',
      'mfa_changed',
      'mfa_reset',
      'account_created',
      'org_deletion',
      // 048 task 12.3, design D14: the ninth, appended after it (a superseded pin).
      'org_deletion_warning',
    ]);
  });
});

/*
 * Task 3.9 of openspec/changes/archive/2026-11-27-003-catalog-ui-core (design D8 and "Observability contract",
 * Spans): "`identity.session.me` | route | `tayzu.identity.session.gate`
 * (`none`|`password_change_required`|`password_expired`|`mfa_enrolment_required`|`unauthenticated`)
 * | `tayzu.tenant.id` (when the session has an active organization)". The `me` names go to
 * this module, which `otel-smoke-check` already imports.
 *
 * ## Production symbols expected (`./identity-contract.js`)
 *
 * - `IDENTITY_SPANS` gains `identity.session.me`, with the required attribute
 *   `tayzu.identity.session.gate` and `conditional: ['tayzu.tenant.id']`.
 * - `IDENTITY_ATTRIBUTE_VALUES` gains `tayzu.identity.session.gate` with the five values above.
 *
 * The 043 cases above compare the whole span list and every value set with the fixture, so they
 * fail too until the span is declared; this block pins the 003 names on the spec side.
 */
const SESSION_GATES_003 = [
  'none',
  'password_change_required',
  'password_expired',
  'mfa_enrolment_required',
  'unauthenticated',
];

describe('the identity contract declares the 003 span of GET /v1/me (task 3.9)', () => {
  const contract = identityContract as unknown as {
    IDENTITY_SPANS: readonly Declared[];
    IDENTITY_ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>>;
  };
  const spans = asDeclared(contract.IDENTITY_SPANS);

  it('identity.session.me is declared exactly once and equals the fixture', () => {
    const expected = EXPECTED_SPANS.find((s) => s.name === 'identity.session.me');
    expect(expected, 'fixture has identity.session.me').toBeDefined();
    expect(spans.filter((s) => s.name === 'identity.session.me')).toHaveLength(1);
    const declared = byName(spans, 'identity.session.me');
    expect(sorted(declared?.attributes)).toEqual(sorted(expected?.attributes));
    expect(sorted(declared?.conditional)).toEqual(sorted(expected?.conditional));
  });

  it('the gate is required and the tenant is conditional, never required', () => {
    const declared = byName(spans, 'identity.session.me');
    expect(declared?.attributes).toEqual(['tayzu.identity.session.gate']);
    expect(declared?.conditional).toEqual(['tayzu.tenant.id']);
  });

  it('the gate value set equals the design', () => {
    expect(sorted(contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.session.gate'])).toEqual(
      sorted(SESSION_GATES_003),
    );
    expect(sorted(EXPECTED_ATTRIBUTE_VALUES['tayzu.identity.session.gate'])).toEqual(
      sorted(SESSION_GATES_003),
    );
  });
});

/*
 * Task 6.6 of openspec/changes/archive/2026-11-30-048-production-hardening (design D6, Resolved decision Q7):
 * "`tayzu.auth.reauthorization.reason` gains `session_mismatch` in both auth contracts". The
 * identity contract re-declares that attribute's value set (003 task 3.11, Q29), and
 * `otel-smoke-check` compares emitted records against it, so it must stay the same set as
 * `./contract.js`'s `ATTRIBUTE_VALUES`, where `auth.security.reauthorization_failed` lives.
 *
 * ## Why this fails right now
 *
 * `IDENTITY_ATTRIBUTE_VALUES['tayzu.auth.reauthorization.reason']` still lacks
 * `session_mismatch` (assertion failure).
 */
describe('the identity contract mirrors the 048 re-authorization reasons (task 6.6)', () => {
  const REAUTH_REASON = 'tayzu.auth.reauthorization.reason';
  const contract = identityContract as unknown as {
    IDENTITY_ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>>;
  };

  it('declares the same tayzu.auth.reauthorization.reason value set as contract.ts, session_mismatch included', async () => {
    const authContract = await import('./contract.js');
    expect(authContract.ATTRIBUTE_VALUES[REAUTH_REASON]).toContain('session_mismatch');
    expect(sorted(contract.IDENTITY_ATTRIBUTE_VALUES[REAUTH_REASON])).toEqual(
      sorted(authContract.ATTRIBUTE_VALUES[REAUTH_REASON]),
    );
    expect(sorted(EXPECTED_ATTRIBUTE_VALUES[REAUTH_REASON])).toEqual(
      sorted(authContract.ATTRIBUTE_VALUES[REAUTH_REASON]),
    );
  });
});

/*
 * Task 8.1 of openspec/changes/archive/2026-11-30-048-production-hardening (design D9, Resolved decision Q10,
 * "Observability contract" -> Metrics): "`tayzu.web.csp_violations` | Counter, `{report}` |
 * `tayzu.web.csp.directive` (`default-src`|`script-src`|`style-src`|`img-src`|`font-src`|
 * `connect-src`|`media-src`|`object-src`|`frame-src`|`worker-src`|`manifest-src`|`base-uri`|
 * `form-action`|`frame-ancestors`|`other`)", declared in the identity contract module before
 * `POST /v1/csp-reports` exists. Verify clause: "`identity-contract.test.ts` snapshot-asserts
 * them against `identity-contract-expected.ts` (extended)".
 *
 * ## Production symbols expected (`./identity-contract.js`)
 *
 * - `IDENTITY_METRICS` gains `{ name: 'tayzu.web.csp_violations', attributes:
 *   ['tayzu.web.csp.directive'] }`, exactly once. The declaration shape has no type or unit
 *   field; the `{report}` counter is the instrument's concern.
 * - `IDENTITY_ATTRIBUTE_VALUES` gains `tayzu.web.csp.directive` with the fifteen values.
 *
 * ## Why this fails right now
 *
 * Neither the metric nor the value set is declared (assertion failures). The 043 cases above
 * compare the whole metric list and every value set with the extended fixture, so they fail
 * for the same reason.
 */
const CSP_DIRECTIVE = 'tayzu.web.csp.directive';
const CSP_DIRECTIVE_VALUES_048 = [
  'default-src',
  'script-src',
  'style-src',
  'img-src',
  'font-src',
  'connect-src',
  'media-src',
  'object-src',
  'frame-src',
  'worker-src',
  'manifest-src',
  'base-uri',
  'form-action',
  'frame-ancestors',
  'other',
];

describe('the identity contract declares the 048 CSP violation counter (task 8.1)', () => {
  const contract = identityContract as unknown as {
    IDENTITY_METRICS: readonly Declared[];
    IDENTITY_ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>>;
  };
  const metrics = asDeclared(contract.IDENTITY_METRICS);

  it('declares tayzu.web.csp_violations with only tayzu.web.csp.directive and its fifteen values', () => {
    const expected = EXPECTED_METRICS.find((m) => m.name === 'tayzu.web.csp_violations');
    expect(expected, 'fixture has tayzu.web.csp_violations').toBeDefined();
    expect(expected?.attributes).toEqual([CSP_DIRECTIVE]);

    expect(metrics.filter((m) => m.name === 'tayzu.web.csp_violations')).toHaveLength(1);
    const declared = byName(metrics, 'tayzu.web.csp_violations');
    expect(declared?.attributes).toEqual([CSP_DIRECTIVE]);
    expect(declared?.attributes).not.toContain('tayzu.tenant.id');

    expect(CSP_DIRECTIVE_VALUES_048).toHaveLength(15);
    expect(sorted(EXPECTED_ATTRIBUTE_VALUES[CSP_DIRECTIVE])).toEqual(
      sorted(CSP_DIRECTIVE_VALUES_048),
    );
    const values = contract.IDENTITY_ATTRIBUTE_VALUES[CSP_DIRECTIVE];
    expect(values, `${CSP_DIRECTIVE} value set is declared`).toBeDefined();
    expect(values).toHaveLength(15);
    expect(sorted(values)).toEqual(sorted(CSP_DIRECTIVE_VALUES_048));
  });
});

/*
 * Task 10.1 of openspec/changes/archive/2026-11-30-048-production-hardening (design D11, Resolved decisions Q16
 * and Q28, "Observability contract" -> Log events): "`identity.internal_error` | ERROR |
 * `tayzu.catalog.operation`, `error.type` (`authz_unavailable`) | An authorization-engine error
 * in an identity operation, which still fails closed (D11)", declared in the identity contract
 * before the wrapper emits it. D11: "`IdentityLogEventDeclaration.severity` gains `'ERROR'`".
 * "Sampling exemption": "... and so is `identity.internal_error`, because `046` alerts on it".
 * Verify clause: "`contract.test.ts` and `identity-contract.test.ts` assert every name against
 * their fixtures".
 *
 * ## Production symbols expected (`./identity-contract.js`)
 *
 * - `IdentityLogEventDeclaration['severity']` is `'INFO' | 'WARN' | 'ERROR'` (checked by
 *   `pnpm typecheck`).
 * - `IDENTITY_LOG_EVENTS` gains `{ name: 'identity.internal_error', severity: 'ERROR',
 *   attributes: ['tayzu.catalog.operation', 'error.type'] }`, exactly once, with no `forms` and
 *   no `conditional`.
 * - `IDENTITY_ATTRIBUTE_VALUES` gains `'error.type': ['authz_unavailable']`.
 *
 * The identity contract has no sampling-exemption list of its own: 043's rule is that every
 * event it declares is exempt from sampling and from drop rules, so declaring the event in
 * `IDENTITY_LOG_EVENTS` is what records the exemption.
 *
 * ## Why this fails right now
 *
 * Neither the event nor the value set is declared (assertion failures); the 043 cases above
 * compare the whole log-event list and every value set with the extended fixture, so they fail
 * for the same reason.
 */
describe('the identity contract declares the 048 internal error of an identity operation (task 10.1)', () => {
  const INTERNAL_ERROR = 'identity.internal_error';
  const OPERATION = 'tayzu.catalog.operation';
  const ERROR_TYPE = 'error.type';
  const contract = identityContract as unknown as {
    IDENTITY_LOG_EVENTS: readonly Declared[];
    IDENTITY_ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>>;
  };
  const events = asDeclared(contract.IDENTITY_LOG_EVENTS);

  it('lets an identity log event declare the ERROR severity', () => {
    expectTypeOf<IdentityLogEventDeclaration['severity']>().toEqualTypeOf<
      'INFO' | 'WARN' | 'ERROR'
    >();
  });

  it('declares identity.internal_error: ERROR, tayzu.catalog.operation and error.type only, as the fixture states', () => {
    const expected = EXPECTED_LOG_EVENTS.find((event) => event.name === INTERNAL_ERROR);
    expect(expected, `fixture has ${INTERNAL_ERROR}`).toBeDefined();
    expect(expected?.severity).toBe('ERROR');
    expect(sorted(expected?.attributes)).toEqual(sorted([OPERATION, ERROR_TYPE]));

    expect(events.filter((event) => event.name === INTERNAL_ERROR)).toHaveLength(1);
    const declared = byName(events, INTERNAL_ERROR);
    expect(declared, `${INTERNAL_ERROR} is declared`).toBeDefined();
    expect(declared?.severity).toBe('ERROR');
    expect(sorted(declared?.attributes)).toEqual(sorted([OPERATION, ERROR_TYPE]));
    expect(declared?.forms).toBeUndefined();
    expect(declared?.conditional ?? []).toEqual([]);
  });

  it('carries no tenant, actor or free-text attribute (an engine error message never reaches a signal)', () => {
    const declared = byName(events, INTERNAL_ERROR);
    expect(declared?.attributes).toBeDefined();
    for (const key of declared?.attributes ?? []) {
      expect(key).not.toMatch(/tenant|actor|message|stack|exception/);
    }
  });

  it('declares authz_unavailable as the only error.type of identity.internal_error', () => {
    expect(EXPECTED_ATTRIBUTE_VALUES[ERROR_TYPE]).toEqual(['authz_unavailable']);
    const values = contract.IDENTITY_ATTRIBUTE_VALUES[ERROR_TYPE];
    expect(values, `${ERROR_TYPE} value set is declared`).toBeDefined();
    expect(values).toEqual(['authz_unavailable']);
  });
});

/*
 * Task 12.3 of openspec/changes/archive/2026-11-30-048-production-hardening (design D14 and "Observability
 * contract"): "Declare the warning names before the job emits them: the span
 * `identity.organization.purge_warning`, the counter `tayzu.identity.org_deletion_warnings` with
 * its outcome attribute, the events `catalog.audit.org_deletion_marker_seen` and
 * `catalog.security.org_deletion_warning_failed`, and `org_deletion_warning` in
 * `tayzu.identity.email.template` and `tayzu.identity.notice.template`." Verify clause:
 * "`identity-contract.test.ts` snapshot-asserts them against the fixture".
 *
 * Design tables:
 * - Spans: "`identity.organization.purge_warning` | job, one per claimed marker |
 *   `tayzu.tenant.id` | —", "`INTERNAL`".
 * - Metrics: "`tayzu.identity.org_deletion_warnings` | Counter, `{marker}` |
 *   `tayzu.identity.org_deletion_warning.outcome` (`dispatched`|`failed`)".
 * - Log events: "`catalog.audit.org_deletion_marker_seen` | INFO | `tayzu.tenant.id`" and
 *   "`catalog.security.org_deletion_warning_failed` | WARN | `tayzu.tenant.id`".
 * - "`tayzu.identity.email.template` gains `org_deletion_warning` (the ninth template) and
 *   `tayzu.identity.notice.template` gains `org_deletion_warning`".
 * - "Forbidden on every signal": "... every name, email and URL"; the job never puts a recipient,
 *   an administrator's name or the provider's error text on a signal (D14, task 12.7).
 * - "Sampling exemption": "every `auth.security.*`, `catalog.audit.*` and `catalog.security.*`
 *   event above is exempt from sampling and from drop rules".
 *
 * ## Production symbols expected (`./identity-contract.js`)
 *
 * - `IDENTITY_SPANS` gains `{ name: 'identity.organization.purge_warning', attributes:
 *   ['tayzu.tenant.id'] }`, exactly once, with no conditional attribute.
 * - `IDENTITY_METRICS` gains `{ name: 'tayzu.identity.org_deletion_warnings', attributes:
 *   ['tayzu.identity.org_deletion_warning.outcome'] }`, exactly once.
 * - `IDENTITY_LOG_EVENTS` gains `catalog.audit.org_deletion_marker_seen` (INFO) and
 *   `catalog.security.org_deletion_warning_failed` (WARN), each with `attributes:
 *   ['tayzu.tenant.id']` only, exactly once, with no `forms` and no `conditional`.
 * - `IDENTITY_ATTRIBUTE_VALUES` gains `'tayzu.identity.org_deletion_warning.outcome':
 *   ['dispatched', 'failed']`, and `org_deletion_warning` is appended to
 *   `tayzu.identity.email.template` (ninth) and `tayzu.identity.notice.template`.
 *
 * The declaration shapes have no span-kind or unit field (as task 8.1 noted for
 * `tayzu.web.csp_violations`): the `INTERNAL` kind and the `{marker}` unit are the tracer's and
 * the instrument's concern, and `otel-smoke-check` asserts the unit through its own
 * `IDENTITY_METRIC_UNITS`. As task 10.1 recorded, the identity contract has no sampling-exemption
 * list of its own: every event it declares is exempt, so declaring the two events in
 * `IDENTITY_LOG_EVENTS` under the `catalog.audit.` and `catalog.security.` prefixes is what
 * records their exemption.
 *
 * ## Why this fails right now
 *
 * None of these names or values is declared (assertion failures). The 043 cases above compare the
 * whole span, metric and log-event lists and every value set with the extended fixture, and the
 * 044 and 045 template pins now name the ninth template, so they fail for the same reason.
 */
const PURGE_WARNING_SPAN = 'identity.organization.purge_warning';
const WARNINGS_COUNTER = 'tayzu.identity.org_deletion_warnings';
const WARNING_OUTCOME = 'tayzu.identity.org_deletion_warning.outcome';
const MARKER_SEEN = 'catalog.audit.org_deletion_marker_seen';
const WARNING_FAILED = 'catalog.security.org_deletion_warning_failed';
const WARNING_TEMPLATE = 'org_deletion_warning';
const TENANT_ID = 'tayzu.tenant.id';

const EXPECTED_048_WARNING_EVENTS = [
  { name: MARKER_SEEN, severity: 'INFO' },
  { name: WARNING_FAILED, severity: 'WARN' },
] as const;

describe('the identity contract declares the 048 pre-purge warning names (task 12.3)', () => {
  const contract = identityContract as unknown as {
    IDENTITY_SPANS: readonly Declared[];
    IDENTITY_METRICS: readonly Declared[];
    IDENTITY_LOG_EVENTS: readonly Declared[];
    IDENTITY_ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>>;
  };
  const spans = asDeclared(contract.IDENTITY_SPANS);
  const metrics = asDeclared(contract.IDENTITY_METRICS);
  const events = asDeclared(contract.IDENTITY_LOG_EVENTS);

  // Q39 (task 12.8) replaced "no conditional attribute": `error.type` is the span's only
  // conditional attribute (the 12.8 describe below pins it); the tenant stays the only required one.
  it('declares identity.organization.purge_warning once, with only the tenant id required, never conditional', () => {
    const expected = EXPECTED_SPANS.find((span) => span.name === PURGE_WARNING_SPAN);
    expect(expected, `fixture has ${PURGE_WARNING_SPAN}`).toBeDefined();
    expect(expected?.attributes).toEqual([TENANT_ID]);
    expect(expected?.conditional ?? []).not.toContain(TENANT_ID);

    expect(spans.filter((span) => span.name === PURGE_WARNING_SPAN)).toHaveLength(1);
    const declared = byName(spans, PURGE_WARNING_SPAN);
    expect(declared, `${PURGE_WARNING_SPAN} is declared`).toBeDefined();
    expect(declared?.attributes).toEqual([TENANT_ID]);
    expect(declared?.conditional ?? []).not.toContain(TENANT_ID);
  });

  it('declares tayzu.identity.org_deletion_warnings once, with only its outcome attribute', () => {
    const expected = EXPECTED_METRICS.find((metric) => metric.name === WARNINGS_COUNTER);
    expect(expected, `fixture has ${WARNINGS_COUNTER}`).toBeDefined();
    expect(expected?.attributes).toEqual([WARNING_OUTCOME]);

    expect(metrics.filter((metric) => metric.name === WARNINGS_COUNTER)).toHaveLength(1);
    const declared = byName(metrics, WARNINGS_COUNTER);
    expect(declared, `${WARNINGS_COUNTER} is declared`).toBeDefined();
    expect(declared?.attributes).toEqual([WARNING_OUTCOME]);
  });

  it('declares dispatched and failed as the only outcomes of a warning', () => {
    expect(sorted(EXPECTED_ATTRIBUTE_VALUES[WARNING_OUTCOME])).toEqual(['dispatched', 'failed']);
    const values = contract.IDENTITY_ATTRIBUTE_VALUES[WARNING_OUTCOME];
    expect(values, `${WARNING_OUTCOME} value set is declared`).toBeDefined();
    expect(sorted(values)).toEqual(['dispatched', 'failed']);
  });

  it.each(EXPECTED_048_WARNING_EVENTS.map((event) => [event.name, event.severity] as const))(
    'declares %s once at %s, with only the tenant id, as the fixture states',
    (name, severity) => {
      const expected = EXPECTED_LOG_EVENTS.find((event) => event.name === name);
      expect(expected, `fixture has ${name}`).toBeDefined();
      expect(expected?.severity).toBe(severity);
      expect(expected?.attributes).toEqual([TENANT_ID]);
      expect(expected?.forms).toBeUndefined();
      expect(expected?.conditional ?? []).toEqual([]);

      expect(events.filter((event) => event.name === name)).toHaveLength(1);
      const declared = byName(events, name);
      expect(declared, `${name} is declared`).toBeDefined();
      expect(declared?.severity).toBe(severity);
      expect(declared?.attributes).toEqual([TENANT_ID]);
      expect(declared?.forms).toBeUndefined();
      expect(declared?.conditional ?? []).toEqual([]);
    },
  );

  it('the two warning events are under the sampling-exempt catalog.audit and catalog.security prefixes', () => {
    expect(MARKER_SEEN.startsWith('catalog.audit.')).toBe(true);
    expect(WARNING_FAILED.startsWith('catalog.security.')).toBe(true);
    const declaredNames = events.map((event) => event.name);
    expect(declaredNames).toContain(MARKER_SEEN);
    expect(declaredNames).toContain(WARNING_FAILED);
  });

  it('org_deletion_warning is the ninth email template, appended after org_deletion', () => {
    const emailTemplates = contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.email.template'];
    expect(emailTemplates).toHaveLength(9);
    expect(emailTemplates?.[8]).toBe(WARNING_TEMPLATE);
    expect(emailTemplates?.[7]).toBe('org_deletion');
    expect(emailTemplates).toEqual(EXPECTED_ATTRIBUTE_VALUES['tayzu.identity.email.template']);
  });

  it('org_deletion_warning is a notice template too, beside admin_accepted and org_deletion', () => {
    const noticeTemplates = contract.IDENTITY_ATTRIBUTE_VALUES['tayzu.identity.notice.template'];
    expect(sorted(noticeTemplates)).toEqual(['admin_accepted', 'org_deletion', WARNING_TEMPLATE]);
    expect(sorted(noticeTemplates)).toEqual(
      sorted(EXPECTED_ATTRIBUTE_VALUES['tayzu.identity.notice.template']),
    );
  });

  it('carries no recipient, name, email, URL, provider error or other free text on any warning signal', () => {
    const keys = [
      ...(byName(spans, PURGE_WARNING_SPAN)?.attributes ?? []),
      ...(byName(spans, PURGE_WARNING_SPAN)?.conditional ?? []),
      ...(byName(metrics, WARNINGS_COUNTER)?.attributes ?? []),
      ...EXPECTED_048_WARNING_EVENTS.flatMap(({ name }) => {
        const declared = byName(events, name);
        return [
          ...(declared?.attributes ?? []),
          ...Object.values(declared?.forms ?? {}).flat(),
          ...(declared?.conditional ?? []),
        ];
      }),
    ];
    // Q39: the span's conditional `error.type` (a bounded code, `warning_failed`) is the one key
    // besides the tenant ids and the outcome.
    expect(keys.sort()).toEqual(
      sorted([TENANT_ID, 'error.type', WARNING_OUTCOME, TENANT_ID, TENANT_ID]),
    );
    for (const key of keys) {
      expect(key).not.toMatch(
        /email|recipient|address|name|url|link|subject|body|message|stack|exception|actor|user/,
      );
    }
  });
});

/*
 * Task 12.8 of openspec/changes/archive/2026-11-30-048-production-hardening (design D14, Resolved decision Q39, and
 * "Observability contract" -> Spans: "`identity.organization.purge_warning` | job, one per
 * claimed marker | `tayzu.tenant.id` | `error.type` (`warning_failed`) on a failed warning
 * (Q39)"). Q39: "A failed warning (the provider refused an administrator, or the administrator
 * lookup failed) is an expected, handled error under `001`'s rule: its
 * `identity.organization.purge_warning` span gets status ERROR and `error.type`
 * `warning_failed`, a bounded code, with no exception event ... `internal` stays for unexpected
 * throws."
 *
 * ## Representation
 *
 * `IDENTITY_ATTRIBUTE_VALUES` is keyed by attribute only, and its `error.type` entry is pinned
 * (task 10.1) as "the only `error.type` of `identity.internal_error`", `['authz_unavailable']`.
 * Span `error.type` values are not in it today (the catalog codes and `internal` of the other
 * identity spans are bounded by `001`'s rule, and the smoke check's closed-set guard reads only
 * `tayzu.identity.*` keys). Widening that entry to `['authz_unavailable', 'warning_failed']`
 * would let `identity.internal_error` carry `warning_failed` and the span carry
 * `authz_unavailable` without any test noticing, so the span records its own set instead: a new
 * optional `values` field on the span declaration, `Record<attributeKey, string[]>`, the closed
 * set of that attribute on that span only, the same shape as `IDENTITY_ATTRIBUTE_VALUES`.
 *
 * ## Production symbols expected (`./identity-contract.js`)
 *
 * - `IdentitySpanDeclaration` gains `readonly values?: Readonly<Record<string, readonly
 *   string[]>>`.
 * - The `identity.organization.purge_warning` entry becomes `{ name, attributes:
 *   ['tayzu.tenant.id'], conditional: ['error.type'], values: { 'error.type':
 *   ['warning_failed'] } }`.
 * - `IDENTITY_ATTRIBUTE_VALUES['error.type']` stays `['authz_unavailable']`.
 *
 * ## Why this fails right now
 *
 * The span declares no conditional attribute and no span-scoped value set (assertion failures);
 * the 043 per-span conditional check above fails for the same reason.
 */
describe('the identity contract declares the failed-warning error.type of the purge warning span (048 task 12.8, Q39)', () => {
  const ERROR_TYPE = 'error.type';
  const contract = identityContract as unknown as {
    IDENTITY_SPANS: readonly Declared[];
    IDENTITY_ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>>;
  };
  const spans = asDeclared(contract.IDENTITY_SPANS);

  it('the fixture states the design row: tenant required, error.type the only conditional attribute, warning_failed its only value', () => {
    const expected = EXPECTED_SPANS.find((span) => span.name === PURGE_WARNING_SPAN);
    expect(expected, `fixture has ${PURGE_WARNING_SPAN}`).toBeDefined();
    expect(expected?.attributes).toEqual([TENANT_ID]);
    expect(expected?.conditional).toEqual([ERROR_TYPE]);
    expect(expected?.values).toEqual({ [ERROR_TYPE]: ['warning_failed'] });
  });

  it('declares error.type as the only conditional attribute of identity.organization.purge_warning', () => {
    const declared = byName(spans, PURGE_WARNING_SPAN);
    expect(declared, `${PURGE_WARNING_SPAN} is declared`).toBeDefined();
    expect(declared?.attributes).toEqual([TENANT_ID]);
    expect(declared?.conditional).toEqual([ERROR_TYPE]);
  });

  it('declares warning_failed as the only error.type of identity.organization.purge_warning, never internal', () => {
    const declared = byName(spans, PURGE_WARNING_SPAN);
    expect(declared?.values, `${PURGE_WARNING_SPAN} declares its span-scoped value sets`).toEqual({
      [ERROR_TYPE]: ['warning_failed'],
    });
    expect(declared?.values?.[ERROR_TYPE] ?? []).not.toContain('internal');
  });

  it('keeps authz_unavailable as the only contract-wide error.type (identity.internal_error), not widened by the span', () => {
    expect(EXPECTED_ATTRIBUTE_VALUES[ERROR_TYPE]).toEqual(['authz_unavailable']);
    expect(contract.IDENTITY_ATTRIBUTE_VALUES[ERROR_TYPE]).toEqual(['authz_unavailable']);
  });

  // 046 task 10a.1 (design D19, Q96): `identity.organization.orphan_marker_check` is the second
  // span with a span-scoped set (`query_failed`; the 10a.1 describe below pins it), so it is
  // excluded here by name (a superseded pin). Every other span still declares none.
  it('no other identity span declares a span-scoped value set', () => {
    const scoped = new Set([PURGE_WARNING_SPAN, 'identity.organization.orphan_marker_check']);
    const others = spans.filter(
      (span) => !scoped.has(span.name) && Object.keys(span.values ?? {}).length > 0,
    );
    expect(others.map((span) => span.name)).toEqual([]);
    expect(
      EXPECTED_SPANS.filter(
        (span) => !scoped.has(span.name) && Object.keys(span.values ?? {}).length > 0,
      ).map((span) => span.name),
    ).toEqual([]);
  });
});

/*
 * Task 10a.1 of openspec/changes/archive/2026-12-21-046-azure-deployment-and-first-release (design D19, Resolved
 * decision Q96, "Observability contract"): "Declare the check's names before the code ...: the
 * span `identity.organization.orphan_marker_check` (conditional `error.type`, value
 * `query_failed`), the counter `tayzu.identity.orphan_marker_checks` with
 * `tayzu.identity.orphan_marker_check.outcome` (`completed`, `failed`) and the event
 * `catalog.security.org_deletion_orphan_marker` (ERROR, `tayzu.tenant.id`) in
 * `packages/auth/src/telemetry/identity-contract.ts`. Verify: the identity contract tests ...
 * cover the three names with their expected fixture, the event is in `SAMPLING_EXEMPT_SIGNALS`,
 * and `pnpm otel-smoke-check` stays green."
 *
 * Design tables ("Observability contract"):
 * - Spans: "`identity.organization.orphan_marker_check` | one per check run, `INTERNAL`, the
 *   identity tracer (D19, Q96) | none | `error.type` (`query_failed`) on failure".
 * - Metrics: "`tayzu.identity.orphan_marker_checks` | Counter, `{run}` |
 *   `tayzu.identity.orphan_marker_check.outcome` (`completed`|`failed`) | Orphan-marker check
 *   runs (D19, Q96)".
 * - Log events: "`catalog.security.org_deletion_orphan_marker` | ERROR | `tayzu.tenant.id` | A
 *   deletion marker the warning job saw has no `catalog.audit.org_deletion_requested` for the
 *   tenant in the last 15 days (D19, Q96); the alert".
 * - D19, "Untrusted response": "no response text, workspace id or token reaches a signal or an
 *   error".
 * - "Sampling exemption": "... with every `auth.security.*`, `catalog.audit.*`,
 *   `catalog.security.*` event and `identity.internal_error`".
 *
 * ## Production symbols expected (`./identity-contract.js`)
 *
 * - `IDENTITY_SPANS` gains, exactly once, `{ name: 'identity.organization.orphan_marker_check',
 *   attributes: [], conditional: ['error.type'], values: { 'error.type': ['query_failed'] } }`
 *   (the span-scoped set of 048 Q39, as for `identity.organization.purge_warning`).
 * - `IDENTITY_METRICS` gains, exactly once, `{ name: 'tayzu.identity.orphan_marker_checks',
 *   attributes: ['tayzu.identity.orphan_marker_check.outcome'] }`.
 * - `IDENTITY_LOG_EVENTS` gains, exactly once, `{ name:
 *   'catalog.security.org_deletion_orphan_marker', severity: 'ERROR', attributes:
 *   ['tayzu.tenant.id'] }`, with no `forms` and no `conditional`.
 * - `IDENTITY_ATTRIBUTE_VALUES` gains `'tayzu.identity.orphan_marker_check.outcome':
 *   ['completed', 'failed']`; its contract-wide `error.type` stays `['authz_unavailable']`.
 *
 * ## Unit and sampling exemption
 *
 * The declaration shapes have no unit or span-kind field (tasks 8.1 and 12.3): the `{run}` unit
 * is the instrument's (`identity-telemetry.ts`'s `METRIC_UNITS`) and `otel-smoke-check` asserts
 * it through its own `IDENTITY_METRIC_UNITS`. The identity contract has no
 * `SAMPLING_EXEMPT_SIGNALS` of its own, and `@tayzu/auth`'s (derived from `contract.ts`'s
 * `LOG_EVENTS`) may hold no `catalog.*` name (the 13.3 case above): an identity event is exempt by
 * being declared in `IDENTITY_LOG_EVENTS` under an exempt prefix, which is how
 * `otel-collector.int.test.ts` selects the names it sends ("Security and audit signals pass
 * unchanged"). That is what the sampling-exemption case below pins.
 *
 * ## Why this fails right now
 *
 * None of the three names or the outcome set is declared (assertion failures). The 043 cases
 * above compare the whole span, metric and log-event lists, every span's conditional attributes
 * and value sets, and every value set with the extended fixture, so they fail for the same reason.
 */
const ORPHAN_CHECK_SPAN = 'identity.organization.orphan_marker_check';
const ORPHAN_CHECKS_COUNTER = 'tayzu.identity.orphan_marker_checks';
const ORPHAN_CHECK_OUTCOME = 'tayzu.identity.orphan_marker_check.outcome';
const ORPHAN_MARKER_EVENT = 'catalog.security.org_deletion_orphan_marker';

describe('the identity contract declares the 046 orphan-marker check names (task 10a.1, D19, Q96)', () => {
  const ERROR_TYPE = 'error.type';
  const contract = identityContract as unknown as {
    IDENTITY_SPANS: readonly Declared[];
    IDENTITY_METRICS: readonly Declared[];
    IDENTITY_LOG_EVENTS: readonly Declared[];
    IDENTITY_ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>>;
  };
  const spans = asDeclared(contract.IDENTITY_SPANS);
  const metrics = asDeclared(contract.IDENTITY_METRICS);
  const events = asDeclared(contract.IDENTITY_LOG_EVENTS);

  it('the fixture states the design rows of the span, the counter and the event', () => {
    const span = EXPECTED_SPANS.find((entry) => entry.name === ORPHAN_CHECK_SPAN);
    expect(span, `fixture has ${ORPHAN_CHECK_SPAN}`).toBeDefined();
    expect(span?.attributes).toEqual([]);
    expect(span?.conditional).toEqual([ERROR_TYPE]);
    expect(span?.values).toEqual({ [ERROR_TYPE]: ['query_failed'] });

    const metric = EXPECTED_METRICS.find((entry) => entry.name === ORPHAN_CHECKS_COUNTER);
    expect(metric, `fixture has ${ORPHAN_CHECKS_COUNTER}`).toBeDefined();
    expect(metric?.attributes).toEqual([ORPHAN_CHECK_OUTCOME]);
    expect(EXPECTED_ATTRIBUTE_VALUES[ORPHAN_CHECK_OUTCOME]).toEqual(['completed', 'failed']);

    const event = EXPECTED_LOG_EVENTS.find((entry) => entry.name === ORPHAN_MARKER_EVENT);
    expect(event, `fixture has ${ORPHAN_MARKER_EVENT}`).toBeDefined();
    expect(event?.severity).toBe('ERROR');
    expect(event?.attributes).toEqual([TENANT_ID]);
    expect(event?.forms).toBeUndefined();
    expect(event?.conditional).toBeUndefined();
  });

  it('declares identity.organization.orphan_marker_check once, with no required attribute and error.type as its only conditional one', () => {
    expect(spans.filter((span) => span.name === ORPHAN_CHECK_SPAN)).toHaveLength(1);
    const declared = byName(spans, ORPHAN_CHECK_SPAN);
    expect(declared, `${ORPHAN_CHECK_SPAN} is declared`).toBeDefined();
    expect(declared?.attributes).toEqual([]);
    expect(declared?.conditional).toEqual([ERROR_TYPE]);
  });

  it('declares query_failed as the only error.type of identity.organization.orphan_marker_check', () => {
    const declared = byName(spans, ORPHAN_CHECK_SPAN);
    expect(declared?.values, `${ORPHAN_CHECK_SPAN} declares its span-scoped value set`).toEqual({
      [ERROR_TYPE]: ['query_failed'],
    });
    expect(declared?.values?.[ERROR_TYPE] ?? []).not.toContain('internal');
    expect(declared?.values?.[ERROR_TYPE] ?? []).not.toContain('warning_failed');
  });

  it('keeps authz_unavailable as the only contract-wide error.type, not widened by query_failed', () => {
    expect(EXPECTED_ATTRIBUTE_VALUES[ERROR_TYPE]).toEqual(['authz_unavailable']);
    expect(contract.IDENTITY_ATTRIBUTE_VALUES[ERROR_TYPE]).toEqual(['authz_unavailable']);
  });

  it('declares tayzu.identity.orphan_marker_checks once, with only its outcome attribute', () => {
    expect(metrics.filter((metric) => metric.name === ORPHAN_CHECKS_COUNTER)).toHaveLength(1);
    const declared = byName(metrics, ORPHAN_CHECKS_COUNTER);
    expect(declared, `${ORPHAN_CHECKS_COUNTER} is declared`).toBeDefined();
    expect(declared?.attributes).toEqual([ORPHAN_CHECK_OUTCOME]);
  });

  it('declares completed and failed as the only outcomes of a check run', () => {
    const values = contract.IDENTITY_ATTRIBUTE_VALUES[ORPHAN_CHECK_OUTCOME];
    expect(values, `${ORPHAN_CHECK_OUTCOME} value set is declared`).toBeDefined();
    expect(sorted(values)).toEqual(['completed', 'failed']);
  });

  it('declares catalog.security.org_deletion_orphan_marker once, at ERROR, with only the tenant id', () => {
    expect(events.filter((event) => event.name === ORPHAN_MARKER_EVENT)).toHaveLength(1);
    const declared = byName(events, ORPHAN_MARKER_EVENT);
    expect(declared, `${ORPHAN_MARKER_EVENT} is declared`).toBeDefined();
    expect(declared?.severity).toBe('ERROR');
    expect(declared?.attributes).toEqual([TENANT_ID]);
    expect(declared?.forms).toBeUndefined();
    expect(declared?.conditional ?? []).toEqual([]);
  });

  it('the orphan-marker event is sampling-exempt: an identity event under the catalog.security prefix', () => {
    expect(ORPHAN_MARKER_EVENT.startsWith('catalog.security.')).toBe(true);
    expect(events.map((event) => event.name)).toContain(ORPHAN_MARKER_EVENT);
  });

  it('carries no response text, workspace id, token, query or other free text on any check signal', () => {
    const event = byName(events, ORPHAN_MARKER_EVENT);
    const keys = [
      ...(byName(spans, ORPHAN_CHECK_SPAN)?.attributes ?? []),
      ...(byName(spans, ORPHAN_CHECK_SPAN)?.conditional ?? []),
      ...(byName(metrics, ORPHAN_CHECKS_COUNTER)?.attributes ?? []),
      ...(event?.attributes ?? []),
      ...Object.values(event?.forms ?? {}).flat(),
      ...(event?.conditional ?? []),
    ];
    expect(sorted(keys)).toEqual(sorted([ERROR_TYPE, ORPHAN_CHECK_OUTCOME, TENANT_ID]));
    for (const key of keys) {
      expect(key).not.toMatch(
        /workspace|token|query\b|kql|response|body|message|stack|exception|url|actor|user/,
      );
    }
  });
});

/*
 * Task 2.9 of openspec/changes/archive/2026-12-22-050-email-provider-migration (design D5, Resolved decisions Q8 and
 * Q9, "Observability contract" -> Metrics): "`tayzu.identity.email.provider_failures` | Counter,
 * `{failure}` | `tayzu.identity.email.template`, `tayzu.identity.email.failure_class`
 * (`timeout`|`connection`|`transient_rejection`|`tls`|`authentication`|`permanent_rejection`|
 * `other`) | One per failed send of the SMTP adapter, for the alerts below". "Declared in
 * `packages/auth/src/telemetry/identity-contract.ts` with the closed values of the new attribute,
 * and in `packages/auth/src/__fixtures__/identity-contract-expected.ts`." "**Forbidden**: the relay
 * host, port, reply code or text, the recipient, the sender, the username and any tenant id."
 *
 * ## Production symbols expected (`./identity-contract.js`)
 *
 * - `IDENTITY_METRICS` gains, exactly once, `{ name: 'tayzu.identity.email.provider_failures',
 *   attributes: ['tayzu.identity.email.template', 'tayzu.identity.email.failure_class'] }`.
 * - `IDENTITY_ATTRIBUTE_VALUES` gains `'tayzu.identity.email.failure_class'` with the seven D5
 *   classes; `tayzu.identity.email.template` is unchanged.
 *
 * The declaration shape has no unit field (tasks 8.1 and 12.3 of 048): the `{failure}` unit is
 * the instrument's (`identity-telemetry.ts`'s `METRIC_UNITS`) and `otel-smoke-check` asserts it.
 *
 * ## Why this fails right now
 *
 * Neither the counter nor the value set is declared (assertion failures). The 043 cases above
 * compare the whole metric list and every value set with the extended fixture, so they fail for
 * the same reason.
 */
const PROVIDER_FAILURES = 'tayzu.identity.email.provider_failures';
const EMAIL_TEMPLATE = 'tayzu.identity.email.template';
const FAILURE_CLASS = 'tayzu.identity.email.failure_class';
const FAILURE_CLASSES_050 = [
  'timeout',
  'connection',
  'transient_rejection',
  'tls',
  'authentication',
  'permanent_rejection',
  'other',
];

describe('the identity contract declares the 050 provider failure counter (task 2.9, D5, Q9)', () => {
  const contract = identityContract as unknown as {
    IDENTITY_METRICS: readonly Declared[];
    IDENTITY_ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>>;
  };
  const metrics = asDeclared(contract.IDENTITY_METRICS);

  it('declares the provider failure counter with its closed classes', () => {
    const expected = EXPECTED_METRICS.find((metric) => metric.name === PROVIDER_FAILURES);
    expect(expected, `fixture has ${PROVIDER_FAILURES}`).toBeDefined();
    expect(sorted(expected?.attributes)).toEqual(sorted([EMAIL_TEMPLATE, FAILURE_CLASS]));
    expect(FAILURE_CLASSES_050).toHaveLength(7);
    expect(sorted(EXPECTED_ATTRIBUTE_VALUES[FAILURE_CLASS])).toEqual(sorted(FAILURE_CLASSES_050));

    expect(metrics.filter((metric) => metric.name === PROVIDER_FAILURES)).toHaveLength(1);
    const declared = byName(metrics, PROVIDER_FAILURES);
    expect(declared, `${PROVIDER_FAILURES} is declared`).toBeDefined();
    expect(sorted(declared?.attributes)).toEqual(sorted([EMAIL_TEMPLATE, FAILURE_CLASS]));

    const values = contract.IDENTITY_ATTRIBUTE_VALUES[FAILURE_CLASS];
    expect(values, `${FAILURE_CLASS} value set is declared`).toBeDefined();
    expect(values).toHaveLength(7);
    expect(sorted(values)).toEqual(sorted(FAILURE_CLASSES_050));
    expect(sorted(contract.IDENTITY_ATTRIBUTE_VALUES[EMAIL_TEMPLATE])).toEqual(
      sorted(EXPECTED_ATTRIBUTE_VALUES[EMAIL_TEMPLATE]),
    );

    for (const key of declared?.attributes ?? []) {
      expect(key).not.toMatch(
        /tenant|host|port|reply|response|recipient|sender|username|address|message|actor/,
      );
    }
  });
});

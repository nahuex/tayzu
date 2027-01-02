/**
 * The identity change's telemetry contract as design.md's "Observability
 * contract" tables state it (043, task 15.1; extended by 044 task 12.1,
 * 045 task 9.1, 003 tasks 3.9 and 3.11, 048 tasks 8.1, 10.1, 12.3 and 12.8 (Q39) and 046 task
 * 10a.1 (Q96)), written out once so that
 * `telemetry/identity-contract.test.ts` and `apps/api`'s
 * `otel-smoke-check.int.test.ts` assert the same thing. It is the spec side of
 * the comparison: nothing here is derived from `identity-contract.ts`.
 *
 * `catalog.security.authz_denied` and `tayzu.authz.decisions` are reused from
 * 001 / 002 and are not part of the identity module.
 */
const TENANT = 'tayzu.tenant.id';
const ACTOR_ID = 'tayzu.actor.id';
const ACTOR_TYPE = 'tayzu.actor.type';
const OPERATOR_ID = 'tayzu.identity.operator.id';
const USER_ID = 'tayzu.identity.user.id';
const INVITATION_ID = 'tayzu.identity.invitation.id';
const SERVICE_ACCOUNT_ID = 'tayzu.identity.service_account.id';

export interface ExpectedSpan {
  readonly name: string;
  readonly attributes: readonly string[];
  /** Attributes that a span may omit (set only once a step has run). */
  readonly conditional?: readonly string[];
  /**
   * The closed value set of an attribute on this span only (048 Q39), for a key whose
   * contract-wide set in `EXPECTED_ATTRIBUTE_VALUES` belongs to another signal: `error.type` is
   * `authz_unavailable` on `identity.internal_error`, `warning_failed` on
   * `identity.organization.purge_warning` and `query_failed` on
   * `identity.organization.orphan_marker_check` (046 D19), so no set may absorb another.
   */
  readonly values?: Readonly<Record<string, readonly string[]>>;
}

export interface ExpectedMetric {
  readonly name: string;
  readonly attributes: readonly string[];
}

export interface ExpectedLogEvent {
  readonly name: string;
  // 048 design D11: `identity.internal_error` is the first ERROR event of the identity contract.
  readonly severity: 'INFO' | 'WARN' | 'ERROR';
  /** Required attributes, for an event that has a single form. */
  readonly attributes?: readonly string[];
  /** Required attributes per form, for an event that has several. */
  readonly forms?: Readonly<Record<string, readonly string[]>>;
  /** Attributes that a form may omit (declared, but absent in some writes). */
  readonly conditional?: readonly string[];
}

export const EXPECTED_SPANS: readonly ExpectedSpan[] = [
  {
    name: 'identity.invitation.create',
    attributes: [INVITATION_ID, 'tayzu.identity.invitation.role'],
  },
  { name: 'identity.invitation.accept', attributes: [INVITATION_ID] },
  {
    name: 'identity.invitation.cancel',
    attributes: [INVITATION_ID, 'tayzu.identity.invitation.reason'],
  },
  { name: 'identity.invitation.resend', attributes: [INVITATION_ID] },
  {
    name: 'identity.user.set_status',
    attributes: ['tayzu.identity.user.status.from', 'tayzu.identity.user.status.to'],
  },
  { name: 'identity.service_account.create', attributes: [SERVICE_ACCOUNT_ID] },
  { name: 'identity.service_account.delete', attributes: [SERVICE_ACCOUNT_ID] },
  { name: 'identity.credential.list', attributes: ['tayzu.identity.credential.count'] },
  { name: 'identity.credential.create', attributes: ['tayzu.identity.credential.kind'] },
  { name: 'identity.credential.rotate', attributes: ['tayzu.identity.credential.kind'] },
  { name: 'identity.credential.revoke', attributes: ['tayzu.identity.credential.kind'] },
  {
    name: 'identity.user.reconcile',
    attributes: [
      TENANT,
      OPERATOR_ID,
      'tayzu.identity.reconcile.created',
      'tayzu.identity.reconcile.orphans',
    ],
  },
  // 044 (design D15). The confirm span sets `reset.mfa` only once the factor step has run.
  { name: 'identity.password_reset.request', attributes: [] },
  {
    name: 'identity.password_reset.confirm',
    attributes: [],
    conditional: ['tayzu.identity.reset.mfa'],
  },
  { name: 'identity.mfa.reset', attributes: ['tayzu.identity.mfa_reset.path'] },
  // 045 (design "Observability contract", Spans). The purge span is one per tenant and step, and
  // carries the tenant as a required attribute (VCDM pre-assessment G4).
  { name: 'identity.organization.delete', attributes: [TENANT] },
  { name: 'identity.organization.cancel_deletion', attributes: [TENANT, OPERATOR_ID] },
  {
    name: 'identity.organization.purge',
    attributes: [
      TENANT,
      'tayzu.identity.org_deletion.step',
      'tayzu.identity.org_deletion.entities_removed',
    ],
  },
  // 003 (design D8 and "Observability contract", Spans): `GET /v1/me`. The tenant is set only
  // when the session has an active organization.
  {
    name: 'identity.session.me',
    attributes: ['tayzu.identity.session.gate'],
    conditional: [TENANT],
  },
  // 048 (design D14 and "Observability contract", Spans): the pre-purge warning job, `INTERNAL`,
  // one span per claimed marker, with the tenant required. Q39: a failed warning (the provider
  // refused an administrator, or the administrator lookup failed) is an expected, handled error,
  // so `error.type` is its only conditional attribute and `warning_failed` its only value on this
  // span (`internal` stays for unexpected throws, which `001`'s rule covers).
  {
    name: 'identity.organization.purge_warning',
    attributes: [TENANT],
    conditional: ['error.type'],
    values: { 'error.type': ['warning_failed'] },
  },
  // 046 (design D19, Q96, and "Observability contract", Spans): the daily orphan-marker check,
  // one span per check run, `INTERNAL`, on the identity tracer. No required attribute (a run
  // covers every tenant); `error.type` only on failure, and `query_failed` its only value on this
  // span.
  {
    name: 'identity.organization.orphan_marker_check',
    attributes: [],
    conditional: ['error.type'],
    values: { 'error.type': ['query_failed'] },
  },
];

export const EXPECTED_METRICS: readonly ExpectedMetric[] = [
  {
    name: 'tayzu.identity.invitations',
    attributes: [TENANT, 'tayzu.identity.invitation.mutation'],
  },
  {
    name: 'tayzu.identity.user_status_changes',
    attributes: [TENANT, 'tayzu.identity.user.status.to', ACTOR_TYPE],
  },
  {
    name: 'tayzu.identity.service_accounts',
    attributes: [TENANT, 'tayzu.identity.service_account.mutation'],
  },
  {
    name: 'tayzu.identity.credential_mutations',
    attributes: [TENANT, 'tayzu.identity.credential.kind', 'tayzu.identity.credential.mutation'],
  },
  {
    name: 'tayzu.identity.principal_rejections',
    attributes: ['tayzu.identity.rejection.reason', ACTOR_TYPE],
  },
  // 044 (design D15).
  {
    name: 'tayzu.identity.password_reset_requests',
    attributes: ['tayzu.identity.reset.request_outcome'],
  },
  {
    name: 'tayzu.identity.password_reset_confirms',
    attributes: ['tayzu.identity.reset.confirm_outcome'],
  },
  { name: 'tayzu.identity.mfa_resets', attributes: [TENANT, 'tayzu.identity.mfa_reset.path'] },
  {
    name: 'tayzu.identity.recovery_emails',
    attributes: ['tayzu.identity.email.template', 'tayzu.identity.email.outcome'],
  },
  // 045 (design "Observability contract", Metrics: "Counter, `{deletion}`").
  {
    name: 'tayzu.identity.org_deletions',
    attributes: ['tayzu.identity.org_deletion.outcome'],
  },
  // 048 (design D9, Q10, "Observability contract", Metrics: "Counter, `{report}`"): browser CSP
  // violation reports, counted by their mapped directive only. No tenant: the route reads no
  // session.
  {
    name: 'tayzu.web.csp_violations',
    attributes: ['tayzu.web.csp.directive'],
  },
  // 048 (design D14, "Observability contract", Metrics: "Counter, `{marker}`"): pre-purge
  // warnings handed to the notice dispatcher or failed, by outcome only. No tenant, recipient or
  // provider error.
  {
    name: 'tayzu.identity.org_deletion_warnings',
    attributes: ['tayzu.identity.org_deletion_warning.outcome'],
  },
  // 046 (design D19, Q96, "Observability contract", Metrics: "Counter, `{run}`"): orphan-marker
  // check runs, by outcome only. No tenant, workspace id or query text.
  {
    name: 'tayzu.identity.orphan_marker_checks',
    attributes: ['tayzu.identity.orphan_marker_check.outcome'],
  },
  // 050 (design D5, Q8, Q9, "Observability contract", Metrics: "Counter, `{failure}`"): one per
  // failed send of the SMTP adapter, by template and closed failure class only. No relay host,
  // port, reply code or text, recipient, sender, username or tenant id.
  {
    name: 'tayzu.identity.email.provider_failures',
    attributes: ['tayzu.identity.email.template', 'tayzu.identity.email.failure_class'],
  },
  // 015 (design D2, T1, "Observability contract": "Counter, `{failure}`, by kind"): one per record of
  // `audit_event` that was not written after its change. No email, name or error.
  { name: 'tayzu.audit.write_failures', attributes: [TENANT, 'tayzu.audit.kind'] },
];

const STATUS_TAIL = [
  'tayzu.identity.user.status.to',
  'tayzu.identity.user.status.event',
  'tayzu.identity.user.account_kind',
] as const;

export const EXPECTED_LOG_EVENTS: readonly ExpectedLogEvent[] = [
  // 015 (design T1): the record of a change that was not written.
  {
    name: 'catalog.audit.write_failed',
    severity: 'ERROR',
    attributes: [TENANT, 'tayzu.audit.kind'],
  },
  {
    name: 'catalog.audit.invitation_created',
    severity: 'INFO',
    attributes: [TENANT, ACTOR_TYPE, ACTOR_ID, INVITATION_ID, 'tayzu.identity.invitation.role'],
  },
  {
    name: 'catalog.audit.invitation_accepted',
    severity: 'INFO',
    attributes: [
      TENANT,
      ACTOR_TYPE,
      ACTOR_ID,
      INVITATION_ID,
      'tayzu.identity.invitation.role',
      USER_ID,
      'tayzu.identity.invitation.path',
    ],
  },
  {
    name: 'catalog.audit.invitation_cancelled',
    severity: 'INFO',
    attributes: [TENANT, ACTOR_ID, INVITATION_ID, 'tayzu.identity.invitation.reason'],
  },
  {
    name: 'catalog.audit.invitation_resent',
    severity: 'INFO',
    attributes: [TENANT, ACTOR_TYPE, ACTOR_ID, INVITATION_ID],
  },
  {
    name: 'catalog.audit.user_created',
    severity: 'INFO',
    forms: {
      admin: [TENANT, ACTOR_ID, USER_ID, 'tayzu.identity.user.role', 'tayzu.identity.user.source'],
      bootstrap: [
        TENANT,
        OPERATOR_ID,
        USER_ID,
        'tayzu.identity.user.role',
        'tayzu.identity.user.source',
      ],
    },
  },
  {
    // Forms are the principal / subject variants of Q116, Q117 and Q126:
    // `actor` is the admin of a write, the user of a first sign-in or the invitee
    // of an acceptance; `operator` is the reconcile and the bootstrap; `ban_hook`
    // has no principal; `service_account` carries the `svc-…` id in place of the
    // user id; `invitation` is the `created_invited` write (an invited email may
    // have no Better Auth user yet). `status.from` is absent for a created row.
    name: 'catalog.audit.user_status_changed',
    severity: 'INFO',
    forms: {
      actor: [TENANT, ACTOR_ID, USER_ID, ...STATUS_TAIL],
      operator: [TENANT, OPERATOR_ID, USER_ID, ...STATUS_TAIL],
      ban_hook: [TENANT, USER_ID, ...STATUS_TAIL],
      service_account: [TENANT, ACTOR_ID, SERVICE_ACCOUNT_ID, ...STATUS_TAIL],
      invitation: [TENANT, ACTOR_ID, INVITATION_ID, ...STATUS_TAIL],
    },
    conditional: ['tayzu.identity.user.status.from'],
  },
  {
    name: 'catalog.audit.service_account_created',
    severity: 'INFO',
    attributes: [TENANT, ACTOR_ID, SERVICE_ACCOUNT_ID],
  },
  {
    name: 'catalog.audit.service_account_deleted',
    severity: 'INFO',
    attributes: [TENANT, ACTOR_ID, SERVICE_ACCOUNT_ID],
  },
  {
    name: 'catalog.audit.credential_created',
    severity: 'INFO',
    attributes: [
      TENANT,
      ACTOR_ID,
      'tayzu.identity.credential.id',
      'tayzu.identity.credential.kind',
    ],
  },
  {
    name: 'catalog.audit.credential_rotated',
    severity: 'INFO',
    attributes: [
      TENANT,
      ACTOR_ID,
      'tayzu.identity.credential.old_id',
      'tayzu.identity.credential.new_id',
    ],
  },
  {
    name: 'catalog.security.invitation_acceptance_denied',
    severity: 'WARN',
    attributes: [INVITATION_ID, 'tayzu.identity.invitation.denial_reason'],
  },
  {
    name: 'catalog.security.invitation_rate_limited',
    severity: 'WARN',
    attributes: [TENANT, 'tayzu.identity.invitation.limit_scope'],
  },
  {
    name: 'catalog.security.self_status_change_denied',
    severity: 'WARN',
    attributes: [TENANT, ACTOR_ID],
  },
  {
    name: 'catalog.security.principal_rejected',
    severity: 'WARN',
    attributes: ['tayzu.identity.rejection.reason', ACTOR_TYPE],
  },
  {
    name: 'catalog.security.credential_revoked',
    severity: 'WARN',
    attributes: [TENANT, ACTOR_ID, 'tayzu.identity.credential.id'],
  },
  {
    name: 'catalog.security.credential_rotation_incomplete',
    severity: 'WARN',
    attributes: [
      TENANT,
      ACTOR_ID,
      'tayzu.identity.credential.old_id',
      'tayzu.identity.credential.new_id',
    ],
  },
  {
    name: 'catalog.security.admin_notice_failed',
    severity: 'WARN',
    attributes: [TENANT],
  },
  {
    name: 'catalog.audit.users_reconciled',
    severity: 'INFO',
    attributes: [
      TENANT,
      OPERATOR_ID,
      'tayzu.identity.reconcile.created',
      'tayzu.identity.reconcile.orphans',
    ],
  },
  {
    name: 'catalog.security.notice_suppressed',
    severity: 'WARN',
    attributes: [
      TENANT,
      'tayzu.identity.notice.template',
      'tayzu.identity.notice.suppression',
      'tayzu.identity.notice.dropped',
    ],
  },
  {
    name: 'catalog.security.email_recipient_blocked',
    severity: 'WARN',
    attributes: ['tayzu.identity.email.template'],
  },
  {
    name: 'catalog.security.banned_sign_in_attempt',
    severity: 'WARN',
    attributes: [USER_ID, 'tayzu.identity.sign_in.channel'],
  },
  {
    name: 'catalog.security.email_tenant_blocked',
    severity: 'WARN',
    attributes: [TENANT, 'tayzu.identity.email.template'],
  },
  {
    name: 'catalog.security.sso_link_shed',
    severity: 'WARN',
    attributes: [TENANT, USER_ID, 'tayzu.identity.sso_link.path'],
  },
  {
    name: 'catalog.security.sso_link_marker_failed',
    severity: 'WARN',
    attributes: [USER_ID],
  },
  {
    name: 'catalog.security.invitation_accept_compensation_failed',
    severity: 'WARN',
    attributes: [INVITATION_ID],
  },
  {
    name: 'catalog.security.accepting_session_revocation_failed',
    severity: 'WARN',
    attributes: [TENANT, INVITATION_ID, USER_ID],
  },
  {
    name: 'catalog.security.identity_conflict_refused',
    severity: 'WARN',
    attributes: [TENANT, ACTOR_ID, 'tayzu.identity.conflict.reason', USER_ID],
  },
  // 044 (design D15).
  {
    name: 'catalog.audit.password_reset_requested',
    severity: 'INFO',
    attributes: [USER_ID],
  },
  {
    name: 'catalog.audit.password_reset_completed',
    severity: 'INFO',
    attributes: [USER_ID, 'tayzu.identity.reset.mfa', 'tayzu.identity.sessions.revoked'],
  },
  {
    name: 'catalog.audit.mfa_reset',
    severity: 'INFO',
    forms: {
      admin: [
        TENANT,
        ACTOR_ID,
        USER_ID,
        'tayzu.identity.mfa_reset.reason',
        'tayzu.identity.sessions.revoked',
      ],
      operator: [
        TENANT,
        OPERATOR_ID,
        'tayzu.identity.approver.id',
        USER_ID,
        'tayzu.identity.sessions.revoked',
      ],
    },
  },
  {
    name: 'catalog.security.password_reset_denied',
    severity: 'WARN',
    attributes: ['tayzu.identity.reset.denial_reason'],
    conditional: [USER_ID],
  },
  {
    name: 'catalog.security.recovery_email_suppressed',
    severity: 'WARN',
    attributes: ['tayzu.identity.email.template', 'tayzu.identity.recovery.suppression'],
    conditional: [USER_ID],
  },
  {
    name: 'catalog.security.self_mfa_reset_denied',
    severity: 'WARN',
    attributes: [TENANT, ACTOR_ID],
  },
  // 045 (design "Observability contract", Log events). `tayzu.actor.id` is the admin who acted.
  {
    name: 'catalog.audit.org_deletion_requested',
    severity: 'INFO',
    attributes: [TENANT, ACTOR_ID],
  },
  {
    name: 'catalog.audit.org_deletion_cancelled',
    severity: 'INFO',
    attributes: [TENANT, OPERATOR_ID],
  },
  {
    name: 'catalog.audit.org_deletion_completed',
    severity: 'INFO',
    attributes: [TENANT, 'tayzu.identity.org_deletion.entities_removed'],
  },
  {
    name: 'catalog.security.org_deletion_notice_failed',
    severity: 'WARN',
    attributes: [TENANT],
  },
  {
    name: 'catalog.security.org_deletion_failed',
    severity: 'WARN',
    attributes: [TENANT, 'tayzu.identity.org_deletion.step'],
  },
  {
    name: 'catalog.security.org_deletion_repeated',
    severity: 'WARN',
    attributes: [TENANT, ACTOR_ID],
  },
  {
    // The tenant is present only when its id passed the shape check, so absent for
    // `invalid_tenant`.
    name: 'catalog.security.org_deletion_cancel_refused',
    severity: 'WARN',
    attributes: [OPERATOR_ID, 'tayzu.identity.org_deletion.cancel_refusal'],
    conditional: [TENANT],
  },
  // 048 (design D11, Q16 and Q28, "Observability contract", Log events): an authorization-engine
  // error in an identity operation, which still fails closed. `tayzu.catalog.operation` is the
  // procedure name; no tenant, actor or engine message. Sampling-exempt (046 alerts on it).
  {
    name: 'identity.internal_error',
    severity: 'ERROR',
    attributes: ['tayzu.catalog.operation', 'error.type'],
  },
  // 048 (design D14 and "Observability contract", Log events): the warning job claimed a pending
  // marker (`046` joins it against `catalog.audit.org_deletion_requested`), and the warning could
  // not be handed to the provider. The tenant id only; sampling-exempt like every event here.
  {
    name: 'catalog.audit.org_deletion_marker_seen',
    severity: 'INFO',
    attributes: [TENANT],
  },
  {
    name: 'catalog.security.org_deletion_warning_failed',
    severity: 'WARN',
    attributes: [TENANT],
  },
  // 046 (design D19, Q96, and "Observability contract", Log events): a deletion marker the warning
  // job saw has no `catalog.audit.org_deletion_requested` for the tenant in the last 15 days; one
  // per orphan tenant, the Sev 1 alert's signal. The tenant id only; sampling-exempt under the
  // `catalog.security.` prefix like every event here.
  {
    name: 'catalog.security.org_deletion_orphan_marker',
    severity: 'ERROR',
    attributes: [TENANT],
  },
];

/**
 * The closed value set of each bounded attribute (design tables), plus the
 * constants and the one value this change adds to `002`'s revocation reason.
 */
export const EXPECTED_ATTRIBUTE_VALUES: Readonly<Record<string, readonly string[]>> = {
  'tayzu.identity.invitation.role': ['member', 'admin'],
  'tayzu.identity.invitation.path': ['new_account', 'existing_account'],
  // The constant that stands for an id failing its shape or length check (D4).
  'tayzu.identity.invitation.id': ['invalid'],
  'tayzu.identity.invitation.reason': [
    'admin_cancel',
    're_invite',
    'user_disabled',
    'inviter_disabled',
    'user_created',
    // 045: the cancellation by phase 1 of org deletion.
    'org_deletion',
  ],
  'tayzu.identity.invitation.mutation': [
    'created',
    'accepted',
    'rejected',
    'cancelled',
    'expired',
    'rate_limited',
  ],
  'tayzu.identity.invitation.denial_reason': [
    'malformed_request',
    'expired',
    'cancelled',
    'rejected',
    'already_accepted',
    'token_mismatch',
    'disabled_user',
    'not_found',
    'session_required',
    'email_mismatch',
    'account_conflict',
    'csrf_rejected',
    'origin_rejected',
    'inviter_not_active_admin',
    'member_limit',
    'consume_conflict',
    // 045 design D4: the invitation's tenant has a pending deletion.
    'tenant_pending_deletion',
  ],
  'tayzu.identity.invitation.limit_scope': ['tenant', 'recipient', 'global'],
  'tayzu.identity.service_account.mutation': ['created', 'disabled', 'enabled', 'deleted'],
  'tayzu.identity.credential.kind': ['service_account', 'integration', 'agent'],
  'tayzu.identity.credential.mutation': ['created', 'rotated', 'revoked'],
  'tayzu.identity.rejection.reason': [
    'user_disabled',
    'user_banned',
    'service_account_disabled',
    'service_account_missing',
    'user_missing',
    // 045 design D4 (the counter `tayzu.identity.principal_rejections` gains it too).
    'tenant_pending_deletion',
  ],
  'tayzu.identity.user.role': ['member', 'admin'],
  'tayzu.identity.user.source': ['admin', 'bootstrap'],
  'tayzu.identity.user.status.event': [
    'created_staged',
    'created_invited',
    'created_active',
    'invitation_accepted',
    'first_sign_in',
    'admin_disable',
    'admin_enable',
  ],
  // 045 appends `org_deletion` (the `OrgDeletionNotice`); 048 design D14 appends
  // `org_deletion_warning` (the `OrgPurgeWarningNotice`).
  'tayzu.identity.notice.template': ['admin_accepted', 'org_deletion', 'org_deletion_warning'],
  'tayzu.identity.notice.suppression': ['global', 'tenant', 'recipient', 'truncated'],
  'tayzu.identity.email.template': [
    'invitation',
    'admin_accepted',
    'password_reset',
    'password_changed',
    'mfa_changed',
    'mfa_reset',
    'account_created',
    // 045: the eighth template, appended after 044's five.
    'org_deletion',
    // 048 design D14: the ninth template, the pre-purge warning.
    'org_deletion_warning',
  ],
  'tayzu.identity.reset.mfa': ['not_enrolled', 'totp', 'backup_code'],
  'tayzu.identity.reset.request_outcome': ['issued', 'ineligible', 'suppressed'],
  'tayzu.identity.reset.confirm_outcome': [
    'completed',
    'rejected',
    'factor_required',
    'policy_refused',
    'breach_check_unavailable',
  ],
  'tayzu.identity.reset.denial_reason': [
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
  ],
  'tayzu.identity.recovery.suppression': [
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
    // 044 Resolved decision Q35 (design D4 "Dependency failures", D15).
    'dependency_failure',
  ],
  'tayzu.identity.mfa_reset.path': ['admin', 'operator'],
  'tayzu.identity.mfa_reset.reason': [
    'lost_both_factors',
    'device_replaced',
    'suspected_compromise',
    'identity_verified_request',
  ],
  'tayzu.identity.email.outcome': ['sent', 'suppressed', 'failed'],
  'tayzu.identity.sign_in.channel': ['local', 'sso'],
  'tayzu.identity.sso_link.path': ['acceptance', 'membership_hook', 'reconcile'],
  'tayzu.identity.conflict.reason': [
    'account_exists',
    'target_in_other_tenant',
    'sub_already_linked',
    'target_is_admin_or_owner',
    'no_enrolled_factor',
  ],
  // The value this change adds to 002's `auth.security.session_revoked` reason.
  'tayzu.auth.revocation.reason': ['sso_link_shed', 'password_reset', 'mfa_reset'],
  // 045 (design "Observability contract").
  'tayzu.identity.org_deletion.outcome': ['requested', 'completed', 'failed', 'cancelled'],
  'tayzu.identity.org_deletion.step': ['catalog', 'auth'],
  // One value per refusal of design D3.
  'tayzu.identity.org_deletion.cancel_refusal': [
    'invalid_tenant',
    'no_pending_marker',
    'purge_begun',
    'purge_date_passed',
  ],
  // 003 (design "Observability contract", Spans): the gate of `GET /v1/me`, and
  // `unauthenticated` for its uniform `401`.
  'tayzu.identity.session.gate': [
    'none',
    'password_change_required',
    'password_expired',
    'mfa_enrolment_required',
    'unauthenticated',
  ],
  // 003 task 3.11 (design D11 and "Observability contract" -> Log events, Q27 B2): the value
  // 003 starts emitting on 002's `auth.security.step_up_succeeded`, recorded like the
  // `session_revoked` reason above.
  'tayzu.auth.method': ['visma_connect'],
  // 003 task 3.11 (Q29): the reason of 002's contract's new `auth.security.reauthorization_failed`
  // (declared in `telemetry/contract.ts`, where every `auth.security.*` event lives).
  // 048 design D6 / Q7: `session_mismatch` (the callback arrives without the session that
  // started the re-authorization), the same set as `contract.ts`'s `ATTRIBUTE_VALUES`.
  'tayzu.auth.reauthorization.reason': ['invalid_state', 'exchange_failed', 'session_mismatch'],
  // 048 design D9 (Q10) and "Observability contract", Metrics: the 14 directive names of
  // `CSP_DIRECTIVES` (`script-src-elem`/`-attr` count as `script-src`, `style-src-elem`/`-attr`
  // as `style-src`), plus `other` for anything else.
  'tayzu.web.csp.directive': [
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
  ],
  // 048 design D11 and "Observability contract", Log events: the only `error.type` of
  // `identity.internal_error`. The span-scoped `warning_failed` of
  // `identity.organization.purge_warning` (Q39) is in that span's `values`, not here.
  'error.type': ['authz_unavailable'],
  // 048 design D14 and "Observability contract", Metrics: the outcome of one pre-purge warning.
  'tayzu.identity.org_deletion_warning.outcome': ['dispatched', 'failed'],
  // 046 design D19 and "Observability contract", Metrics: the outcome of one orphan-marker check
  // run. The span-scoped `query_failed` of `identity.organization.orphan_marker_check` is in that
  // span's `values`, not under `error.type` here.
  'tayzu.identity.orphan_marker_check.outcome': ['completed', 'failed'],
  // 050 design D5 (Q8) and "Observability contract", Metrics: the seven closed failure classes of
  // `tayzu.identity.email.provider_failures`.
  'tayzu.identity.email.failure_class': [
    'timeout',
    'connection',
    'transient_rejection',
    'tls',
    'authentication',
    'permanent_rejection',
    'other',
  ],
  // 015 design D2: the kinds whose record is written right after the change.
  'tayzu.audit.kind': ['credential', 'invitation', 'second_factor', 'sso_account'],
};

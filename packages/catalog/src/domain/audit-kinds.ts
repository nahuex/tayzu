/** What the audit log tells of (015 design D2, Q15). Browser-safe: the contract has it. */

/** People and teams are kinds of their own, although they are stored as entities. */
export const AUDIT_KINDS = [
  'blueprint',
  'entity',
  'person',
  'team',
  'blueprint_permissions',
  'layout',
  'saved_view',
  'appearance',
  'scorecard',
  'scorecard_group',
  'rule_exception',
  'workflow',
  'workflow_secret',
  'workflow_signing_key',
  'integration',
  'invitation',
  'credential',
  'sso_account',
  'second_factor',
  'organization',
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

export const AUDIT_ACTIONS = ['created', 'updated', 'deleted'] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/**
 * The closed `tayzu.identity.email.template` value of each template kind (`043` design D5,
 * `050` design D5), shared by the allowlist refusal event and the SMTP failure counter.
 */
import type { EmailTemplate } from './sender.js';

const TEMPLATE_NAMES: Readonly<Record<EmailTemplate['kind'], string>> = {
  InvitationEmail: 'invitation',
  AdminAcceptedNotice: 'admin_accepted',
  PasswordResetEmail: 'password_reset',
  PasswordChangedNotice: 'password_changed',
  MfaChangedNotice: 'mfa_changed',
  MfaResetNotice: 'mfa_reset',
  AccountCreatedNotice: 'account_created',
  OrgDeletionNotice: 'org_deletion',
  OrgPurgeWarningNotice: 'org_deletion_warning',
};

export function emailTemplateName(kind: EmailTemplate['kind']): string {
  return TEMPLATE_NAMES[kind];
}

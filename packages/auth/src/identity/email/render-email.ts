/**
 * The one dispatch from an `EmailTemplate` to its fixed render function (`050` design D1),
 * shared by every adapter so that each provider sends the same subject, text and HTML.
 */
import { renderAdminAcceptedNotice } from './admin-accepted-notice-template.js';
import { renderInvitationEmail } from './invitation-email-template.js';
import type { RenderedEmail } from './invitation-email-template.js';
import { renderOrgDeletionNotice } from './org-deletion-notice-template.js';
import { renderOrgPurgeWarningNotice } from './org-purge-warning-notice-template.js';
import { renderPasswordResetEmail } from './password-reset-email-template.js';
import {
  renderAccountCreatedNotice,
  renderMfaChangedNotice,
  renderMfaResetNotice,
  renderPasswordChangedNotice,
} from './recovery-notice-templates.js';
import type { EmailTemplate } from './sender.js';

export function renderEmail(template: EmailTemplate): RenderedEmail {
  switch (template.kind) {
    case 'InvitationEmail':
      return renderInvitationEmail(template);
    case 'AdminAcceptedNotice':
      return renderAdminAcceptedNotice(template);
    case 'PasswordResetEmail':
      return renderPasswordResetEmail(template);
    case 'PasswordChangedNotice':
      return renderPasswordChangedNotice(template);
    case 'MfaChangedNotice':
      return renderMfaChangedNotice(template);
    case 'MfaResetNotice':
      return renderMfaResetNotice(template);
    case 'AccountCreatedNotice':
      return renderAccountCreatedNotice(template);
    case 'OrgDeletionNotice':
      return renderOrgDeletionNotice(template);
    case 'OrgPurgeWarningNotice':
      return renderOrgPurgeWarningNotice(template);
  }
}

/**
 * The fixed pre-purge warning (`048` design D14), sent 24 to 48 hours before the purge. Only
 * the purge date is interpolated: no link, no address, no organization, actor or tenant free
 * text. It is its own template, distinct from `045`'s deletion notice.
 */
import { escapeHtml } from './invitation-email-template.js';
import type { RenderedEmail } from './invitation-email-template.js';
import type { EmailTemplate } from './sender.js';

type OrgPurgeWarningTemplate = Extract<EmailTemplate, { kind: 'OrgPurgeWarningNotice' }>;

/** Fixed, and never carries the purge date. */
const SUBJECT = 'Your Tayzu organization will be permanently deleted soon';

const OPENING = 'Your Tayzu organization is scheduled for permanent deletion.';
const CLOSING =
  'To stop the deletion, an administrator of your organization should contact the platform operator before that date.';

/** Renders the warning; reads only `purgeDate` from the template. */
export function renderOrgPurgeWarningNotice(template: OrgPurgeWarningTemplate): RenderedEmail {
  const purgeDate = template.purgeDate;
  const purgeLine = (date: string): string =>
    `The organization and its data will be permanently deleted on ${date}.`;

  const html =
    '<!doctype html><html><body>' +
    `<p>${OPENING}</p>` +
    `<p>${purgeLine(escapeHtml(purgeDate))}</p>` +
    `<p>${CLOSING}</p>` +
    '</body></html>';

  const text = [OPENING, purgeLine(purgeDate), CLOSING, ''].join('\n');

  return { subject: SUBJECT, html, text };
}

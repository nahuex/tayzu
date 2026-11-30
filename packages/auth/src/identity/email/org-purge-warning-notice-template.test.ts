import { describe, expect, it } from 'vitest';

import { renderOrgDeletionNotice } from './org-deletion-notice-template.js';
import { renderOrgPurgeWarningNotice } from './org-purge-warning-notice-template.js';
import type { EmailTemplate } from './sender.js';

/**
 * `048` task 12.4 (design D14): the fixed pre-purge warning, the ninth kind of the closed
 * `EmailTemplate` union. A fixed subject and body state that the organization will be
 * permanently deleted on the purge date and that an administrator should contact the
 * platform operator to stop it, with only the date interpolated, no link and no free text.
 * Scenario "The warning carries no free text" of
 * `specs/org-deletion-and-data-retention/spec.md`:
 *
 * - GIVEN an organization named `<b>Pay now</b>` and an admin with a markup-bearing name
 * - WHEN the warning is sent
 * - THEN neither string appears, the warning has no link, and its only variable is the
 *   purge date
 *
 * The purge date is the string the job hands over, interpolated as given, like `045`'s
 * `OrgDeletionNotice` (an ISO timestamp from `purge_after`), and HTML-escaped in the HTML
 * body by the same rule.
 *
 * ## Production symbols expected
 *
 * `sender.ts`: `EmailTemplate` gains `{ kind: 'OrgPurgeWarningNotice'; purgeDate: string }`.
 * `org-purge-warning-notice-template.ts`: `renderOrgPurgeWarningNotice(template)` returns a
 * `RenderedEmail` with a fixed subject and a fixed body into which only `purgeDate` is
 * interpolated.
 */

type OrgPurgeWarningTemplate = Extract<EmailTemplate, { kind: 'OrgPurgeWarningNotice' }>;
type Rendered = { subject: string; html: string; text: string };

/** The form `045`'s request path hands over: `new Date(purge_after).toISOString()`. */
const PURGE_DATE = new Date(Date.UTC(2026, 11, 1, 9, 30)).toISOString();
const OTHER_PURGE_DATE = new Date(Date.UTC(2027, 2, 15, 23, 5, 7, 123)).toISOString();
const SENTINEL = '@@PURGE_DATE@@';

const MARKUP_ORG = '<b>Pay now</b>';
const MARKUP_ADMIN = '<img src="https://evil.example/x.png"><script>alert(1)</script>Mallory';

function template(purgeDate: string = PURGE_DATE): OrgPurgeWarningTemplate {
  return { kind: 'OrgPurgeWarningNotice', purgeDate };
}

function render(input: object = template()): Rendered {
  return renderOrgPurgeWarningNotice(input as OrgPurgeWarningTemplate);
}

function decodeEntities(value: string): string {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&');
}

/** Every opening tag of the document with its decoded attributes. */
function parseTags(html: string): { name: string; attributes: Record<string, string> }[] {
  const tags: { name: string; attributes: Record<string, string> }[] = [];
  for (const match of html.matchAll(/<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^<>]*?)?)\s*\/?>/g)) {
    const attributes: Record<string, string> = {};
    for (const attr of (match[2] ?? '').matchAll(
      /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g,
    )) {
      attributes[(attr[1] ?? '').toLowerCase()] = decodeEntities(
        attr[2] ?? attr[3] ?? attr[4] ?? '',
      );
    }
    tags.push({ name: (match[1] ?? '').toLowerCase(), attributes });
  }
  return tags;
}

function visibleText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ');
}

function urlsIn(value: string): string[] {
  return value.match(/(?:https?|ftp|mailto|javascript|data):[^\s"'<>]*/gi) ?? [];
}

function withSentinel(rendered: Rendered, purgeDate: string): Rendered {
  return {
    subject: rendered.subject.replaceAll(purgeDate, SENTINEL),
    html: rendered.html.replaceAll(purgeDate, SENTINEL),
    text: rendered.text.replaceAll(purgeDate, SENTINEL),
  };
}

/** A caller that mistakenly forwarded tenant free text onto the template object. */
function smuggled(tenant: { id: string; org: string; admin: string; to: string }): object {
  return {
    ...template(),
    tenantId: tenant.id,
    organizationName: tenant.org,
    organization: { id: tenant.id, name: tenant.org },
    adminName: tenant.admin,
    admin: { name: tenant.admin, email: tenant.to },
    actorName: tenant.admin,
    name: tenant.org,
    link: 'https://evil.example/restore',
    url: 'https://evil.example/stop',
    to: tenant.to,
    recipient: tenant.to,
  };
}

const HOSTILE_TENANT = {
  id: 'tenant-11111111-1111-4111-8111-111111111111',
  org: MARKUP_ORG,
  admin: MARKUP_ADMIN,
  to: 'victim@example.com',
};
const OTHER_TENANT = {
  id: 'tenant-22222222-2222-4222-8222-222222222222',
  org: 'Acme Payments',
  admin: 'Zoe Quinn',
  to: 'zoe@acme.example',
};

describe('renderOrgPurgeWarningNotice: The warning carries no free text', () => {
  it('neither the organization name nor the admin name appears in the subject, the HTML or the text', () => {
    const { subject, html, text } = render(smuggled(HOSTILE_TENANT));
    for (const part of [subject, html, text, visibleText(html)]) {
      expect(part).not.toContain(MARKUP_ORG);
      expect(part).not.toContain('Pay now');
      expect(part).not.toContain('Mallory');
      expect(part).not.toContain('evil.example');
      expect(part).not.toContain('alert(1)');
      expect(part).not.toContain('victim@example.com');
      expect(part).not.toContain(HOSTILE_TENANT.id);
    }
    const tags = parseTags(html).map((tag) => tag.name);
    expect(tags).not.toContain('b');
    expect(tags).not.toContain('img');
    expect(tags).not.toContain('script');
  });

  it('renders the same output with or without the smuggled free text', () => {
    expect(render(smuggled(HOSTILE_TENANT))).toEqual(render(template()));
  });

  it('renders the same output for two different tenants with the same purge date', () => {
    const first = render(smuggled(HOSTILE_TENANT));
    const second = render(smuggled(OTHER_TENANT));
    expect(first).toEqual(second);
    for (const part of [second.subject, second.html, second.text]) {
      expect(part).not.toContain(OTHER_TENANT.id);
      expect(part).not.toContain(OTHER_TENANT.org);
      expect(part).not.toContain(OTHER_TENANT.admin);
      expect(part).not.toContain(OTHER_TENANT.to);
    }
  });

  it('the warning has no link', () => {
    const { subject, html, text } = render(smuggled(HOSTILE_TENANT));
    const tags = parseTags(html);
    expect(tags.filter((tag) => tag.name === 'a')).toEqual([]);
    expect(
      tags.filter((tag) =>
        ['form', 'img', 'script', 'iframe', 'link', 'area', 'base', 'meta'].includes(tag.name),
      ),
    ).toEqual([]);
    expect(
      tags.filter((tag) =>
        ['href', 'src', 'action', 'formaction', 'srcset', 'background', 'data', 'poster'].some(
          (name) => name in tag.attributes,
        ),
      ),
    ).toEqual([]);
    for (const part of [subject, html, text, visibleText(html)]) {
      expect(urlsIn(part)).toEqual([]);
      expect(part).not.toMatch(/https?:\/\//i);
      expect(part).not.toMatch(/\bwww\./i);
      expect(part).not.toMatch(/\S+@\S+\.\S+/);
    }
  });

  it('its only variable is the purge date', () => {
    const first = render(template(PURGE_DATE));
    const second = render(template(OTHER_PURGE_DATE));

    // The purge date is shown in both bodies.
    expect(visibleText(first.html)).toContain(PURGE_DATE);
    expect(first.text).toContain(PURGE_DATE);
    expect(visibleText(second.html)).toContain(OTHER_PURGE_DATE);
    expect(second.text).toContain(OTHER_PURGE_DATE);

    // With the date masked, two different purge dates give the same output: nothing else
    // varies.
    expect(first).not.toEqual(second);
    expect(withSentinel(first, PURGE_DATE)).toEqual(withSentinel(second, OTHER_PURGE_DATE));

    // No unfilled placeholder or stringified value is left behind.
    for (const part of [first.subject, first.html, first.text]) {
      expect(part).not.toMatch(
        /\{\{|\}\}|\$\{|\{[A-Za-z_]+\}|%s|%\{|<%|\bundefined\b|\bnull\b|\[object /,
      );
    }
  });

  it('a markup-bearing purge date is HTML-escaped in the HTML body and never becomes a tag, as in the 045 notice', () => {
    const hostile = '<b>Pay now</b><a href="https://evil.example/x">2026-12-01</a>';
    const { subject, html, text } = render(template(hostile));

    const tags = parseTags(html).map((tag) => tag.name);
    expect(tags).not.toContain('b');
    expect(tags).not.toContain('a');
    expect(html).not.toContain(hostile);
    expect(html).toContain('&lt;b&gt;Pay now&lt;/b&gt;');
    expect(visibleText(html)).toContain(hostile);
    expect(text).toContain(hostile);
    expect(subject).not.toContain(hostile);
    expect(subject).not.toContain('Pay now');
  });
});

describe('renderOrgPurgeWarningNotice: fixed subject and body', () => {
  it('renders a non-empty single-line subject, an HTML body and a text body', () => {
    const rendered = render();
    expect(rendered.subject.length).toBeGreaterThan(0);
    expect(rendered.subject).not.toMatch(/[\r\n]/);
    expect(rendered.html.length).toBeGreaterThan(0);
    expect(rendered.text.length).toBeGreaterThan(0);
  });

  it('the subject is fixed: it does not depend on the purge date and does not contain it', () => {
    const first = render(template(PURGE_DATE));
    const second = render(template(OTHER_PURGE_DATE));
    expect(first.subject).toBe(second.subject);
    expect(first.subject).not.toContain(PURGE_DATE);
    expect(first.subject).not.toContain(PURGE_DATE.slice(0, 10));
  });

  it('is its own template: the subject and body differ from the 045 deletion notice', () => {
    const warning = render(template(PURGE_DATE));
    const notice = renderOrgDeletionNotice({ kind: 'OrgDeletionNotice', purgeDate: PURGE_DATE });
    expect(warning.subject).not.toBe(notice.subject);
    expect(warning.text).not.toBe(notice.text);
    expect(warning.html).not.toBe(notice.html);
  });

  it('states the permanent deletion on the purge date and that the platform operator can stop it', () => {
    const { html, text } = render();
    for (const body of [text, visibleText(html)]) {
      expect(body).toMatch(/permanently deleted/i);
      expect(body).toMatch(/platform operator/i);
    }
  });

  it('is deterministic for the same purge date', () => {
    expect(render(template())).toEqual(render(template()));
  });
});

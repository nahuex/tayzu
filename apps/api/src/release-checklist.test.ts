/**
 * Unit test for `046` task 12.1 (design D14 and "Gates handed to `049`",
 * `openspec/changes/archive/2026-12-21-046-azure-deployment-and-first-release/design.md:1038-1133`;
 * spec `platform-deployment`, scenario "Every Azure-only gate is in the
 * checklist"): `docs/release/first-release-checklist.md` and
 * `docs/release/rehearsal-runbook.md` name every gate the design hands to `049`
 * once, each with an evidence field, an owner and an order, ending with the
 * production mount switch.
 *
 * This file lives in `apps/api/src` only because the Vitest projects glob
 * `src/**`; the documents are outside every package (like
 * `system-diagram.test.ts`).
 *
 * ## Format contract the two documents must follow
 *
 * - Each of the two files holds exactly one gate table, a Markdown table whose
 *   header row is exactly `| Order | Gate | Owner | Evidence |` (these four
 *   columns, in this order), followed by the usual `| --- | ... |` separator.
 *   Prose, other headings and other tables (with another header) are free.
 * - Every data row of a gate table is one gate:
 *   - `Order`: a positive integer. Orders are unique across the two files: they
 *     form one global order (the rehearsal and the release). Rows of a table are
 *     listed in ascending order.
 *   - `Gate`: starts with the gate id in backticks, then a description, for
 *     example `` `G-DB-CREATEROLE-REHEARSAL` The server administrator pre-creates
 *     tayzu_migrator with CREATEROLE ... ``. The ids are the `GATES` list below.
 *   - `Owner`: the person (or named role) who records the evidence; not empty
 *     and not a placeholder (`-`, `TBD`, `TODO`, `?`, `n/a`).
 *   - `Evidence`: what is recorded as evidence (and where); not empty and not a
 *     placeholder.
 * - Every id of `GATES` appears in exactly one row across the two tables, and no
 *   row carries an id outside `GATES`.
 * - Ordering rules (by `Order`): `G-SECOND-HUMAN` is the first gate of all (Q49:
 *   "first, before the workflow is enabled or any `plan-*` or `deploy-*` run");
 *   `G-DB-CREATEROLE-REHEARSAL` is the first of the `G-DB-*` gates (Risks:
 *   "rehearsed first in `049`, before any other database step");
 *   `G-EMAIL-RELAY-VENDOR` is the first of the `G-EMAIL-*` gates (`050`
 *   "Gates handed to `049`", replacing `046` Q57's ACS onboarding gate); and
 *   `G-MOUNT-PRODUCTION` is the last gate of all, in the release checklist (Q18).
 * - A few rows must say what the design requires of them in their own text (see
 *   `ROW_TEXT`), for example the role-password row names the operator path, 128
 *   bits and that the passwords are never pasted (N22).
 *
 * ## Gate list
 *
 * Hard-coded below, one group per bold bullet of the design's "Gates handed to
 * `049`" (`design.md:1043-1133`), split into one gate per check the bullet asks
 * for, so that each has its own evidence. A guard test compares the groups with
 * the bullets of the design, so a new or renamed bullet fails here.
 *
 * `050` (task 5.5, design D11 and "Gates handed to `049`",
 * `openspec/changes/archive/2026-12-22-050-email-provider-migration/design.md`) replaces the three
 * ACS gates of the email group (`G-EMAIL-ACS-ONBOARDING`, `G-EMAIL-SENDER-ROLE`,
 * `G-EMAIL-ACS-SMOKE`) with `G-EMAIL-RELAY-VENDOR`, `G-EMAIL-SMTP-CREDENTIAL`
 * and `G-EMAIL-SMTP-SMOKE`; the other `G-EMAIL-*` gates keep their ids. The
 * email group keeps the archived `046` bullet heading as its key, because the
 * guard test reads the archived design.
 *
 * Production symbols expected: none (the change is the two Markdown documents).
 *
 * Why this fails right now: neither document exists (assertion failures only).
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoFile = (path: string): string =>
  fileURLToPath(new URL(`../../../${path}`, import.meta.url));

const CHECKLIST = 'docs/release/first-release-checklist.md';
const RUNBOOK = 'docs/release/rehearsal-runbook.md';
const DOCS = [RUNBOOK, CHECKLIST] as const;
const DESIGN =
  'openspec/changes/archive/2026-12-21-046-azure-deployment-and-first-release/design.md';

/** Design bullet heading (bold text, whitespace collapsed) to the gate ids it yields. */
const GROUPS: Record<string, readonly string[]> = {
  // design.md:1043-1047
  'The second human (Q49), first, before the workflow is enabled or any `plan-*` or `deploy-*` run':
    ['G-SECOND-HUMAN'],
  // design.md:1049-1053
  'Bootstrap (Q1, Q69)': ['G-BOOTSTRAP', 'G-STATE-STORAGE-CONTROLS'],
  // design.md:1054-1059
  'First apply': [
    'G-APPLY-SANDBOX',
    'G-APPLY-PRODUCTION',
    'G-DEPLOY-ENABLED',
    'G-DNS-CERTIFICATE',
    'G-PRIVATE-LINK-APPROVAL',
    'G-INGRESS-N8',
  ],
  // design.md:1060-1062
  'Database Entra administrator (Q72)': ['G-ENTRA-DB-ADMIN'],
  // design.md:1063-1064
  'Peer-to-peer encryption (Q71)': ['G-PEER-ENCRYPTION-NO-DRIFT'],
  // design.md:1065-1070
  'Collector delivery (Q44, Q56, Q65)': ['G-COLLECTOR-INGESTION', 'G-COLLECTOR-OUTAGE-QUEUE'],
  // design.md:1071-1072
  'State (Q41)': ['G-STATE-DECRYPTED-INSPECTION'],
  // design.md:1073-1076, with the Risks entry "CREATEROLE on Flexible Server" (:1141-1145)
  'Database (B1 to B3, B6)': [
    'G-DB-CREATEROLE-REHEARSAL',
    'G-DB-ROLE-PASSWORDS',
    'G-DB-ROLE-ROTATION',
    'G-DB-MIGRATE-REFUSES-RUNTIME-URL',
    'G-DB-RUNTIME-ROLE-ATTRIBUTES',
    'G-DB-USER-BACKFILL-RECONCILE',
  ],
  // design.md:1077-1081
  'Zone-redundant HA (Q53)': ['G-HA-ZONE-REDUNDANT-RETRY'],
  // design.md:1082-1087
  'Jobs (A7, A8)': [
    'G-JOB-BACKFILL-SIDECAR',
    'G-JOB-MAINTENANCE-NO-OVERRIDE',
    'G-JOB-ENV-VARS-CONTAINER-NAME',
    'G-JOB-ENV-VARS-MERGE',
  ],
  // design.md:1088-1093, with the ids of `050`'s "Gates handed to `049`" (relay vendor first)
  'Email (C1, E1 to E4, Q55, Q57)': [
    'G-EMAIL-RELAY-VENDOR',
    'G-EMAIL-SMTP-CREDENTIAL',
    'G-EMAIL-SMTP-SMOKE',
    'G-EMAIL-SPF-DKIM-DMARC',
    'G-EMAIL-TRACKING-OFF',
    'G-EMAIL-DATA-LOCATION-RETENTION',
  ],
  // design.md:1094-1097
  'Edge (D1 to D5, D8, D10)': [
    'G-EDGE-TLS-HSTS',
    'G-EDGE-DNS-DDOS',
    'G-EDGE-XFF-SPOOF',
    'G-EDGE-HEADERS',
    'G-EDGE-REPLICA-BUDGETS',
  ],
  // design.md:1098-1100
  'Negative tests from outside (N26)': [
    'G-NEG-VAULT-PG-REGISTRY',
    'G-NEG-HOST-SPOOF-COLLECTOR',
    'G-NEG-DEFAULT-DOMAIN',
    'G-NEG-WAF-PAYLOAD',
  ],
  // design.md:1101-1105
  'Identity (F1 to F5, F9, I3)': [
    'G-ID-VISMA-PRODUCTION-CLIENT',
    'G-ID-TEST-ENVIRONMENT-RUN',
    'G-ID-LOGOUT-JWT-TYP',
    'G-ID-SID-SUB-DECISION',
    'G-ID-SSO-BACKCHANNEL-SCANS',
    'G-ID-044-GATE-1',
    'G-ID-044-GATE-3',
    'G-MOUNT-SANDBOX',
    'G-MOUNT-PRODUCTION',
  ],
  // design.md:1106-1111
  'Telemetry (G1 to G6, Q40 of `048`, Q43 to Q45)': [
    'G-TEL-NO-THIRD-PARTY-ERROR-TEXT',
    'G-TEL-NO-CLIENT-ADDRESS-URL-QUERY',
    'G-TEL-RECORDS-RETENTION',
    'G-TEL-ACTIVITY-LOG-EXPORT',
    'G-TEL-COLLECTOR-ABSENCE-ALERT',
    'G-TEL-ALERT-QUERIES-TEST-ALERT',
    'G-TEL-KQL-EXPORT-TIMED',
  ],
  // design.md:1112-1114
  'Load and DAST (I1, I5)': ['G-LOAD-I5', 'G-DAST-ZAP-SANDBOX'],
  // design.md:1115-1117
  'Platform (A11, A12, C7, C8)': [
    'G-PLAT-OPERATOR-PATH-PIM',
    'G-PLAT-DEFENDER',
    'G-PLAT-BOOTSTRAP-CLI-JIT',
    'G-PLAT-BREAK-GLASS-OFFBOARDING',
  ],
  // design.md:1118-1119
  'Release (J1, H1 to H3)': [
    'G-REL-MIGRATIONS-0016-0018',
    'G-REL-WARNING-BEFORE-PURGE',
    'G-REL-PURGE-WINDOW',
    'G-REL-FULL-SSA',
  ],
  // design.md:1120-1128
  'The release workflow (tasks 9.1 to 9.5, Q109)': [
    'G-RWF-YAML-UPDATE-KEEPS-SECRETS',
    'G-RWF-YQ-V4',
    'G-RWF-ARTIFACT-VERSIONS',
    'G-RWF-PLAN-DECRYPT',
    'G-RWF-EXECUTION-STATUS-NAMES',
    'G-RWF-DIGEST-MATCH',
    'G-RWF-RELEASE-IDENTITY-ROLES',
    'G-RWF-HEALTHZ-FRONT-DOOR',
  ],
  // design.md:1129-1133
  'Not verified by task 1.2': [
    'G-T12-DRS-2-2',
    'G-T12-PLAN-IDENTITY-READER',
    'G-T12-UNFILLED-ITEMS',
  ],
};

const GATES: readonly string[] = Object.values(GROUPS).flat();

/** What some rows must say in their own text (Gate, Owner and Evidence cells joined). */
const ROW_TEXT: [string, string, RegExp[]][] = [
  [
    'the CREATEROLE rehearsal',
    'G-DB-CREATEROLE-REHEARSAL',
    [/\bCREATEROLE\b/, /\btayzu_migrator\b/],
  ],
  [
    'the role passwords generated in the operator path at 128 bits or more and never pasted (N22)',
    'G-DB-ROLE-PASSWORDS',
    [/operator path/i, /\b128\b/, /never pasted/i, /Key Vault/],
  ],
  [
    'the relay vendor acceptance (050 OQ1)',
    'G-EMAIL-RELAY-VENDOR',
    [/vendor/i, /\bEU\b/, /data-processing agreement/i, /\b587\b/, /\b465\b/, /TLS 1\.2/],
  ],
  [
    'the zone-redundant HA retry (Q53)',
    'G-HA-ZONE-REDUNDANT-RETRY',
    [/zone-redundant/i, /retr(?:y|ies)/i],
  ],
  [
    'the decrypted-state inspection (Q41)',
    'G-STATE-DECRYPTED-INSPECTION',
    [/decrypted/i, /state/i, /key material/i],
  ],
  [
    'the collector absence alert fired once (Q44)',
    'G-TEL-COLLECTOR-ABSENCE-ALERT',
    [/absence alert/i, /\bfired?\b/i, /\bonce\b/i, /stop/i],
  ],
  ['the Activity Log export check (Q45)', 'G-TEL-ACTIVITY-LOG-EXPORT', [/Activity Log/]],
  ['the Front Door Private Link approval', 'G-PRIVATE-LINK-APPROVAL', [/Private Link/, /approv/i]],
  ['the state-storage control evidence (N6)', 'G-STATE-STORAGE-CONTROLS', [/state/i, /storage/i]],
  [
    'the N26 negative test: vault, PostgreSQL and anonymous registry pull refused',
    'G-NEG-VAULT-PG-REGISTRY',
    [/vault/i, /PostgreSQL/, /anonymous/i, /registry/i],
  ],
  [
    'the N26 negative test: spoofed Host through Front Door',
    'G-NEG-HOST-SPOOF-COLLECTOR',
    [/\bHost\b/, /collector/i],
  ],
  ['the N26 negative test: the default domain', 'G-NEG-DEFAULT-DOMAIN', [/default domain/i]],
  ['the N26 negative test: the WAF', 'G-NEG-WAF-PAYLOAD', [/\bWAF\b/]],
  ["the parent DNS zone's DDoS posture", 'G-EDGE-DNS-DDOS', [/parent DNS zone/i, /DDoS/]],
  [
    'the production mount switch',
    'G-MOUNT-PRODUCTION',
    [/\bMOUNT_IDENTITY_ROUTES\b/, /production/i],
  ],
];

const HEADER = ['Order', 'Gate', 'Owner', 'Evidence'] as const;
const PLACEHOLDER = /^(?:|-+|—|TBD|TODO|\?+|n\/a)$/i;

interface Row {
  file: string;
  order: number;
  orderCell: string;
  id: string | undefined;
  gate: string;
  owner: string;
  evidence: string;
  text: string;
}

function readDoc(path: string): string {
  const abs = repoFile(path);
  return existsSync(abs) ? readFileSync(abs, 'utf8') : '';
}

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());
}

/** The gate tables of a document: one array of rows per table with the gate header. */
function gateTables(file: string): Row[][] {
  const lines = readDoc(file).split('\n');
  const tables: Row[][] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (!line.trim().startsWith('|')) continue;
    const head = cells(line);
    const isGateHeader =
      head.length === HEADER.length && HEADER.every((name, k) => head[k] === name);
    if (!isGateHeader) continue;
    const rows: Row[] = [];
    let j = i + 2; // skip the separator row
    for (; j < lines.length && (lines[j] ?? '').trim().startsWith('|'); j += 1) {
      const [orderCell = '', gate = '', owner = '', evidence = ''] = cells(lines[j] ?? '');
      rows.push({
        file,
        orderCell,
        order: /^\d+$/.test(orderCell) ? Number(orderCell) : Number.NaN,
        id: /^`(G-[A-Z0-9-]+)`/.exec(gate)?.[1],
        gate,
        owner,
        evidence,
        text: `${gate} ${owner} ${evidence}`,
      });
    }
    tables.push(rows);
    i = j;
  }
  return tables;
}

function allRows(): Row[] {
  return DOCS.flatMap((file) => gateTables(file).flat());
}

function rowsOf(id: string): Row[] {
  return allRows().filter((r) => r.id === id);
}

function orderOf(id: string): number {
  const rows = rowsOf(id);
  expect(
    rows.map((r) => `${r.file}: ${r.gate}`),
    `${id} appears in one row`,
  ).toHaveLength(1);
  return rows[0]?.order ?? Number.NaN;
}

/** The gate ids of `046` that `050` removes (ACS onboarding, the ACS role, the ACS smoke test). */
const ACS_GATES = ['G-EMAIL-ACS-ONBOARDING', 'G-EMAIL-SENDER-ROLE', 'G-EMAIL-ACS-SMOKE'] as const;
const EMAIL_GROUP = 'Email (C1, E1 to E4, Q55, Q57)';

const show = (r: Row): string => `${r.file}: | ${r.orderCell} | ${r.gate} |`;

describe('release checklist and rehearsal runbook (046 task 12.1, design D14)', () => {
  it('keeps the hard-coded gate groups in step with the bullets of the design\'s "Gates handed to `049`"', () => {
    const design = readFileSync(repoFile(DESIGN), 'utf8');
    const start = design.indexOf('## Gates handed to `049`');
    const end = design.indexOf('\n## ', start + 1);
    expect(start).toBeGreaterThan(-1);
    const section = design.slice(start, end === -1 ? undefined : end);
    const headings = [...section.matchAll(/^- \*\*([\s\S]+?)\*\*/gm)].map((m) =>
      (m[1] ?? '').replace(/\s+/g, ' ').trim(),
    );
    expect(headings).toEqual(Object.keys(GROUPS));
    // Ids are unique and well formed.
    expect(new Set(GATES).size).toBe(GATES.length);
    for (const id of GATES) expect(id).toMatch(/^G-[A-Z0-9-]+$/);
  });

  it.each(DOCS)('%s exists and holds exactly one gate table with at least one gate', (file) => {
    expect(existsSync(repoFile(file)), `${file} exists`).toBe(true);
    const tables = gateTables(file);
    expect(tables, `gate tables (| Order | Gate | Owner | Evidence |) in ${file}`).toHaveLength(1);
    expect(tables[0]?.length ?? 0, `gate rows in ${file}`).toBeGreaterThan(0);
  });

  it('Every Azure-only gate is in the checklist: each gate of the design appears exactly once across the two documents', () => {
    const rows = allRows();
    const missing = GATES.filter((id) => !rows.some((r) => r.id === id));
    const duplicated = GATES.filter((id) => rows.filter((r) => r.id === id).length > 1);
    const unknown = rows.filter((r) => r.id === undefined || !GATES.includes(r.id)).map(show);
    expect(missing, 'gates named in no row').toEqual([]);
    expect(duplicated, 'gates named in more than one row').toEqual([]);
    expect(unknown, 'rows without a known gate id').toEqual([]);
    expect(rows).toHaveLength(GATES.length);
  });

  it('gives every gate an order, a description, an owner and an evidence field', () => {
    const rows = allRows();
    expect(rows.length).toBeGreaterThan(0);
    const bad: string[] = [];
    for (const r of rows) {
      if (!Number.isInteger(r.order) || r.order < 1) bad.push(`${show(r)} order`);
      if (r.gate.replace(/^`[^`]*`/, '').trim() === '') bad.push(`${show(r)} description`);
      if (PLACEHOLDER.test(r.owner)) bad.push(`${show(r)} owner`);
      if (PLACEHOLDER.test(r.evidence)) bad.push(`${show(r)} evidence`);
    }
    expect(bad).toEqual([]);
  });

  it('gives the gates one global order: unique across the two documents, ascending within each table', () => {
    const rows = allRows();
    expect(rows.length).toBeGreaterThan(0);
    const orders = rows.map((r) => r.order);
    expect(new Set(orders).size, 'unique orders').toBe(orders.length);
    for (const file of DOCS) {
      const own = gateTables(file)
        .flat()
        .map((r) => r.order);
      expect(own, `${file} rows in ascending order`).toEqual([...own].sort((a, b) => a - b));
    }
  });

  it('puts the second human first of all gates (Q49)', () => {
    const first = orderOf('G-SECOND-HUMAN');
    const others = allRows().filter((r) => r.id !== 'G-SECOND-HUMAN');
    expect(others.length).toBeGreaterThan(0);
    for (const r of others) expect(first, show(r)).toBeLessThan(r.order);
  });

  it('puts the CREATEROLE rehearsal first among the database steps', () => {
    const first = orderOf('G-DB-CREATEROLE-REHEARSAL');
    const db = allRows().filter(
      (r) => r.id?.startsWith('G-DB-') && r.id !== 'G-DB-CREATEROLE-REHEARSAL',
    );
    expect(db.length).toBe((GROUPS['Database (B1 to B3, B6)']?.length ?? 0) - 1);
    for (const r of db) expect(first, show(r)).toBeLessThan(r.order);
  });

  it('the relay vendor gate is the first email gate, every `G-EMAIL-*` gate has an evidence field, and no ACS gate remains', () => {
    const first = orderOf('G-EMAIL-RELAY-VENDOR');
    const email = allRows().filter((r) => r.id?.startsWith('G-EMAIL-'));
    // Exactly the email gates of `050`'s "Gates handed to `049`", each once.
    expect(email.map((r) => r.id).sort()).toEqual([...(GROUPS[EMAIL_GROUP] ?? [])].sort());
    for (const r of email) {
      if (r.id !== 'G-EMAIL-RELAY-VENDOR') expect(first, show(r)).toBeLessThan(r.order);
      expect(PLACEHOLDER.test(r.evidence), `${show(r)} evidence`).toBe(false);
    }
    // No ACS gate remains, by id or by wording.
    const rows = allRows();
    for (const id of ACS_GATES) {
      expect(rows.filter((r) => r.id === id).map(show), `${id} removed`).toEqual([]);
    }
    expect(
      email.filter((r) => /\bACS\b|Communication Services/.test(r.text)).map(show),
      'email gates naming ACS',
    ).toEqual([]);
  });

  it('ends with the production mount switch, in the release checklist (Q18)', () => {
    const last = orderOf('G-MOUNT-PRODUCTION');
    const [row] = rowsOf('G-MOUNT-PRODUCTION');
    expect(row?.file).toBe(CHECKLIST);
    const others = allRows().filter((r) => r.id !== 'G-MOUNT-PRODUCTION');
    expect(others.length).toBeGreaterThan(0);
    for (const r of others) expect(r.order, show(r)).toBeLessThan(last);
    // The sandbox switch comes before it.
    expect(orderOf('G-MOUNT-SANDBOX')).toBeLessThan(last);
  });

  it.each(ROW_TEXT)('has %s (%s) saying what the design requires', (_name, id, patterns) => {
    const rows = rowsOf(id);
    expect(rows.map(show), `${id} appears in one row`).toHaveLength(1);
    const text = rows[0]?.text ?? '';
    for (const p of patterns) expect(text, `${id} matches ${String(p)}`).toMatch(p);
  });
});

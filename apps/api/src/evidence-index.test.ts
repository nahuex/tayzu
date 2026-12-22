/**
 * Unit test for `049` task 3.3 (design D7; spec `platform-deployment`, scenario
 * "The index follows the order"): `docs/release/evidence-index.md` is the public
 * index of the private evidence, in step with the gate tables of the runbook and the
 * checklist. This file lives in `apps/api/src` like `release-checklist.test.ts`.
 *
 * ## Format contract of the index
 *
 * One table whose header is exactly `| Gate | Result | Date | Recorded by | Reference |`,
 * with one row per gate of the two documents, in their global order.
 *
 * - `Gate`: the gate id in backticks, and nothing else.
 * - `Result`: `pending`, `pass`, `fail` or `not applicable`.
 * - `Date`: `YYYY-MM-DD`; `-` while pending.
 * - `Recorded by`: a role (`Owner`, `Operator`, `Second human`, `Agent`), never a
 *   name; `-` while pending.
 * - `Reference`: `EV-<number>` for `pass`; the reason in words for `not applicable`;
 *   `-` while pending; `EV-<number>` or `-` for `fail`.
 *
 * No row is `pass` after a `pending` or `fail` row. The whole file holds no URL, host
 * name, email address, account handle, GUID, IP address or Azure resource id. A path of
 * an existing Markdown file of the repository is not a host name.
 *
 * The test does not pin today's results: every gate starts `pending`, and Part B
 * changes a row by pull request with the evidence of its gate.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  allRows,
  CHECKLIST,
  DOCS,
  PLACEHOLDER,
  proseBlocks,
  readDoc,
  repoFile,
  RUNBOOK,
  tablesWithHeader,
} from './__fixtures__/release-tables.js';

const INDEX = 'docs/release/evidence-index.md';
const INDEX_HEADER = ['Gate', 'Result', 'Date', 'Recorded by', 'Reference'] as const;
const RESULTS = ['pending', 'pass', 'fail', 'not applicable'];
const ROLES = ['Owner', 'Operator', 'Second human', 'Agent'];

/** The gates of the two documents in their global order. */
const orderedGates = (): string[] =>
  allRows()
    .sort((a, b) => a.order - b.order)
    .map((r) => r.id ?? r.gate);

const isDate = (text: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
};

/** Every way the index breaks its contract, against the expected gates. */
function indexViolations(text: string, gates: readonly string[]): string[] {
  const tables = tablesWithHeader(text, INDEX_HEADER);
  if (tables.length !== 1) return [`${String(tables.length)} index tables`];
  const rows = tables[0] ?? [];
  const found: string[] = [];
  const listed = rows.map(([gate = '']) => /^`([^`]+)`$/.exec(gate)?.[1] ?? gate);
  if (listed.join('\n') !== gates.join('\n')) {
    const at = gates.findIndex((id, i) => listed[i] !== id);
    const place = at === -1 ? gates.length : at;
    found.push(
      `row ${String(place + 1)} is ${listed[place] ?? 'missing'}, expected ${gates[place] ?? 'no row'}`,
    );
  }
  let open: string | undefined;
  rows.forEach(([, result = '', date = '', by = '', reference = ''], i) => {
    const gate = listed[i] ?? '';
    if (!RESULTS.includes(result)) found.push(`${gate}: result "${result}"`);
    if (result === 'pending') {
      if (![date, by, reference].every((cell) => PLACEHOLDER.test(cell))) {
        found.push(`${gate}: pending with a record`);
      }
    } else {
      if (!isDate(date)) found.push(`${gate}: date`);
      if (!ROLES.includes(by)) found.push(`${gate}: recorded by`);
    }
    const isReference = /^EV-\d+$/.test(reference);
    if (result === 'pass' && !isReference) found.push(`${gate}: reference`);
    if (result === 'fail' && !isReference && !PLACEHOLDER.test(reference)) {
      found.push(`${gate}: reference`);
    }
    if (result === 'not applicable' && !/[a-z]+ [a-z]+/i.test(reference)) {
      found.push(`${gate}: reason`);
    }
    if (result === 'pass' && open !== undefined) found.push(`${gate}: passed before ${open}`);
    if (result === 'pending' || result === 'fail') open ??= gate;
  });
  return found;
}

const FORBIDDEN: [string, RegExp][] = [
  ['URL', /\b[a-z][a-z0-9+.-]*:\/\/|\bwww\./i],
  ['email or handle', /@[a-z0-9]/i],
  ['GUID', /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/i],
  ['IPv4', /\b\d{1,3}(?:\.\d{1,3}){3}\b/],
  ['IPv6', /(?:\b[0-9a-f]{1,4}:){3,}|\b[0-9a-f]{1,4}::|::[0-9a-f]{1,4}\b/i],
  ['resource id', /\/(?:subscriptions|resourceGroups|providers)\//i],
  ['host name', /\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/i],
];

/** The kinds of deployed-platform detail a text holds. */
function details(text: string): string[] {
  const isDoc = (path: string): boolean =>
    [join(dirname(INDEX), path), path].some((p) => !p.startsWith('..') && existsSync(repoFile(p)));
  const rest = text.replace(/[\w./-]+\.md\b/g, (path) => (isDoc(path) ? '' : path));
  return FORBIDDEN.filter(([, pattern]) => pattern.test(rest)).map(([kind]) => kind);
}

describe('evidence index (049 task 3.3, design D7)', () => {
  it('The index follows the order', () => {
    const gates = orderedGates();
    expect(gates.length).toBeGreaterThan(0);
    expect(existsSync(repoFile(INDEX)), `${INDEX} exists`).toBe(true);
    expect(indexViolations(readDoc(INDEX), gates)).toEqual([]);
  });

  it('holds no detail of the deployed platform', () => {
    expect(existsSync(repoFile(INDEX)), `${INDEX} exists`).toBe(true);
    expect(details(readDoc(INDEX))).toEqual([]);
  });

  it.each(DOCS)('%s sends the evidence to a private location and links the index', (file) => {
    const text = readDoc(file);
    const rule = proseBlocks(text).filter(
      (block) =>
        /\bprivate location\b/i.test(block) &&
        /\b(?:never|not)\b/i.test(block) &&
        /\bissues?\b/i.test(block) &&
        /\bpull requests?\b/i.test(block) &&
        /\bcommits?\b/i.test(block) &&
        /\bpublic\b/i.test(block),
    );
    expect(rule, 'the evidence rule').not.toEqual([]);
    expect(text).toMatch(/\]\((?:\.\/)?evidence-index\.md(?:#[^)]*)?\)/);
    // The rule it replaces: evidence in the rehearsal's (public) issue.
    expect(text).not.toMatch(/\brehearsal\s+issue\b/i);
  });
});

describe('the index checks find a broken index', () => {
  const GATES = ['G-ONE', 'G-TWO', 'G-THREE'];
  const PASS = 'pass | 2027-01-15 | Owner | EV-018';
  const PENDING = 'pending | - | - | -';
  const index = (...rows: string[]): string =>
    [
      `| ${INDEX_HEADER.join(' | ')} |`,
      '| --- | --- | --- | --- | --- |',
      ...rows.map((row, i) => `| \`${GATES[i] ?? ''}\` | ${row} |`),
    ].join('\n');

  it.each([
    ['every gate pending', [PENDING, PENDING, PENDING]],
    ['a pass before the pending ones', [PASS, PENDING, PENDING]],
    [
      'a pass after a gate that does not apply',
      ['not applicable | 2027-01-15 | Owner | No exception was needed', PASS, PENDING],
    ],
    ['a recorded failure', [PASS, 'fail | 2027-01-16 | Operator | EV-019', PENDING]],
  ])('accepts %s', (_name, rows) => {
    expect(indexViolations(index(...rows), GATES)).toEqual([]);
  });

  it.each([
    ['a pass after a pending gate', [PENDING, PASS, PENDING], 'G-TWO: passed before G-ONE'],
    [
      'a pass after a failed gate',
      ['fail | 2027-01-15 | Owner | -', PASS, PENDING],
      'G-TWO: passed before G-ONE',
    ],
    ['a pass without a date', ['pass | - | Owner | EV-1', PENDING, PENDING], 'G-ONE: date'],
    ['an impossible date', ['pass | 2027-02-31 | Owner | EV-1', PENDING, PENDING], 'G-ONE: date'],
    [
      'a pass without a reference',
      ['pass | 2027-01-15 | Owner | -', PENDING, PENDING],
      'G-ONE: reference',
    ],
    [
      'a name instead of a role',
      ['pass | 2027-01-15 | Jane Doe | EV-1', PENDING, PENDING],
      'G-ONE: recorded by',
    ],
    [
      'no reason for a gate that does not apply',
      ['not applicable | 2027-01-15 | Owner | -', PENDING, PENDING],
      'G-ONE: reason',
    ],
    ['an unknown result', ['done | 2027-01-15 | Owner | EV-1', PENDING, PENDING], 'result "done"'],
    ['a missing gate', [PENDING, PENDING], 'row 3 is missing, expected G-THREE'],
  ])('refuses %s', (_name, rows, violation) => {
    expect(indexViolations(index(...rows), GATES).join('\n')).toContain(violation);
  });

  it('refuses gates in another order', () => {
    expect(
      indexViolations(index(PENDING, PENDING, PENDING), ['G-TWO', 'G-ONE', 'G-THREE']),
    ).toEqual(['row 1 is G-ONE, expected G-TWO']);
  });

  it.each([
    ['URL', 'See https://example.test/run/1'],
    ['host name', 'Checked on app.example.com'],
    ['host name', 'See missing-document.md'],
    ['email or handle', 'Sent to someone@example'],
    ['GUID', '00000000-0000-4000-8000-000000000000'],
    ['IPv4', 'From 192.0.2.10'],
    ['IPv6', 'From 2001:db8::1'],
    ['resource id', '/subscriptions/x/resourceGroups/y'],
  ])('refuses a %s: %s', (kind, text) => {
    expect(details(text)).toContain(kind);
  });

  it('accepts links to the two documents, a gate id, a date and a reference', () => {
    const links = [RUNBOOK, CHECKLIST].map((p) => `[document](${p.replace('docs/release/', '')})`);
    expect(
      details(`${links.join(' ')} \`G-REL-MIGRATIONS-0016-0018\` 2027-01-15 EV-018, e.g. 1.2`),
    ).toEqual([]);
  });
});

/**
 * `049` task 4.4 (design D8). Spec `platform-deployment`, requirement "A deployed environment
 * is verified from outside":
 *
 * > #### Scenario: Evidence queries read only declared names
 * > - **WHEN** the evidence queries are compared with the telemetry contracts and the log
 * >   tables the platform declares
 * > - **THEN** every name they read is declared
 *
 * `scripts/rehearsal/queries/` does not exist yet. It holds one `.kql` file per gate of `GATES`
 * and no other, named after the gate in lower case. Each file:
 *
 * - opens with a comment that names the gate and says what a pass looks like;
 * - reads only tables of `infra/retention.json` (the list the HCL deploys), those of its gate
 *   among them, and only telemetry names the alert queries' checker accepts
 *   (`undeclaredTelemetryNames`, unchanged: each file is given to it as a scheduled query);
 * - reads only declared `Properties[...]` keys, plus the semantic-convention keys of
 *   `CONVENTION_KEYS`, which two gates look for in order to prove their absence;
 * - ends in named columns, none of which carries free text. A free-text column may be filtered
 *   on or counted, never returned.
 *
 * Textual checks: no Kusto parser runs offline (`046` D11). The self-tests refuse a mutation of
 * each rule.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { stripKql } from './__fixtures__/alert-gates.js';
import {
  contractVocabulary,
  undeclaredTelemetryNames,
  type ScheduledQueryAlert,
} from './__fixtures__/alerts-manifest.js';
import { INFRA_DIR, REPO_ROOT } from './__fixtures__/checkov-runner.js';
import { API_APP, readWorkloadApps } from './__fixtures__/collector-alerts.js';
import { kqlTables } from './__fixtures__/kql-tables.js';

const QUERIES_DIR = join(REPO_ROOT, 'scripts', 'rehearsal', 'queries');
const DECLARED_TABLES = new Set(
  Object.keys(JSON.parse(readFileSync(join(INFRA_DIR, 'retention.json'), 'utf8')) as object),
);
const VOCABULARY = contractVocabulary();
const API_SERVICE = readWorkloadApps().get(API_APP) ?? '';

interface Gate {
  readonly id: string;
  /** The tables its evidence comes from; an inner list is "at least one of". */
  readonly tables: readonly (string | readonly string[])[];
  /** Text its query must hold, comments removed. */
  readonly holds: readonly (string | RegExp)[];
}

const SPAN_TABLES = ['AppRequests', 'AppDependencies'] as const;
const GATES: readonly Gate[] = [
  {
    id: 'G-TEL-NO-THIRD-PARTY-ERROR-TEXT',
    // `049` Q36: the detail of a PostgreSQL error, which quotes the row, in the server's log.
    tables: [SPAN_TABLES, 'AppTraces', 'AppExceptions', 'PGSQLServerLogs'],
    holds: [/\bcountif\([^\n]*"Failing row contains"/, /\bcount\(\)/],
  },
  {
    id: 'G-TEL-NO-CLIENT-ADDRESS-URL-QUERY',
    tables: ['AppRequests', 'AppDependencies', 'AppTraces', 'AppExceptions', 'AppMetrics'],
    // `049` Q35: also the older keys the collector deletes, the `ClientIP` column other than
    // the masked address, and a `Url` with a query string.
    holds: [
      '"client.address"',
      '"url.query"',
      '"http.client_ip"',
      '"net.sock.peer.addr"',
      /\bClientIP\b/,
      '"0.0.0.0"',
      /\bUrl\b[^\n]*(?:\?|Query)/,
    ],
  },
  {
    // The decision log, ingress, PostgreSQL connection and Activity Log records.
    id: 'G-TEL-RECORDS-RETENTION',
    tables: ['ContainerAppConsoleLogs', 'AzureDiagnostics', 'PGSQLServerLogs', 'AzureActivity'],
    holds: [],
  },
  {
    id: 'G-TEL-ACTIVITY-LOG-EXPORT',
    tables: ['AzureActivity'],
    holds: ['"Administrative"', '"Security"', '"Policy"', '"Alert"'],
  },
  { id: 'G-COLLECTOR-INGESTION', tables: [SPAN_TABLES], holds: [`"${API_SERVICE}"`] },
  {
    // "The telemetry counts across" the outage window.
    id: 'G-COLLECTOR-OUTAGE-QUEUE',
    tables: [[...SPAN_TABLES, 'AppTraces', 'AppMetrics']],
    holds: [/\bbin\s*\(\s*TimeGenerated\b/],
  },
];

const fileOf = (gate: Gate): string => `${gate.id.toLowerCase()}.kql`;

function queryOf(gate: Gate): string {
  const path = join(QUERIES_DIR, fileOf(gate));
  expect(existsSync(path), `scripts/rehearsal/queries/${fileOf(gate)} must exist`).toBe(true);
  return readFileSync(path, 'utf8');
}

/** Semantic-convention keys no contract declares: the record keys and the ones gates disprove. */
const CONVENTION_KEYS: ReadonlySet<string> = new Set([
  'event.name',
  'service.name',
  'error.type',
  'exception.type',
  'exception.message',
  'exception.stacktrace',
  'client.address',
  'url.query',
  'http.client_ip',
  'net.sock.peer.addr',
]);
const FREE_TEXT_KEYS: ReadonlySet<string> = new Set([
  'exception.message',
  'exception.stacktrace',
  'client.address',
  'url.query',
  'http.client_ip',
  'net.sock.peer.addr',
]);
const PROPERTY = /\bProperties\s*(?:\[\s*(["'])(.*?)\1\s*\]|\.([A-Za-z_]\w*))/g;

/** Columns of the declared tables that hold text, addresses or whole records. */
const FREE_TEXT_COLUMNS = [
  'Message',
  'OuterMessage',
  'InnermostMessage',
  'Details',
  'ProblemId',
  'Log',
  'Data',
  'Target',
  'Url',
  'Properties',
  'Properties_d',
  'ClientIP',
  'Caller',
  'CallerIpAddress',
  'Claims',
  'Claims_d',
  'Authorization',
  'Authorization_d',
  'requestUri_s',
  'clientIp_s',
  'details_msg_s',
  'details_data_s',
] as const;
const FREE_TEXT = new RegExp(`\\b(?:FREE_TEXT_PROPERTY|${FREE_TEXT_COLUMNS.join('|')})\\b`, 'g');
/** Functions whose result says whether or how much, never what. */
const SAFE_CALL =
  /\b(?:isnotempty|isempty|isnotnull|isnull|countif|strlen)\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g;
const SHAPES = new Set(['project', 'summarize', 'distinct', 'count']);

function tableProblems(text: string): string[] {
  const tables = kqlTables(text);
  if (tables.length === 0) return ['reads no table'];
  return tables.filter((name) => !DECLARED_TABLES.has(name)).map((name) => `table ${name}`);
}

function nameProblems(file: string, text: string): string[] {
  const alert: ScheduledQueryAlert = {
    name: file,
    gate: 'evidence',
    severity: 3,
    signals: [],
    kind: 'scheduled_query',
    query: file,
    frequency: 'P1D',
    window: 'P1D',
  };
  const directory = {
    alerts: [alert],
    problems: [],
    kqlFiles: [file],
    queries: new Map([[file, text]]),
  };
  const keys = [...stripKql(text, true).matchAll(PROPERTY)].map((m) => m[2] ?? m[3] ?? '');
  return [
    ...undeclaredTelemetryNames(directory, VOCABULARY),
    ...keys
      .filter((key) => !VOCABULARY.declared.has(key) && !CONVENTION_KEYS.has(key))
      .map((key) => `property ${key}`),
  ];
}

function outputProblems(text: string): string[] {
  const code = stripKql(
    stripKql(text, true).replace(PROPERTY, (_match, _quote, key?: string, dotted?: string) =>
      FREE_TEXT_KEYS.has(key ?? dotted ?? '') ? 'FREE_TEXT_PROPERTY' : 'DECLARED_PROPERTY',
    ),
  );
  const operator = (stage: string): string => /^[\s(]*([a-z-]+)/.exec(stage)?.[1] ?? '';
  const last =
    code
      .split(';')
      .filter((statement) => statement.trim() !== '')
      .at(-1) ?? '';
  const shaped = last.split('|').some((stage) => SHAPES.has(operator(stage)));
  const returned = code
    .split(/[|;]/)
    .filter((stage) => operator(stage) !== 'where')
    .flatMap((stage) => {
      const rest = stage.replace(SAFE_CALL, '');
      return [
        ...[...rest.matchAll(FREE_TEXT)].map((match) => `returns ${match[0]}`),
        ...(/[(,]\s*\*/.test(rest) ? ['returns every column'] : []),
      ];
    });
  return [...(shaped ? [] : ['ends in whole rows']), ...returned];
}

/** The comment lines the file opens with. */
function openingComment(text: string): string {
  const lines = text.split('\n');
  const end = lines.findIndex((line) => !line.startsWith('//'));
  return lines.slice(0, end === -1 ? lines.length : end).join('\n');
}

describe('Evidence queries read only declared names (049 task 4.4)', () => {
  it('scripts/rehearsal/queries/ holds one query per telemetry gate and nothing else', () => {
    expect(existsSync(QUERIES_DIR), 'scripts/rehearsal/queries/ must exist').toBe(true);
    expect(readdirSync(QUERIES_DIR).sort()).toEqual(GATES.map(fileOf).sort());
  });

  it.each(GATES)('$id: its first comment names the gate and what a pass looks like', (gate) => {
    const comment = openingComment(queryOf(gate));
    expect(comment).toContain(gate.id);
    expect(comment).toMatch(/\bpass(?:es)?\b/i);
  });

  it("the third-party error query says what shows that the server's log arrived (049 Q36)", () => {
    const [gate] = GATES;
    expect(gate?.id).toBe('G-TEL-NO-THIRD-PARTY-ERROR-TEXT');
    const comment = gate ? openingComment(queryOf(gate)) : '';
    expect(comment).toContain('PGSQLServerLogs');
  });

  it.each(GATES)('$id: every table and every name it reads is declared', (gate) => {
    const text = queryOf(gate);
    expect(tableProblems(text)).toEqual([]);
    expect(nameProblems(fileOf(gate), text)).toEqual([]);
  });

  it.each(GATES)('$id: it returns named columns and no free text', (gate) => {
    expect(outputProblems(queryOf(gate))).toEqual([]);
  });

  it.each(GATES)("$id: it reads its gate's records", (gate) => {
    const text = queryOf(gate);
    const tables = kqlTables(text);
    const code = stripKql(text, true).replaceAll("'", '"');
    const missing = gate.tables.filter((need) =>
      typeof need === 'string' ? !tables.includes(need) : !need.some((t) => tables.includes(t)),
    );
    expect(missing, 'tables the evidence needs').toEqual([]);
    for (const need of gate.holds) {
      if (typeof need === 'string') expect(code).toContain(need);
      else expect(code).toMatch(need);
    }
  });
});

describe('the evidence query checks are not vacuous (self-test, 049 task 4.4)', () => {
  const GOOD = [
    '// Gate X. A pass is zero rows.',
    'union withsource=Source AppTraces, AppRequests',
    '| where isnotempty(Properties["url.query"]) or Message has "secret | text"',
    '| extend EventName = tostring(Properties["event.name"])',
    '| summarize Rows = count(), WithText = countif(isnotempty(tostring(Message))) by EventName',
  ].join('\n');

  it('accepts a query that filters on free text and returns counts', () => {
    expect(tableProblems(GOOD)).toEqual([]);
    expect(nameProblems('x.kql', GOOD)).toEqual([]);
    expect(outputProblems(GOOD)).toEqual([]);
  });

  it.each([
    ['an undeclared table', GOOD.replace('AppRequests', 'AppPageViews'), 'table AppPageViews'],
    ['no table', 'print x = 1', 'reads no table'],
  ])('refuses %s', (_label, text, problem) => {
    expect(tableProblems(text)).toEqual([problem]);
  });

  it.each([
    ['a telemetry name', GOOD.replace('secret | text', 'catalog.security.not_declared')],
    ['a property key', GOOD.replace('"event.name"', '"user.email"')],
    ['a dotted property', GOOD.replace('Properties["event.name"]', 'Properties.whatever')],
  ])('refuses %s that is not declared', (_label, text) => {
    expect(nameProblems('x.kql', text)).toHaveLength(1);
  });

  it.each([
    ['whole rows', 'AppTraces\n| where Message has "x"\n| take 5'],
    ['a text column', 'AppTraces | project TimeGenerated, Message'],
    ['a renamed text column', 'AppTraces | extend T = Message | project T'],
    ['a grouped text column', 'AppExceptions | summarize count() by OuterMessage'],
    ['a sampled text column', 'ContainerAppConsoleLogs | summarize take_any(Log)'],
    ['a text property', 'AppTraces | project X = Properties["exception.message"]'],
    ['the whole property bag', 'AppTraces | project Properties'],
    ['every column', 'AppTraces | summarize arg_max(TimeGenerated, *) by OperationId'],
    ['text from a joined query', 'AppTraces | join (AppExceptions | project Details) on X | count'],
    ['whole rows after a bound summary', 'let n = AppTraces | count;\nAppRequests | take n'],
  ])('refuses a query that returns %s', (_label, text) => {
    expect(outputProblems(text)).not.toEqual([]);
  });
});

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
 * - The sandbox gates are in the runbook and the production gates in the checklist
 *   (`PRODUCTION_GATES`), and the checklist continues the runbook's order.
 * - A runbook gate that production repeats says so with the sentence
 *   "Per environment." in its Gate cell; no other gate does.
 * - An `Evidence` cell never names a gate that runs later, and an `Evidence` cell of
 *   the checklist names no other gate: each production row has its own evidence.
 * - Ordering rules (by `Order`): `G-SECOND-HUMAN` is the first gate of all (Q49:
 *   "first, before the workflow is enabled or any `plan-*` or `deploy-*` run");
 *   `G-DB-CREATEROLE-REHEARSAL` is the first of the `G-DB-*` gates that touch the server (Risks:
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
 * `049` (tasks 3.1 and 3.2, its design D5 and D6) amends that list without editing
 * it: `SPLITS` replaces a gate whose evidence comes from two moments with two gates,
 * `ADDED` holds the gates `046` did not hand over, and `REPEATED` adds one `-PROD`
 * gate per gate production proves again. The order
 * is held as data in `DEPENDENCIES`: which gates a gate needs first, and why.
 *
 * Production symbols expected: none (the change is the two Markdown documents).
 */
import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  allRows,
  CHECKLIST,
  DOCS,
  gateIdsIn,
  gateTables,
  PLACEHOLDER,
  repoFile,
  type Row,
  RUNBOOK,
  toRow,
} from './__fixtures__/release-tables.js';

const DESIGN =
  'openspec/changes/archive/2026-12-21-046-azure-deployment-and-first-release/design.md';

/**
 * Design bullet heading of `046` (bold text, whitespace collapsed) to the gate ids it
 * yields, before the amendments of `049` (`SPLITS`, `ADDED`, `REPEATED`).
 */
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

/** `049` D5: a gate whose evidence comes from two moments becomes two gates. */
const SPLITS: Record<string, readonly [string, string]> = {
  'G-APPLY-SANDBOX': ['G-APPLY-SANDBOX-INFRASTRUCTURE', 'G-APPLY-SANDBOX-WORKLOADS'],
  'G-APPLY-PRODUCTION': ['G-APPLY-PRODUCTION-INFRASTRUCTURE', 'G-APPLY-PRODUCTION-WORKLOADS'],
  'G-DB-CREATEROLE-REHEARSAL': ['G-DB-CREATEROLE-REHEARSAL', 'G-DB-FIRST-MIGRATION'],
  'G-DB-ROLE-PASSWORDS': ['G-DB-ROLE-PASSWORDS', 'G-DB-ROLE-PASSWORDS-SET'],
  'G-EMAIL-SMTP-CREDENTIAL': ['G-EMAIL-SMTP-CREDENTIAL', 'G-EMAIL-SMTP-ROTATION'],
  'G-EMAIL-SMTP-SMOKE': ['G-EMAIL-SMTP-SMOKE', 'G-EMAIL-INVITATION'],
};

/**
 * Gates that are not in `046`'s "Gates handed to `049`": they come from `049` itself.
 * `G-DELETE-LOCKS` is `049` Q26: the locks of `046` D4 on what the first apply creates.
 */
const ADDED: readonly string[] = ['G-DELETE-LOCKS'];

const prod = (ids: readonly string[]): string[] => ids.map((id) => `${id}-PROD`);

/** The gates of `049` D6 that production repeats, by its groups. */
const REPEATED_INFRASTRUCTURE = [
  'G-DELETE-LOCKS',
  'G-STATE-DECRYPTED-INSPECTION',
  'G-PEER-ENCRYPTION-NO-DRIFT',
  'G-ENTRA-DB-ADMIN',
  'G-DNS-CERTIFICATE',
  'G-PRIVATE-LINK-APPROVAL',
  'G-PLAT-DEFENDER',
  'G-TEL-ACTIVITY-LOG-EXPORT',
  'G-PLAT-OPERATOR-PATH-PIM',
];
/** Step 3 of D5, the same in both environments. */
const SECRETS = [
  'G-DB-ROLE-PASSWORDS',
  'G-DB-CREATEROLE-REHEARSAL',
  'G-DB-ROLE-PASSWORDS-SET',
  'G-EMAIL-SMTP-CREDENTIAL',
];
/** What D6 repeats once the workloads run on a migrated database. */
const REPEATED_RUNNING = [
  'G-INGRESS-N8',
  'G-DB-RUNTIME-ROLE-ATTRIBUTES',
  'G-COLLECTOR-INGESTION',
  'G-PLAT-BOOTSTRAP-CLI-JIT',
  'G-DB-USER-BACKFILL-RECONCILE',
  'G-EMAIL-SMTP-SMOKE',
  'G-EMAIL-SPF-DKIM-DMARC',
  'G-EMAIL-TRACKING-OFF',
  'G-EDGE-TLS-HSTS',
  'G-EDGE-DNS-DDOS',
  'G-EDGE-XFF-SPOOF',
  'G-EDGE-HEADERS',
  'G-NEG-VAULT-PG-REGISTRY',
  'G-NEG-HOST-SPOOF-COLLECTOR',
  'G-NEG-DEFAULT-DOMAIN',
  'G-NEG-WAF-PAYLOAD',
  'G-TEL-RECORDS-RETENTION',
  'G-TEL-ALERT-QUERIES-TEST-ALERT',
];
const REPEATED: readonly string[] = [...REPEATED_INFRASTRUCTURE, ...SECRETS, ...REPEATED_RUNNING];

/** Every gate: `046`'s, split by `049`, the ones `049` adds, and the production repeats. */
const GATES: readonly string[] = [
  ...Object.values(GROUPS)
    .flat()
    .flatMap((id) => SPLITS[id] ?? [id]),
  ...ADDED,
  ...prod(REPEATED),
];

/** The gates of the checklist; every other gate is the runbook's. A valid order. */
const PRODUCTION_GATES: readonly string[] = [
  'G-ID-VISMA-PRODUCTION-CLIENT',
  'G-HA-ZONE-REDUNDANT-RETRY',
  'G-APPLY-PRODUCTION-INFRASTRUCTURE',
  ...prod(REPEATED_INFRASTRUCTURE),
  ...prod(SECRETS),
  'G-APPLY-PRODUCTION-WORKLOADS',
  'G-REL-MIGRATIONS-0016-0018',
  ...prod(REPEATED_RUNNING),
  'G-PLAT-BREAK-GLASS-OFFBOARDING',
  'G-REL-WARNING-BEFORE-PURGE',
  'G-REL-PURGE-WINDOW',
  'G-REL-FULL-SSA',
  'G-MOUNT-PRODUCTION',
];

/** The steps of D5's sandbox order; the lists hold the gates D5 places in each step. */
const INPUTS = [
  'G-SECOND-HUMAN',
  'G-BOOTSTRAP',
  'G-STATE-STORAGE-CONTROLS',
  'G-EMAIL-RELAY-VENDOR',
  'G-DEPLOY-ENABLED',
];
const CREATED_BY_INFRASTRUCTURE = [
  ...REPEATED_INFRASTRUCTURE,
  'G-T12-DRS-2-2',
  'G-RWF-PLAN-DECRYPT',
];
const RUNNING = [
  'G-INGRESS-N8',
  'G-RWF-YQ-V4',
  'G-RWF-ARTIFACT-VERSIONS',
  'G-RWF-DIGEST-MATCH',
  'G-RWF-RELEASE-IDENTITY-ROLES',
  'G-RWF-EXECUTION-STATUS-NAMES',
  'G-RWF-YAML-UPDATE-KEEPS-SECRETS',
  'G-RWF-HEALTHZ-FRONT-DOOR',
  'G-DB-ROLE-ROTATION',
  'G-DB-MIGRATE-REFUSES-RUNTIME-URL',
  'G-DB-RUNTIME-ROLE-ATTRIBUTES',
  'G-JOB-MAINTENANCE-NO-OVERRIDE',
  'G-JOB-ENV-VARS-CONTAINER-NAME',
  'G-JOB-ENV-VARS-MERGE',
  'G-COLLECTOR-INGESTION',
  'G-COLLECTOR-OUTAGE-QUEUE',
];
/** They open step 5: they create the first organization and user (Q30). */
const FIRST_USER = ['G-PLAT-BOOTSTRAP-CLI-JIT', 'G-DB-USER-BACKFILL-RECONCILE'];
/** The two telemetry gates that need a user: a sign-in, and a Cerbos decision (Q30). */
const NEED_A_USER = ['G-TEL-NO-THIRD-PARTY-ERROR-TEXT', 'G-TEL-RECORDS-RETENTION'];
const UNMOUNTED = [
  ...FIRST_USER,
  'G-EDGE-TLS-HSTS',
  'G-EDGE-DNS-DDOS',
  'G-EDGE-XFF-SPOOF',
  'G-EDGE-HEADERS',
  'G-EDGE-REPLICA-BUDGETS',
  'G-NEG-VAULT-PG-REGISTRY',
  'G-NEG-HOST-SPOOF-COLLECTOR',
  'G-NEG-DEFAULT-DOMAIN',
  'G-NEG-WAF-PAYLOAD',
  'G-TEL-NO-THIRD-PARTY-ERROR-TEXT',
  'G-TEL-NO-CLIENT-ADDRESS-URL-QUERY',
  'G-TEL-RECORDS-RETENTION',
  'G-TEL-COLLECTOR-ABSENCE-ALERT',
  'G-TEL-ALERT-QUERIES-TEST-ALERT',
  'G-TEL-KQL-EXPORT-TIMED',
  'G-EMAIL-SMTP-SMOKE',
  'G-EMAIL-SMTP-ROTATION',
  'G-EMAIL-SPF-DKIM-DMARC',
  'G-EMAIL-TRACKING-OFF',
  'G-ID-TEST-ENVIRONMENT-RUN',
  'G-ID-LOGOUT-JWT-TYP',
  'G-ID-SID-SUB-DECISION',
  'G-ID-SSO-BACKCHANNEL-SCANS',
  'G-ID-044-GATE-1',
  'G-ID-044-GATE-3',
  'G-T12-UNFILLED-ITEMS',
];
/** D5 names no step for these two: they are only bound by `DEPENDENCIES` and the mount. */
const ANY_STEP = ['G-JOB-BACKFILL-SIDECAR', 'G-EMAIL-DATA-LOCATION-RETENTION'];
const ROUTE_BOUND = ['G-EMAIL-INVITATION', 'G-LOAD-I5', 'G-DAST-ZAP-SANDBOX'];

/** One valid global order. The documents may use another one that keeps `DEPENDENCIES`. */
const REFERENCE_ORDER: readonly string[] = [
  ...INPUTS,
  'G-T12-PLAN-IDENTITY-READER',
  'G-APPLY-SANDBOX-INFRASTRUCTURE',
  ...CREATED_BY_INFRASTRUCTURE,
  ...SECRETS,
  'G-APPLY-SANDBOX-WORKLOADS',
  'G-DB-FIRST-MIGRATION',
  ...RUNNING,
  ...UNMOUNTED,
  ...ANY_STEP,
  'G-MOUNT-SANDBOX',
  ...ROUTE_BOUND,
  ...PRODUCTION_GATES,
];

interface Dependency {
  gates: readonly string[];
  after: readonly string[];
  why: string;
}

/** `049` D5 and D6: each of `gates` comes after every one of `after`. */
const DEPENDENCIES: readonly Dependency[] = [
  // Step 1, inputs.
  {
    gates: ['G-STATE-STORAGE-CONTROLS'],
    after: ['G-BOOTSTRAP'],
    why: 'the bootstrap creates the state storage',
  },
  {
    gates: ['G-DEPLOY-ENABLED'],
    after: INPUTS.filter((id) => id !== 'G-DEPLOY-ENABLED'),
    why: 'the workflow is enabled last, once its identities, state and inputs exist',
  },
  // Step 2, infrastructure.
  {
    gates: ['G-T12-PLAN-IDENTITY-READER'],
    after: INPUTS,
    why: 'the plan job runs only in an enabled workflow, with its inputs',
  },
  {
    gates: ['G-APPLY-SANDBOX-INFRASTRUCTURE'],
    after: ['G-T12-PLAN-IDENTITY-READER'],
    why: 'the apply applies the file the plan identity produced',
  },
  {
    gates: CREATED_BY_INFRASTRUCTURE,
    after: ['G-APPLY-SANDBOX-INFRASTRUCTURE'],
    why: 'they inspect what the infrastructure apply created',
  },
  // Step 3, secrets.
  {
    gates: SECRETS,
    after: CREATED_BY_INFRASTRUCTURE,
    why: 'the role and the secrets need the server, the vault and a verified operator path',
  },
  {
    gates: ['G-DB-CREATEROLE-REHEARSAL'],
    after: ['G-DB-ROLE-PASSWORDS'],
    why: 'the admin file sets the generated password of the migration role (D11)',
  },
  {
    gates: ['G-DB-ROLE-PASSWORDS-SET'],
    after: ['G-DB-CREATEROLE-REHEARSAL', 'G-DB-ROLE-PASSWORDS'],
    why: 'the migration role creates the runtime roles with the generated passwords (D11)',
  },
  // Step 4, workloads.
  {
    gates: ['G-APPLY-SANDBOX-WORKLOADS'],
    after: SECRETS,
    why: 'the workloads read their secrets, and the API checks its database roles, at start (D11)',
  },
  {
    gates: ['G-DB-FIRST-MIGRATION'],
    after: ['G-APPLY-SANDBOX-WORKLOADS'],
    why: 'the migration job is a workload',
  },
  {
    gates: [...RUNNING, 'G-JOB-BACKFILL-SIDECAR'],
    after: ['G-DB-FIRST-MIGRATION'],
    why: 'they observe a release, which migrates the database before it updates the API',
  },
  // Step 5, everything provable with the routes unmounted.
  { gates: UNMOUNTED, after: RUNNING, why: 'they observe a platform that already runs' },
  {
    gates: NEED_A_USER,
    after: FIRST_USER,
    why: 'one forces a sign-in, the other reads a decision no anonymous request produces (Q30)',
  },
  {
    gates: UNMOUNTED.filter((id) => ![...FIRST_USER, ...NEED_A_USER].includes(id)),
    after: FIRST_USER,
    why: 'the bootstrap CLI, the backfill and the reconcile open step 5 (Q30)',
  },
  {
    gates: ['G-EMAIL-SMTP-ROTATION', 'G-EMAIL-SPF-DKIM-DMARC', 'G-EMAIL-TRACKING-OFF'],
    after: ['G-EMAIL-SMTP-SMOKE'],
    why: 'the smoke is the first send, and the received message is their evidence',
  },
  {
    gates: ['G-DB-USER-BACKFILL-RECONCILE'],
    after: ['G-PLAT-BOOTSTRAP-CLI-JIT'],
    why: 'the bootstrap CLI creates the first organization and user',
  },
  {
    gates: ['G-ID-SID-SUB-DECISION'],
    after: ['G-ID-TEST-ENVIRONMENT-RUN'],
    why: 'the decision is taken from the evidence of that run',
  },
  // Step 6, the mount.
  {
    gates: ['G-MOUNT-SANDBOX'],
    after: [
      ...INPUTS,
      'G-T12-PLAN-IDENTITY-READER',
      'G-APPLY-SANDBOX-INFRASTRUCTURE',
      ...CREATED_BY_INFRASTRUCTURE,
      ...SECRETS,
      'G-APPLY-SANDBOX-WORKLOADS',
      'G-DB-FIRST-MIGRATION',
      ...RUNNING,
      ...UNMOUNTED,
      ...ANY_STEP,
    ],
    why: 'the mount needs every gate that can be proven with the routes unmounted (Q15)',
  },
  // Step 7, only what needs the routes.
  { gates: ROUTE_BOUND, after: ['G-MOUNT-SANDBOX'], why: 'they call routes the mount creates' },
  // Production.
  {
    gates: ['G-APPLY-PRODUCTION-INFRASTRUCTURE'],
    after: ['G-ID-VISMA-PRODUCTION-CLIENT', 'G-HA-ZONE-REDUNDANT-RETRY'],
    why: 'the client id and the high-availability mode are inputs of its plan',
  },
  {
    gates: prod(REPEATED_INFRASTRUCTURE),
    after: ['G-APPLY-PRODUCTION-INFRASTRUCTURE'],
    why: 'they inspect what the infrastructure apply created',
  },
  {
    gates: prod(SECRETS),
    after: prod(REPEATED_INFRASTRUCTURE),
    why: 'the role and the secrets need the server, the vault and a verified operator path',
  },
  {
    gates: ['G-DB-CREATEROLE-REHEARSAL-PROD'],
    after: ['G-DB-ROLE-PASSWORDS-PROD'],
    why: 'the admin file sets the generated password of the migration role (D11)',
  },
  {
    gates: ['G-DB-ROLE-PASSWORDS-SET-PROD'],
    after: prod(['G-DB-CREATEROLE-REHEARSAL', 'G-DB-ROLE-PASSWORDS']),
    why: 'the migration role creates the runtime roles with the generated passwords (D11)',
  },
  {
    gates: ['G-APPLY-PRODUCTION-WORKLOADS'],
    after: prod(SECRETS),
    why: 'the workloads read their secrets, and the API checks its database roles, at start (D11)',
  },
  {
    gates: ['G-REL-MIGRATIONS-0016-0018'],
    after: ['G-APPLY-PRODUCTION-WORKLOADS'],
    why: 'the migration job is a workload; this is the first one of production (D6)',
  },
  {
    gates: [...prod(REPEATED_RUNNING), 'G-REL-WARNING-BEFORE-PURGE'],
    after: ['G-REL-MIGRATIONS-0016-0018'],
    why: 'they observe a release, which migrates the database before it updates the API',
  },
  {
    gates: prod(['G-EMAIL-SPF-DKIM-DMARC', 'G-EMAIL-TRACKING-OFF']),
    after: ['G-EMAIL-SMTP-SMOKE-PROD'],
    why: 'the received message is their evidence',
  },
  {
    gates: ['G-DB-USER-BACKFILL-RECONCILE-PROD'],
    after: ['G-PLAT-BOOTSTRAP-CLI-JIT-PROD'],
    why: 'the bootstrap CLI creates the first organization and user',
  },
  {
    gates: ['G-TEL-RECORDS-RETENTION-PROD'],
    after: ['G-PLAT-BOOTSTRAP-CLI-JIT-PROD'],
    why: 'it reads a decision no anonymous request produces (Q30)',
  },
  {
    gates: ['G-REL-FULL-SSA'],
    after: PRODUCTION_GATES.filter((id) => id !== 'G-REL-FULL-SSA' && id !== 'G-MOUNT-PRODUCTION'),
    why: 'it assesses the deployed state, with only the mount left',
  },
];

/** Evidence a gate cannot show at its place, because a later gate produces it (D5). */
const LATER_EVIDENCE: [string, RegExp, string][] = [
  ['G-DB-CREATEROLE-REHEARSAL', /\bmigration\b/i, 'G-DB-FIRST-MIGRATION'],
  // `049` D11: this gate only generates and stores the passwords; it touches no server.
  [
    'G-DB-ROLE-PASSWORDS',
    /\bcurrent_user\b|\bsessions?\b|\bsign(?:s|ed)? in\b|\bpg_roles\b|\bpsql\b/i,
    'G-DB-CREATEROLE-REHEARSAL',
  ],
  // `049` D11: the runtime roles get their passwords before any workload or migration exists.
  ['G-DB-ROLE-PASSWORDS-SET', /`full`|\bmigrations?\b/i, 'G-DB-FIRST-MIGRATION'],
  ['G-EMAIL-SMTP-CREDENTIAL', /\brotation\b|\brevoked\b/i, 'G-EMAIL-SMTP-ROTATION'],
  ['G-EMAIL-SMTP-SMOKE', /\binvitation\b|\brevoked\b/i, 'G-EMAIL-INVITATION'],
  ['G-EMAIL-TRACKING-OFF', /\binvitation\b/i, 'G-EMAIL-INVITATION'],
];

/** What some rows must say in their own text (Gate, Owner and Evidence cells joined). */
const ROW_TEXT: [string, string, RegExp[]][] = [
  // `049` D11: the two reviewed SQL files, in both environments.
  ...['', '-PROD'].flatMap((env): [string, string, RegExp[]][] => [
    [
      'the CREATEROLE rehearsal, with the admin file',
      `G-DB-CREATEROLE-REHEARSAL${env}`,
      [/\bCREATEROLE\b/, /\btayzu_migrator\b/, /`scripts\/rehearsal\/database-admin\.sql`/],
    ],
    [
      'the runtime roles and passwords set by the migration role, with the role file',
      `G-DB-ROLE-PASSWORDS-SET${env}`,
      [/\btayzu_migrator\b/, /`scripts\/rehearsal\/database-roles\.sql`/],
    ],
  ]),
  [
    'the role passwords generated in the operator path at 128 bits or more and never pasted (N22)',
    'G-DB-ROLE-PASSWORDS',
    [/operator path/i, /\b128\b/, /never pasted/i, /Key Vault/],
  ],
  [
    'the forced constraint and its removal, in the sandbox only (049 Q30)',
    'G-TEL-NO-THIRD-PARTY-ERROR-TEXT',
    [
      /CHECK \(false\) NOT VALID/,
      /\bauth\.session\b/,
      /\btayzu_migrator\b/,
      /\bdrop(?:s|ped)?\b|\bremov(?:e|es|ed|al)\b/i,
      /\bsandbox only\b|\bonly in the sandbox\b/i,
    ],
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
  // `049` D2, D4 and D5: the two applies of each environment and the split gates.
  ...['SANDBOX', 'PRODUCTION'].flatMap((env): [string, string, RegExp[]][] => [
    [
      'the infrastructure dispatch, with the workloads off',
      `G-APPLY-${env}-INFRASTRUCTURE`,
      [/`infrastructure`/, /\bworkload_secrets_ready\b/, /\bfalse\b/],
    ],
    [
      'the full dispatch, with the workloads on',
      `G-APPLY-${env}-WORKLOADS`,
      [/`full`/, /\bworkload_secrets_ready\b/, /\btrue\b/],
    ],
  ]),
  [
    'the received invitation and the revoked-credential alert',
    'G-EMAIL-INVITATION',
    [/invitation/i, /revoked/i, /alert/i],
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

const EMAIL_GATES = GATES.filter((id) => id.startsWith('G-EMAIL-'));

/** The gate ids of `046` that `050` removes (ACS onboarding, the ACS role, the ACS smoke test). */
const ACS_GATES = ['G-EMAIL-ACS-ONBOARDING', 'G-EMAIL-SENDER-ROLE', 'G-EMAIL-ACS-SMOKE'] as const;
const show = (r: Row): string => `${r.file}: | ${r.orderCell} | ${r.gate} |`;

/** `gate` before a gate it needs, or either one missing, with the reason. */
function dependencyViolations(rows: readonly Row[]): string[] {
  const order = new Map(rows.map((r) => [r.id, r.order]));
  return DEPENDENCIES.flatMap(({ gates, after, why }) =>
    gates.flatMap((gate) =>
      after
        .filter((needed) => !((order.get(needed) ?? Number.NaN) < (order.get(gate) ?? Number.NaN)))
        .map((needed) => `${gate} must come after ${needed}: ${why}`),
    ),
  );
}

/** The runbook's gates after the sandbox mount; `undefined` when the mount is missing. */
function afterSandboxMount(rows: readonly Row[]): (string | undefined)[] | undefined {
  const mount = rows.find((r) => r.id === 'G-MOUNT-SANDBOX');
  return mount && rows.filter((r) => r.file === RUNBOOK && r.order > mount.order).map((r) => r.id);
}

/** Evidence that a later gate produces: named by its id, or by what it shows. */
function laterEvidence(rows: readonly Row[]): string[] {
  const order = new Map(rows.map((r) => [r.id, r.order]));
  const byId = rows.flatMap((r) =>
    gateIdsIn(r.evidence)
      .filter((id) => (order.get(id) ?? 0) > r.order)
      .map((id) => `${r.id ?? '?'} reads ${id}`),
  );
  const byText = LATER_EVIDENCE.flatMap(([id, pattern, producer]) =>
    rows
      .filter((r) => (r.id === id || r.id === `${id}-PROD`) && pattern.test(r.evidence))
      .map((r) => `${r.id ?? '?'} reads ${producer}`),
  );
  return [...byId, ...byText];
}

/**
 * The rows that still tell the order before `049` D11: a second `full` dispatch, or runtime
 * roles that the first migration creates.
 */
function rolesAfterMigration(rows: readonly Row[]): string[] {
  return rows
    .filter((r) =>
      /`full`[^.]*\bagain\b|\bsecond `full`|\broles? (?:that )?the first migration creates?d?\b|\bruntime roles do not exist yet\b/i.test(
        r.text,
      ),
    )
    .map((r) => r.id ?? show(r));
}

/** The production rows whose evidence is another row's: a named gate or "each repeated step". */
function delegatedEvidence(rows: readonly Row[]): string[] {
  return rows
    .filter(
      (r) =>
        r.file === CHECKLIST &&
        (gateIdsIn(r.evidence).some((id) => id !== r.id) ||
          /\brepeated (?:step|gate|row)s?\b|\bthe (?:rehearsal )?runbook\b/i.test(r.evidence)),
    )
    .map((r) => r.id ?? show(r));
}

/** The clauses that put a lock on a resource group without denying it (`046` Q94). */
function resourceGroupLocks(text: string): string[] {
  return text
    .split(/[.;:]\s|\),?\s/)
    .filter((c) => /resource groups?\b/i.test(c) && /\block\b/i.test(c))
    .filter((c) => !/\b(?:no|not|none|never|without)\b/i.test(c));
}

/**
 * The clauses that ask the bootstrap for a lock it cannot set (`049` Q26): on anything the
 * first apply creates, or "of D4". Only the state storage account and the bootstrap key
 * vault exist by then. A denial, or a pointer to `G-DELETE-LOCKS`, is accepted.
 */
function locksBeforeTheirResource(text: string): string[] {
  return text
    .split(/[.;:]\s|\),?\s/)
    .filter((c) => /\blocks?\b/i.test(c) && !/\b(?:no|not|none|never|without)\b/i.test(c))
    .filter((c) => !gateIdsIn(c).includes('G-DELETE-LOCKS'))
    .filter((c) =>
      /\bworkspace\b|\bLog Analytics\b|\bPostgreSQL\b|\bdatabase\b|\bvault\b|\bD4\b/i.test(
        c.replace(/\bbootstrap(?:'s)?(?: own)? key vault\b/gi, ''),
      ),
    );
}

/** The gates whose Gate cell carries the sentence "Per environment.". */
const perEnvironment = (rows: readonly Row[]): (string | undefined)[] =>
  rows.filter((r) => /(?:^|[.\s])Per environment\.(?:\s|$)/.test(r.gate)).map((r) => r.id);

/** Synthetic documents: one row per id, in the given order. */
const rowsFor = (ids: readonly string[]): Row[] =>
  ids.map((id, i) =>
    toRow(PRODUCTION_GATES.includes(id) ? CHECKLIST : RUNBOOK, [
      String(i + 1),
      `\`${id}\` What it proves.`,
      'Owner',
      'The command output.',
    ]),
  );

/** `ids` with `id` moved right before `target`. */
function movedBefore(ids: readonly string[], id: string, target: string): string[] {
  const rest = ids.filter((other) => other !== id);
  rest.splice(rest.indexOf(target), 0, id);
  return rest;
}

/** Synthetic rows with the evidence of one gate replaced. */
const withEvidence = (id: string, evidence: string): Row[] =>
  rowsFor(REFERENCE_ORDER).map((r) => (r.id === id ? { ...r, evidence } : r));

describe('release checklist and rehearsal runbook (046 task 12.1, amended by 049 tasks 3.1 and 3.2)', () => {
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
    // Every split of `049` amends a gate `046` handed over.
    const handed = Object.values(GROUPS).flat();
    expect(Object.keys(SPLITS).filter((id) => !handed.includes(id))).toEqual([]);
    // Every gate `049` adds is really absent from what `046` handed over.
    expect(ADDED.filter((id) => handed.includes(id) || section.includes(id))).toEqual([]);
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

  it('puts the CREATEROLE rehearsal first among the database gates that touch the server (049 D11)', () => {
    // `G-DB-ROLE-PASSWORDS` only generates and stores the passwords, so it may come before.
    const others = (ids: readonly string[]): string[] =>
      ids.filter(
        (id) =>
          id.startsWith('G-DB-') &&
          !['G-DB-CREATEROLE-REHEARSAL', 'G-DB-ROLE-PASSWORDS'].includes(id),
      );
    const first = orderOf('G-DB-CREATEROLE-REHEARSAL');
    const server = others(GATES);
    expect(server.length).toBeGreaterThan(0);
    for (const id of server) expect(first, id).toBeLessThan(orderOf(id));
    const firstProduction = orderOf('G-DB-CREATEROLE-REHEARSAL-PROD');
    const production = others(prod(REPEATED)).filter(
      (id) => !['G-DB-CREATEROLE-REHEARSAL-PROD', 'G-DB-ROLE-PASSWORDS-PROD'].includes(id),
    );
    expect(production.length).toBeGreaterThan(0);
    for (const id of production) expect(firstProduction, id).toBeLessThan(orderOf(id));
  });

  it('the relay vendor gate is the first email gate, every `G-EMAIL-*` gate has an evidence field, and no ACS gate remains', () => {
    const first = orderOf('G-EMAIL-RELAY-VENDOR');
    const email = allRows().filter((r) => r.id?.startsWith('G-EMAIL-'));
    // Exactly the email gates of `050`, split and repeated by `049`, each once.
    expect(email.map((r) => r.id).sort()).toEqual([...EMAIL_GATES].sort());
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

  it('keeps the sandbox gates in the runbook and the production gates in the checklist, which continues the order', () => {
    const production = gateTables(CHECKLIST).flat();
    const sandbox = gateTables(RUNBOOK).flat();
    expect(production.map((r) => r.id).sort()).toEqual([...PRODUCTION_GATES].sort());
    expect(Math.max(...sandbox.map((r) => r.order))).toBeLessThan(
      Math.min(...production.map((r) => r.order)),
    );
  });

  it.each(['SANDBOX', 'PRODUCTION'])(
    'The workloads are applied after their secrets exist (%s)',
    (env) => {
      const secrets = env === 'SANDBOX' ? SECRETS : prod(SECRETS);
      const infrastructure = orderOf(`G-APPLY-${env}-INFRASTRUCTURE`);
      const workloads = orderOf(`G-APPLY-${env}-WORKLOADS`);
      for (const id of secrets) {
        expect(infrastructure, `the infrastructure apply before ${id}`).toBeLessThan(orderOf(id));
        expect(orderOf(id), `${id} before the workloads apply`).toBeLessThan(workloads);
      }
    },
  );

  it('orders every gate after the gates it needs (049 D5), and no evidence comes from a later gate', () => {
    const rows = allRows();
    expect(dependencyViolations(rows)).toEqual([]);
    expect(laterEvidence(rows)).toEqual([]);
  });

  it('asks for one `full` dispatch, and for no runtime role from the first migration (049 D11)', () => {
    expect(allRows().length).toBeGreaterThan(0);
    expect(rolesAfterMigration(allRows())).toEqual([]);
  });

  it('Gates that need a user follow the bootstrap', () => {
    const [bootstrap = Number.NaN, backfill = Number.NaN] = FIRST_USER.map(orderOf);
    expect(bootstrap).toBeLessThan(backfill);
    for (const id of UNMOUNTED.filter((gate) => !FIRST_USER.includes(gate))) {
      expect(backfill, `${id} after the first user`).toBeLessThan(orderOf(id));
    }
  });

  it.each([
    ['G-PLAT-BOOTSTRAP-CLI-JIT', NEED_A_USER],
    ['G-PLAT-BOOTSTRAP-CLI-JIT-PROD', ['G-TEL-RECORDS-RETENTION-PROD']],
  ])('The first user is ready before the gates that need one (%s, 049 Q37)', (id, needing) => {
    for (const gate of needing) expect(orderOf(id), gate).toBeLessThan(orderOf(gate));
    const { gate = '', evidence = '' } = rowsOf(id)[0] ?? {};
    for (const p of [
      /\bfirst sign-in\b/i,
      /\b48 hours\b/,
      /\bpassword change\b|\bchang(?:e|es|ing) (?:the|its|their) (?:\w+ )?password\b/i,
      /\bMFA\b/,
      /\benrol/i,
    ])
      expect(gate, `${id} matches ${String(p)}`).toMatch(p);
    // The CLI prints both in that line.
    for (const p of [/\bcompletion line\b/i, /\bpassword\b/i, /\baddress\b/i, /\bremoved\b/i])
      expect(evidence, `${id} evidence matches ${String(p)}`).toMatch(p);
  });

  it('the client address gate asks for every count at zero (049 Q35)', () => {
    const evidence = rowsOf('G-TEL-NO-CLIENT-ADDRESS-URL-QUERY')[0]?.evidence;
    expect(evidence).toMatch(/\bevery count\b[^.]*\bzero\b/i);
    expect(evidence).not.toMatch(/\bboth counts\b/i);
  });

  it('forces no database error in production (049 Q30)', () => {
    const production = gateTables(CHECKLIST).flat();
    expect(production.length).toBeGreaterThan(0);
    expect(production.filter((r) => /CHECK \(false\)/i.test(r.text)).map(show)).toEqual([]);
  });

  it.each(['G-PLAT-OPERATOR-PATH-PIM', 'G-PLAT-OPERATOR-PATH-PIM-PROD'])(
    "%s records the operator group's role on the vault of its environment (049 Q31)",
    (id) => {
      expect(rowsOf(id)[0]?.evidence).toMatch(/\bKey Vault Secrets Officer\b[^.]*\bvault\b/i);
    },
  );

  it('docs/security/secrets.md lists the Key Vault role of the operator group (049 Q31)', () => {
    const assignments = readFileSync(repoFile('docs/security/secrets.md'), 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('|'))
      .map((line) => line.split('|').map((cell) => cell.trim()))
      .filter(([, who = '', role = '']) => /operator group/i.test(who) && /Key Vault/.test(role));
    expect(assignments.map(([, , role]) => role)).toEqual(['Key Vault Secrets Officer']);
    expect(assignments[0]?.[3]).toMatch(/\bvault\b/i);
  });

  it('Only the gates that need the routes follow the sandbox mount', () => {
    expect(afterSandboxMount(allRows())?.sort()).toEqual([...ROUTE_BOUND].sort());
  });

  it('starts production with its Visma Connect client (049 D5)', () => {
    expect(gateTables(CHECKLIST).flat()[0]?.id).toBe('G-ID-VISMA-PRODUCTION-CLIENT');
  });

  it('asks for no delete lock on the resource group of an environment (046 Q94)', () => {
    const [row] = rowsOf('G-BOOTSTRAP');
    expect(row).toBeDefined();
    expect(resourceGroupLocks(row?.gate ?? '')).toEqual([]);
    expect(resourceGroupLocks(row?.evidence ?? '')).toEqual([]);
  });

  it('asks the bootstrap for no lock on what the first apply creates (049 Q26)', () => {
    const [row] = rowsOf('G-BOOTSTRAP');
    expect(row).toBeDefined();
    expect(locksBeforeTheirResource(row?.gate ?? '')).toEqual([]);
    expect(locksBeforeTheirResource(row?.evidence ?? '')).toEqual([]);
  });

  it.each(['G-DELETE-LOCKS', 'G-DELETE-LOCKS-PROD'])(
    '%s names the workspace, the Key Vault and the database server in its Gate cell (049 Q26)',
    (id) => {
      const rows = rowsOf(id);
      expect(rows.map(show), `${id} appears in one row`).toHaveLength(1);
      const gate = rows[0]?.gate ?? '';
      for (const p of [
        /Log Analytics workspace/i,
        /Key Vault/i,
        /PostgreSQL (?:Flexible )?server/i,
      ])
        expect(gate, `${id} matches ${String(p)}`).toMatch(p);
    },
  );

  it('Production repeats the per-environment gates', () => {
    const rows = allRows();
    const repeats = rows.filter((r) => r.id?.endsWith('-PROD'));
    expect(repeats.map((r) => r.id).sort()).toEqual(prod(REPEATED).sort());
    expect(repeats.filter((r) => r.file !== CHECKLIST).map(show)).toEqual([]);
    expect(repeats.filter((r) => PLACEHOLDER.test(r.evidence)).map(show)).toEqual([]);
    expect(repeats.filter((r) => !/\bproduction\b/i.test(r.text)).map(show)).toEqual([]);
    expect(delegatedEvidence(rows), 'evidence delegated to another row').toEqual([]);
    // The runbook marks exactly the gates the checklist repeats.
    expect(perEnvironment(gateTables(RUNBOOK).flat()).sort()).toEqual([...REPEATED].sort());
  });

  it.each(ROW_TEXT)('has %s (%s) saying what the design requires', (_name, id, patterns) => {
    const rows = rowsOf(id);
    expect(rows.map(show), `${id} appears in one row`).toHaveLength(1);
    const text = rows[0]?.text ?? '';
    for (const p of patterns) expect(text, `${id} matches ${String(p)}`).toMatch(p);
  });
});

describe('the order checks find a wrong order', () => {
  it('accepts the reference order, which holds every gate once', () => {
    expect([...REFERENCE_ORDER].sort()).toEqual([...GATES].sort());
    const rows = rowsFor(REFERENCE_ORDER);
    expect(dependencyViolations(rows)).toEqual([]);
    expect(laterEvidence(rows)).toEqual([]);
    expect(delegatedEvidence(rows)).toEqual([]);
    expect(afterSandboxMount(rows)).toEqual(ROUTE_BOUND);
  });

  it.each([
    ['G-APPLY-SANDBOX-WORKLOADS', 'G-DB-ROLE-PASSWORDS'],
    ['G-APPLY-PRODUCTION-WORKLOADS', 'G-EMAIL-SMTP-CREDENTIAL-PROD'],
    ['G-DELETE-LOCKS', 'G-APPLY-SANDBOX-INFRASTRUCTURE'],
    ['G-DB-ROLE-PASSWORDS', 'G-DELETE-LOCKS'],
    ['G-DELETE-LOCKS-PROD', 'G-APPLY-PRODUCTION-INFRASTRUCTURE'],
    ['G-DB-ROLE-PASSWORDS-PROD', 'G-DELETE-LOCKS-PROD'],
    ['G-T12-DRS-2-2', 'G-APPLY-SANDBOX-INFRASTRUCTURE'],
    ['G-RWF-PLAN-DECRYPT', 'G-APPLY-SANDBOX-INFRASTRUCTURE'],
    ['G-DB-CREATEROLE-REHEARSAL', 'G-DB-ROLE-PASSWORDS'],
    ['G-DB-CREATEROLE-REHEARSAL-PROD', 'G-DB-ROLE-PASSWORDS-PROD'],
    ['G-DB-ROLE-PASSWORDS-SET', 'G-DB-CREATEROLE-REHEARSAL'],
    ['G-DB-ROLE-PASSWORDS-SET-PROD', 'G-DB-CREATEROLE-REHEARSAL-PROD'],
    ['G-APPLY-SANDBOX-WORKLOADS', 'G-DB-ROLE-PASSWORDS-SET'],
    ['G-APPLY-PRODUCTION-WORKLOADS', 'G-DB-ROLE-PASSWORDS-SET-PROD'],
    ['G-DB-FIRST-MIGRATION', 'G-APPLY-SANDBOX-WORKLOADS'],
    ['G-INGRESS-N8', 'G-DB-FIRST-MIGRATION'],
    ['G-INGRESS-N8-PROD', 'G-REL-MIGRATIONS-0016-0018'],
    ['G-APPLY-PRODUCTION-INFRASTRUCTURE', 'G-ID-VISMA-PRODUCTION-CLIENT'],
    ['G-DB-USER-BACKFILL-RECONCILE', 'G-PLAT-BOOTSTRAP-CLI-JIT'],
    ['G-TEL-NO-THIRD-PARTY-ERROR-TEXT', 'G-DB-USER-BACKFILL-RECONCILE'],
    ['G-TEL-RECORDS-RETENTION', 'G-DB-USER-BACKFILL-RECONCILE'],
    ['G-TEL-RECORDS-RETENTION-PROD', 'G-PLAT-BOOTSTRAP-CLI-JIT-PROD'],
    ['G-EDGE-TLS-HSTS', 'G-DB-USER-BACKFILL-RECONCILE'],
    ['G-MOUNT-SANDBOX', 'G-ID-TEST-ENVIRONMENT-RUN'],
    ['G-MOUNT-SANDBOX', 'G-ID-SSO-BACKCHANNEL-SCANS'],
    ['G-MOUNT-SANDBOX', 'G-ID-044-GATE-1'],
    ['G-MOUNT-SANDBOX', 'G-ID-044-GATE-3'],
    ['G-LOAD-I5', 'G-MOUNT-SANDBOX'],
  ])('refuses %s placed before %s', (gate, needed) => {
    const violations = dependencyViolations(rowsFor(movedBefore(REFERENCE_ORDER, gate, needed)));
    expect(violations.some((v) => v.startsWith(`${gate} must come after ${needed}:`))).toBe(true);
  });

  it('refuses a missing gate and a fourth gate after the sandbox mount', () => {
    const without = REFERENCE_ORDER.filter((id) => id !== 'G-DB-ROLE-PASSWORDS');
    expect(dependencyViolations(rowsFor(without))).not.toEqual([]);
    const late = movedBefore(REFERENCE_ORDER, 'G-ID-044-GATE-1', 'G-LOAD-I5');
    expect(afterSandboxMount(rowsFor(late))).toContain('G-ID-044-GATE-1');
  });

  it('refuses evidence of a later gate and evidence delegated to another row', () => {
    const invitation = withEvidence('G-EMAIL-TRACKING-OFF', 'The received invitation.');
    expect(laterEvidence(invitation)).toEqual(['G-EMAIL-TRACKING-OFF reads G-EMAIL-INVITATION']);
    const release = withEvidence('G-DB-ROLE-PASSWORDS-SET-PROD', 'The URL of a `full` run.');
    expect(laterEvidence(release)).toEqual([
      'G-DB-ROLE-PASSWORDS-SET-PROD reads G-DB-FIRST-MIGRATION',
    ]);
    const session = withEvidence('G-DB-ROLE-PASSWORDS', 'The output of `select current_user`.');
    expect(laterEvidence(session)).toEqual(['G-DB-ROLE-PASSWORDS reads G-DB-CREATEROLE-REHEARSAL']);
    const named = withEvidence('G-T12-DRS-2-2', 'The output of `G-INGRESS-N8`.');
    expect(laterEvidence(named)).toEqual(['G-T12-DRS-2-2 reads G-INGRESS-N8']);
    for (const evidence of ['As `G-INGRESS-N8`.', 'The evidence of each repeated step.']) {
      expect(delegatedEvidence(withEvidence('G-INGRESS-N8-PROD', evidence))).toEqual([
        'G-INGRESS-N8-PROD',
      ]);
    }
  });

  it('finds a second `full` dispatch and runtime roles that wait for the migration', () => {
    const rowWith = (gate: string): Row[] => [
      toRow(RUNBOOK, ['1', `\`G-INGRESS-N8\` ${gate}`, 'Owner', 'The output.']),
    ];
    for (const gate of [
      'Run the `full` dispatch again if its release stopped.',
      'A second `full` dispatch.',
      'It sets the password of each runtime role that the first migration created.',
      'The runtime roles do not exist yet.',
    ]) {
      expect(rolesAfterMigration(rowWith(gate)), gate).toEqual(['G-INGRESS-N8']);
    }
    expect(rolesAfterMigration(rowWith('One `full` dispatch applies and releases.'))).toEqual([]);
  });

  it('finds a lock asked for on a resource group, and accepts its denial', () => {
    const group =
      'one resource group per environment (`tayzu-<environment>`, with its role assignments';
    expect(resourceGroupLocks(`${group} and \`CanNotDelete\` lock), the vault`)).toHaveLength(1);
    expect(resourceGroupLocks(`${group} and no lock), the vault`)).toEqual([]);
    expect(resourceGroupLocks(`${group}), the vault with its \`CanNotDelete\` lock`)).toEqual([]);
  });

  it('finds a bootstrap lock on what the first apply creates, and accepts the two of the bootstrap', () => {
    const own = '`CanNotDelete` locks on the state storage account and the bootstrap key vault';
    expect(locksBeforeTheirResource(`the identities (Q116), and ${own}.`)).toEqual([]);
    expect(locksBeforeTheirResource(`${own}; the workspace has no lock yet.`)).toEqual([]);
    expect(locksBeforeTheirResource('the delete locks of D2 and D4.')).toHaveLength(1);
    for (const other of [
      'the Log Analytics workspace',
      'the Key Vault',
      'the PostgreSQL server',
      'the database server',
    ]) {
      expect(locksBeforeTheirResource(`${own} and ${other}.`), other).toHaveLength(1);
    }
  });
});

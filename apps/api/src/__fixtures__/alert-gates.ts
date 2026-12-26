/**
 * The alerting gates of `046` design D11 and the checks of task 8.5 ("Every alerting gate has
 * an alert"), for `apps/api/src/infra-alerts.test.ts`. The gate list is the table "Alert rules
 * (D11)" of the design's "Observability contract", copied here row by row (the test never
 * parses `design.md`). The spec scenario (`specs/platform-deployment/spec.md`, requirement
 * "Alerts watch the declared signals"): "WHEN the alert definitions are compared with the list
 * of alerting gates THEN each gate has at least one alert with a severity and the action group,
 * and the policy-violation alert is a trend alert".
 *
 * ## What task 8.5 adds to the 8.4 manifest format (`__fixtures__/alerts-manifest.ts`)
 *
 * The 8.4 reader (`parseAlertsManifest`) is unchanged, so its tests and fixtures stay as they
 * are; these checks apply to `infra/alerts/alerts.json` only.
 *
 * - `action_group`: every alert, of either kind, carries `"action_group": "environment"`, the
 *   one allowed value. D11: "Every rule notifies the environment's action group"; task 8.8 maps
 *   it to the one `azurerm_monitor_action_group` of the environment (`TAYZU_MON_004`).
 * - `frequency` and `window`: every alert, of either kind (8.4 required them on scheduled
 *   queries only), carries both as ISO 8601 durations, the window at least as long as the
 *   frequency, each one a value the azurerm provider accepts for its kind:
 *   - scheduled query rules (`evaluation_frequency`, `window_duration`):
 *     https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/monitor_scheduled_query_rules_alert_v2
 *     (a window of `PT1M` only with a frequency of `PT1M`);
 *   - metric alerts (`frequency`, `window_size`):
 *     https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/monitor_metric_alert
 * - `gate`: one of `GATE_IDS`. The prune row of the table, "Q41 of `048`", is the gate
 *   `048-Q41` (Q98; this change has a Q41 of its own); "Platform" is `Platform`; every other
 *   gate is written as in the table (`G7` ... `G13`, `H2`, `N16`, `D8`, `Q44`). The two
 *   rules of `050`'s "Observability contract" (its "Alert rules" table names no gate) are the
 *   gate `050-EMAIL`, the two of the integrations worker (`004` task 9.3) are the gate
 *   `004-INTEGRATIONS`, and the two of the workflows worker (`006` task 10.4) are `006-WORKFLOWS`.
 * - `query_time_range_override` (optional, scheduled queries only): the rule's query time
 *   range when it differs from its window (Q97: the CSP rule's `P2D`), an ISO 8601 duration the
 *   provider accepts (`PT5M` ... `PT6H`, `P1D`, `P2D`), not shorter than the window.
 *
 * ## The two-day limit (Q96, Q97; D19)
 *
 * A log search alert scans at most two days, whatever its query says
 * (https://learn.microsoft.com/en-us/azure/azure-monitor/alerts/alerts-create-log-alert-rule,
 * "Override query time range"), and only its own time range (the override, else the window).
 * The textual rule over each `.kql`, comments and string literals removed first:
 *
 * - every timespan literal (`15m`, `26h`, `2d`, `2days`, `1.5h`, ...) is at most two days, so
 *   neither `ago(15d)` nor `now() - 15d` passes;
 * - every `ago(...)` argument is a single timespan literal (not a `let` name or an expression,
 *   which this rule could not read), at most the rule's time range.
 *
 * ## The G13 actor rule (Q98)
 *
 * "The G13 rule groups by actor in the query and returns only the number of actors over the
 * threshold, so no actor id reaches the alert's dimensions or its email". Textually, with
 * comments removed: some `summarize` operator of the query has a `by` clause that names the
 * actor attribute key (`tayzu.actor.id`, read from the auth contract's
 * `auth.security.active_organization_rejected`), and the last operator of the last statement
 * is `count`, or a `summarize` with no `by` clause and no actor key whose functions are only
 * `count`, `countif`, `dcount`, `dcountif`, `sum` or `sumif`.
 *
 * ## Row coverage (deterministic)
 *
 * A row is covered when each of its requirements is met by some alert of the row's gate and
 * severity (and of the row's window, when the row's condition names one: "in 15 min", "for
 * 15 min", "in 5 min"). Different alerts of the row may meet different requirements. A
 * requirement is met when one of its options is:
 *
 * - `signals`: a `scheduled_query` alert (D11: "metric alerts cover platform health and the
 *   collector", so a Tayzu signal is read by a query) whose `signals` hold every name and whose
 *   `.kql` names every name (by `telemetryNamesIn`), and whose `.kql` holds every listed
 *   attribute value as a quoted string literal (`"server_error"` or `'server_error'`) and
 *   matches the option's pattern, if any;
 * - `metric`: a `metric` alert whose `metric_namespace` (case-insensitive) and `metric_name`
 *   are the option's;
 * - `table`: a `scheduled_query` alert whose `.kql` reads one of the tables (`kqlTables`);
 * - `mentions`: an alert whose manifest entry or `.kql` contains the text (the job rows, whose
 *   details are task 8.6's);
 * - `any`: any alert of the row's gate and severity (the collector rows, whose details are
 *   task 8.7's).
 *
 * "A / B" in a row (the log event and its metric twin) is read as alternatives; "A, B" as all
 * of them. An `{attribute=value}` qualifier makes the attribute key a name of the option and
 * the value a literal its query holds.
 */
import * as authContract from '../../../../packages/auth/src/telemetry/contract.js';
import * as identityContract from '../../../../packages/auth/src/telemetry/identity-contract.js';
import * as authzContract from '../../../../packages/authz/src/telemetry/contract.js';
import * as catalogContract from '../../../../packages/catalog/src/telemetry/contract.js';
import * as integrationsContract from '../../../../packages/integrations/src/telemetry/contract.js';
import * as workflowsContract from '../../../../packages/workflows/src/telemetry/contract.js';
import { telemetryNamesIn, type AlertDefinition, type AlertsDirectory } from './alerts-manifest.js';
import { kqlTables } from './kql-tables.js';

/** The one value of `action_group` (D11: the environment's one action group). */
export const ACTION_GROUP = 'environment';

/** The gates of the D11 table, as the manifest writes them. */
export const GATE_IDS = [
  'G7',
  'G8',
  'G9',
  'G10',
  'G11',
  'G12',
  'G13',
  'H2',
  '048-Q41',
  'N16',
  'D8',
  'Q44',
  'Platform',
  '050-EMAIL',
  '004-INTEGRATIONS',
  '006-WORKFLOWS',
] as const;

export type GateId = (typeof GATE_IDS)[number];

export type CoverageOption =
  | {
      readonly kind: 'signals';
      readonly names: readonly string[];
      readonly values: readonly string[];
      readonly pattern?: RegExp;
    }
  | { readonly kind: 'metric'; readonly namespace: string; readonly names: readonly string[] }
  | { readonly kind: 'table'; readonly tables: readonly string[] }
  | { readonly kind: 'mentions'; readonly text: string }
  | { readonly kind: 'any' };

export interface Requirement {
  readonly label: string;
  /** Any one option meets the requirement. */
  readonly anyOf: readonly CoverageOption[];
}

export interface GateRow {
  /** A short, unique label for the row. */
  readonly id: string;
  readonly gate: GateId;
  readonly severity: 1 | 2 | 3;
  /** The row's "Condition" column, as written in the design. */
  readonly condition: string;
  /** The window the row's condition names, when it names one. */
  readonly window?: string;
  readonly requirements: readonly Requirement[];
}

function signals(
  names: readonly string[],
  values: readonly string[] = [],
  pattern?: RegExp,
): CoverageOption {
  return pattern === undefined
    ? { kind: 'signals', names, values }
    : { kind: 'signals', names, values, pattern };
}

/** One requirement per name: "A, B, C" needs all of them. */
function eachOf(...names: readonly string[]): Requirement[] {
  return names.map((name) => ({ label: name, anyOf: [signals([name])] }));
}

function metric(namespace: string, ...names: readonly string[]): CoverageOption {
  return { kind: 'metric', namespace, names };
}

const CONTAINER_APPS = 'Microsoft.App/containerApps';
const POSTGRESQL = 'Microsoft.DBforPostgreSQL/flexibleServers';
const KEY_VAULT = 'Microsoft.KeyVault/vaults';
const FRONT_DOOR = 'Microsoft.Cdn/profiles';

/** A 24-hour baseline in the query: `ago(1d)` or `ago(24h)`. */
export const BASELINE_24H = /\bago\(\s*(?:1d|24h)\s*\)/;
/** The rule for "the 2-day baseline" (D8 row, Q97): the query holds `ago(2d)` or `ago(48h)`. */
export const BASELINE_2D = /\bago\(\s*(?:2d|48h)\s*\)/;
/** Q97: the CSP rule's query time range override. */
export const CSP_QUERY_TIME_RANGE = 'P2D';

/** The event the D19 check emits per orphan tenant (Q96), the G10 orphan row's signal. */
export const ORPHAN_MARKER_EVENT = 'catalog.security.org_deletion_orphan_marker';
/** The D19 job, as `infra/workloads.json` names it. */
export const ORPHAN_CHECK_JOB = 'tayzu-orphan-marker-check';

/** `050` "Observability contract": the SMTP adapter's failure counter and its class attribute. */
export const EMAIL_PROVIDER_FAILURES = 'tayzu.identity.email.provider_failures';
export const EMAIL_FAILURE_CLASS = 'tayzu.identity.email.failure_class';
/** `050`: the two alert rules, by manifest name, and the Sev 2 rule's per-environment threshold. */
export const EMAIL_PROVIDER_ALERTS = {
  authentication: { name: 'email-provider-authentication', severity: 1 },
  failures: { name: 'email-provider-failures', severity: 2 },
} as const;
export const EMAIL_FAILURE_THRESHOLD_VARIABLE = 'email_provider_failure_threshold';
/** The orchestrator default of the threshold (tuned in `049`). */
export const EMAIL_FAILURE_THRESHOLD_DEFAULT = 5;

/** `004` task 9.3: how long the oldest run or event waits, and the silence of the worker. */
export const INTEGRATIONS_QUEUE_AGE = 'tayzu.integrations.queue.age';
export const INTEGRATIONS_ALERTS = {
  queueAge: 'integrations-queue-age',
  telemetryAbsent: 'integrations-worker-telemetry-absent',
} as const;

/** `006` task 10.4: how long the oldest work that is due waits, and the silence of its worker. */
export const WORKFLOWS_QUEUE_AGE = 'tayzu.workflows.queue.age';
export const WORKFLOWS_ALERTS = {
  queueAge: 'workflows-queue-age',
  telemetryAbsent: 'workflows-worker-telemetry-absent',
} as const;

/** The actor attribute key of `auth.security.active_organization_rejected` (G13, Q98). */
export const ACTOR_ATTRIBUTE: string = (() => {
  const event = authContract.LOG_EVENTS.find(
    ({ name }) => name === 'auth.security.active_organization_rejected',
  );
  const key = event?.attributes.find((attribute) => attribute.endsWith('.actor.id'));
  if (key === undefined) {
    throw new Error('auth.security.active_organization_rejected declares no actor id attribute');
  }
  return key;
})();

/**
 * The rows of "Alert rules (D11)" (design "Observability contract"), in the table's order.
 * The shortened names of the table (`credential_rotation_incomplete`, ...) are written out
 * with their `catalog.security.` prefix.
 */
export const GATE_ROWS: readonly GateRow[] = [
  {
    id: 'G7 context rejections',
    gate: 'G7',
    severity: 2,
    condition: 'rate above threshold in 15 min',
    window: 'PT15M',
    requirements: eachOf('tayzu.catalog.context.rejections'),
  },
  {
    id: 'G7 reserved identifier denied',
    gate: 'G7',
    severity: 2,
    condition: 'any in 15 min',
    window: 'PT15M',
    requirements: eachOf('catalog.security.reserved_identifier_denied'),
  },
  {
    id: 'G7 validation failures',
    gate: 'G7',
    severity: 3,
    condition: 'spike over the 24 h baseline',
    requirements: [
      {
        label: 'tayzu.catalog.validation.failures over a 24 h baseline',
        anyOf: [signals(['tayzu.catalog.validation.failures'], [], BASELINE_24H)],
      },
    ],
  },
  {
    id: 'G7 server errors',
    gate: 'G7',
    severity: 2,
    condition: 'rate above threshold in 15 min',
    window: 'PT15M',
    requirements: [
      {
        label: 'tayzu.catalog.operation.duration with tayzu.catalog.outcome=server_error',
        anyOf: [
          signals(['tayzu.catalog.operation.duration', 'tayzu.catalog.outcome'], ['server_error']),
        ],
      },
    ],
  },
  {
    id: 'G8 identity failures',
    gate: 'G8',
    severity: 1,
    condition: 'any',
    requirements: eachOf(
      'catalog.security.sso_link_shed',
      'catalog.security.credential_rotation_incomplete',
      'catalog.security.sso_link_marker_failed',
      'catalog.security.invitation_accept_compensation_failed',
      'catalog.security.accepting_session_revocation_failed',
    ),
  },
  {
    id: 'G8 principal rejected',
    gate: 'G8',
    severity: 2,
    condition: 'volume',
    requirements: [
      {
        label: 'catalog.security.principal_rejected / tayzu.identity.principal_rejections',
        anyOf: [
          signals(['catalog.security.principal_rejected']),
          signals(['tayzu.identity.principal_rejections']),
        ],
      },
    ],
  },
  {
    id: 'G8 invitation consume conflict',
    gate: 'G8',
    severity: 2,
    condition: 'any',
    requirements: [
      {
        label: 'catalog.security.invitation_acceptance_denied with reason consume_conflict',
        anyOf: [
          signals(
            [
              'catalog.security.invitation_acceptance_denied',
              'tayzu.identity.invitation.denial_reason',
            ],
            ['consume_conflict'],
          ),
        ],
      },
    ],
  },
  {
    id: 'G9 recovery email suppressed',
    gate: 'G9',
    severity: 2,
    condition: 'per reason volume; provider_failure and dependency_failure any',
    requirements: [
      {
        label:
          'catalog.security.recovery_email_suppressed by reason (recipient_cap, ip_cap, global_cap, provider_failure, dependency_failure)',
        anyOf: [
          signals(
            ['catalog.security.recovery_email_suppressed', 'tayzu.identity.recovery.suppression'],
            ['recipient_cap', 'ip_cap', 'global_cap', 'provider_failure', 'dependency_failure'],
          ),
        ],
      },
    ],
  },
  {
    id: 'G9 password reset denied',
    gate: 'G9',
    severity: 2,
    condition: 'per reason volume; factor_state_inconsistent any',
    requirements: [
      {
        label:
          'catalog.security.password_reset_denied by reason (attempts_exhausted, consume_conflict, factor_state_inconsistent)',
        anyOf: [
          signals(
            ['catalog.security.password_reset_denied', 'tayzu.identity.reset.denial_reason'],
            ['attempts_exhausted', 'consume_conflict', 'factor_state_inconsistent'],
          ),
        ],
      },
    ],
  },
  {
    id: 'G9 MFA reset',
    gate: 'G9',
    severity: 2,
    condition: 'any (break-glass review)',
    requirements: eachOf('catalog.audit.mfa_reset'),
  },
  {
    id: 'G10 orphan marker',
    gate: 'G10',
    severity: 1,
    condition: 'any orphan marker',
    requirements: [
      {
        label: `${ORPHAN_MARKER_EVENT}, emitted by the daily check of D19 (Q96)`,
        anyOf: [signals([ORPHAN_MARKER_EVENT])],
      },
    ],
  },
  {
    id: 'G10 orphan-marker check job',
    gate: 'G10',
    severity: 1,
    condition: 'platform job execution status',
    requirements: [
      {
        label: `the orphan-marker check job (${ORPHAN_CHECK_JOB}): no succeeded execution in 26 h; any failed`,
        anyOf: [{ kind: 'mentions', text: ORPHAN_CHECK_JOB }],
      },
    ],
  },
  {
    id: 'G10 warning failed',
    gate: 'G10',
    severity: 1,
    condition: 'any',
    requirements: [
      {
        label:
          'catalog.security.org_deletion_warning_failed / tayzu.identity.org_deletion_warnings{outcome=failed}',
        anyOf: [
          signals(['catalog.security.org_deletion_warning_failed']),
          signals(
            ['tayzu.identity.org_deletion_warnings', 'tayzu.identity.org_deletion_warning.outcome'],
            ['failed'],
          ),
        ],
      },
    ],
  },
  {
    id: 'G10 warning job',
    gate: 'G10',
    severity: 1,
    condition: 'platform job execution status',
    requirements: [
      {
        label: 'the warning job (tayzu-purge-warning): no succeeded execution in 26 h; any failed',
        anyOf: [{ kind: 'mentions', text: 'tayzu-purge-warning' }],
      },
    ],
  },
  {
    id: 'G10 purge failures',
    gate: 'G10',
    severity: 1,
    condition: 'any',
    requirements: [
      ...eachOf(
        'catalog.security.org_deletion_failed',
        'catalog.security.org_deletion_notice_failed',
        'catalog.security.org_deletion_cancel_refused',
      ),
      {
        label: 'tayzu.identity.org_deletions{outcome=failed}',
        anyOf: [
          signals(
            ['tayzu.identity.org_deletions', 'tayzu.identity.org_deletion.outcome'],
            ['failed'],
          ),
        ],
      },
    ],
  },
  {
    id: 'H2 purge job',
    gate: 'H2',
    severity: 1,
    condition: 'platform job execution status',
    requirements: [{ label: 'the purge job: any failed execution', anyOf: [{ kind: 'any' }] }],
  },
  {
    id: '048-Q41 prune job',
    gate: '048-Q41',
    severity: 2,
    condition: 'as stated',
    requirements: eachOf('auth.rate_limit.prune_completed', 'auth.rate_limit.prune_failed'),
  },
  {
    id: 'N16 prune capped',
    gate: 'N16',
    severity: 2,
    condition: 'any run that reaches the statement cap',
    requirements: [
      {
        label: 'tayzu.auth.rate_limit.prune_runs{outcome=capped}',
        anyOf: [
          signals(
            ['tayzu.auth.rate_limit.prune_runs', 'tayzu.auth.rate_limit.prune.outcome'],
            ['capped'],
          ),
        ],
      },
    ],
  },
  {
    id: 'G11 security denials',
    gate: 'G11',
    severity: 2,
    condition: 'volume per name',
    requirements: eachOf(
      'auth.security.login_failed',
      'auth.security.rate_limited',
      'catalog.security.authz_denied',
    ),
  },
  {
    id: 'G12 internal errors',
    gate: 'G12',
    severity: 1,
    condition: 'any in 5 min',
    window: 'PT5M',
    requirements: eachOf('identity.internal_error', 'tayzu.authz.errors'),
  },
  {
    id: 'G13 active organization rejected',
    gate: 'G13',
    severity: 2,
    condition: 'repeated for one actor in 15 min',
    window: 'PT15M',
    requirements: eachOf('auth.security.active_organization_rejected'),
  },
  {
    id: 'D8 CSP violations',
    gate: 'D8',
    severity: 3,
    condition:
      'trend only, spike over the 2-day baseline, the longest a log search alert scans (Q97; spoofable, ADR-0026)',
    requirements: [
      {
        label: 'tayzu.web.csp_violations by tayzu.web.csp.directive over a 2-day baseline',
        anyOf: [signals(['tayzu.web.csp_violations', 'tayzu.web.csp.directive'], [], BASELINE_2D)],
      },
    ],
  },
  {
    id: 'Q44 collector not running or restarting',
    gate: 'Q44',
    severity: 1,
    condition: 'platform replica and restart metrics',
    requirements: [
      { label: 'the collector app not running or restarting', anyOf: [{ kind: 'any' }] },
    ],
  },
  {
    id: 'Q44 API telemetry absent',
    gate: 'Q44',
    severity: 1,
    condition: 'absence over the traces and metrics tables',
    requirements: [
      {
        label: "no telemetry from the API's service.name for 15 min while its revision runs",
        anyOf: [{ kind: 'any' }],
      },
    ],
  },
  {
    id: 'Q44 collector send failures',
    gate: 'Q44',
    severity: 1,
    condition: 'any in 15 min',
    requirements: [{ label: 'otelcol_exporter_send_failed_*', anyOf: [{ kind: 'any' }] }],
  },
  {
    id: 'Q44 collector queue',
    gate: 'Q44',
    severity: 2,
    condition: 'above threshold for 15 min',
    requirements: [{ label: 'otelcol_exporter_queue_size', anyOf: [{ kind: 'any' }] }],
  },
  {
    id: 'Platform health',
    gate: 'Platform',
    severity: 2,
    condition: 'metric thresholds',
    requirements: [
      { label: 'API revision restarts', anyOf: [metric(CONTAINER_APPS, 'RestartCount')] },
      {
        label: 'failed provisioning',
        anyOf: [{ kind: 'table', tables: ['ContainerAppSystemLogs', 'AzureActivity'] }],
      },
      { label: 'database CPU', anyOf: [metric(POSTGRESQL, 'cpu_percent')] },
      { label: 'database storage', anyOf: [metric(POSTGRESQL, 'storage_percent')] },
      {
        label: 'database connections',
        anyOf: [metric(POSTGRESQL, 'active_connections', 'connections_failed')],
      },
      { label: 'Key Vault availability', anyOf: [metric(KEY_VAULT, 'Availability')] },
      {
        label: 'Key Vault denied requests',
        anyOf: [
          metric(KEY_VAULT, 'ServiceApiResult'),
          { kind: 'table', tables: ['AZKVAuditLogs'] },
        ],
      },
      { label: 'Front Door origin health', anyOf: [metric(FRONT_DOOR, 'OriginHealthPercentage')] },
    ],
  },
  // `050` "Observability contract", "Alert rules": the two rules on the SMTP adapter's counter.
  {
    id: '004 queue age',
    gate: '004-INTEGRATIONS',
    severity: 2,
    condition: `${INTEGRATIONS_QUEUE_AGE} over 15 minutes, for runs or for events`,
    window: 'PT15M',
    requirements: eachOf(INTEGRATIONS_QUEUE_AGE),
  },
  {
    id: '004 worker telemetry absent',
    gate: '004-INTEGRATIONS',
    severity: 2,
    condition: 'no telemetry from the service.name of the worker for 15 min',
    window: 'PT15M',
    requirements: [
      {
        label: 'the service.name of the worker',
        anyOf: [{ kind: 'mentions', text: '"tayzu-integrations-worker"' }],
      },
    ],
  },
  {
    id: '006 queue age',
    gate: '006-WORKFLOWS',
    severity: 2,
    condition: `${WORKFLOWS_QUEUE_AGE} over 15 minutes, for runs, events or schedules`,
    window: 'PT15M',
    requirements: eachOf(WORKFLOWS_QUEUE_AGE),
  },
  {
    id: '006 worker telemetry absent',
    gate: '006-WORKFLOWS',
    severity: 2,
    condition: 'no telemetry from the service.name of the worker for 15 min',
    window: 'PT15M',
    requirements: [
      {
        label: 'the service.name of the worker',
        anyOf: [{ kind: 'mentions', text: '"tayzu-workflows-worker"' }],
      },
    ],
  },
  {
    id: '050 email provider authentication or TLS',
    gate: '050-EMAIL',
    severity: 1,
    condition: `${EMAIL_PROVIDER_FAILURES} with class authentication or tls, any in 15 min`,
    window: 'PT15M',
    requirements: [
      {
        label: `${EMAIL_PROVIDER_FAILURES} {${EMAIL_FAILURE_CLASS}=authentication, tls}`,
        anyOf: [signals([EMAIL_PROVIDER_FAILURES, EMAIL_FAILURE_CLASS], ['authentication', 'tls'])],
      },
    ],
  },
  {
    id: '050 email provider failures',
    gate: '050-EMAIL',
    severity: 2,
    condition: `${EMAIL_PROVIDER_FAILURES}, any other class, volume above a per-environment threshold in 15 min`,
    window: 'PT15M',
    requirements: [
      {
        label: `${EMAIL_PROVIDER_FAILURES}, every class but authentication and tls`,
        anyOf: [
          // Excludes the Sev 1 classes: `!in ("authentication", "tls")`.
          signals(
            [EMAIL_PROVIDER_FAILURES, EMAIL_FAILURE_CLASS],
            ['authentication', 'tls'],
            /!in~?\s*\(/,
          ),
          // Or names every other class.
          signals(
            [EMAIL_PROVIDER_FAILURES, EMAIL_FAILURE_CLASS],
            ['timeout', 'connection', 'transient_rejection', 'permanent_rejection', 'other'],
          ),
        ],
      },
    ],
  },
];

// ---------------------------------------------------------------------------------------
// Fields 8.4's types do not carry, and durations.
// ---------------------------------------------------------------------------------------

/** A manifest field of an alert, read from the parsed JSON object. */
export function alertField(alert: AlertDefinition, key: string): unknown {
  return (alert as unknown as Readonly<Record<string, unknown>>)[key];
}

const DURATION = /^P(?=\d|T\d)(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

/** The seconds of an ISO 8601 duration (`PT15M`, `P1D`), or `null` when it is not one. */
export function durationSeconds(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = DURATION.exec(value);
  if (match === null) return null;
  const [, days, hours, minutes, seconds] = match;
  return (
    Number(days ?? 0) * 86_400 +
    Number(hours ?? 0) * 3_600 +
    Number(minutes ?? 0) * 60 +
    Number(seconds ?? 0)
  );
}

const QUERY_FREQUENCIES: ReadonlySet<string> = new Set([
  'PT1M',
  'PT5M',
  'PT10M',
  'PT15M',
  'PT30M',
  'PT45M',
  'PT1H',
  'PT2H',
  'PT3H',
  'PT4H',
  'PT5H',
  'PT6H',
  'P1D',
]);
const QUERY_WINDOWS: ReadonlySet<string> = new Set([
  'PT1M',
  'PT5M',
  'PT10M',
  'PT15M',
  'PT30M',
  'PT45M',
  'PT1H',
  'PT2H',
  'PT3H',
  'PT4H',
  'PT5H',
  'PT6H',
  'P1D',
  'P2D',
]);
const METRIC_FREQUENCIES: ReadonlySet<string> = new Set(['PT1M', 'PT5M', 'PT15M', 'PT30M', 'PT1H']);
const METRIC_WINDOWS: ReadonlySet<string> = new Set([
  'PT1M',
  'PT5M',
  'PT15M',
  'PT30M',
  'PT1H',
  'PT6H',
  'PT12H',
  'P1D',
]);

/**
 * Severity, frequency, window and action group of one alert, against the rules in this
 * file's header; one line per problem, naming the alert.
 */
export function alertSettingsProblems(alert: AlertDefinition): string[] {
  const id = `alert "${alert.name}"`;
  const problems: string[] = [];
  if (![1, 2, 3].includes(alert.severity)) problems.push(`${id}: severity must be 1, 2 or 3`);
  if (alertField(alert, 'action_group') !== ACTION_GROUP) {
    problems.push(
      `${id}: action_group must be "${ACTION_GROUP}" (D11: the environment's action group)`,
    );
  }
  if (!(GATE_IDS as readonly string[]).includes(alert.gate)) {
    problems.push(`${id}: gate "${alert.gate}" is not a gate of the D11 table`);
  }
  const frequency = alertField(alert, 'frequency');
  const window = alertField(alert, 'window');
  const frequencySeconds = durationSeconds(frequency);
  const windowSeconds = durationSeconds(window);
  if (frequencySeconds === null) problems.push(`${id}: frequency must be an ISO 8601 duration`);
  if (windowSeconds === null) problems.push(`${id}: window must be an ISO 8601 duration`);
  if (frequencySeconds === null || windowSeconds === null) return problems;
  const [frequencies, windows] =
    alert.kind === 'metric'
      ? [METRIC_FREQUENCIES, METRIC_WINDOWS]
      : [QUERY_FREQUENCIES, QUERY_WINDOWS];
  if (!frequencies.has(frequency as string)) {
    problems.push(
      `${id}: frequency ${String(frequency)} is not accepted for a ${alert.kind} alert`,
    );
  }
  if (!windows.has(window as string)) {
    problems.push(`${id}: window ${String(window)} is not accepted for a ${alert.kind} alert`);
  }
  if (alert.kind === 'scheduled_query' && window === 'PT1M' && frequency !== 'PT1M') {
    problems.push(`${id}: a PT1M window needs a PT1M frequency`);
  }
  if (windowSeconds < frequencySeconds) {
    problems.push(`${id}: window ${String(window)} is shorter than frequency ${String(frequency)}`);
  }
  const override = alertField(alert, 'query_time_range_override');
  if (override !== undefined) {
    const overrideSeconds = durationSeconds(override);
    const shown = typeof override === 'string' ? override : JSON.stringify(override);
    if (alert.kind !== 'scheduled_query') {
      problems.push(`${id}: query_time_range_override is for scheduled queries only`);
    } else if (overrideSeconds === null || !QUERY_TIME_RANGES.has(shown)) {
      problems.push(
        `${id}: query_time_range_override ${shown} is not accepted for a scheduled query`,
      );
    } else if (overrideSeconds < windowSeconds) {
      problems.push(
        `${id}: query_time_range_override ${shown} is shorter than window ${String(window)}`,
      );
    }
  }
  return problems;
}

const QUERY_TIME_RANGES: ReadonlySet<string> = new Set([
  'PT5M',
  'PT10M',
  'PT15M',
  'PT20M',
  'PT30M',
  'PT45M',
  'PT1H',
  'PT2H',
  'PT3H',
  'PT4H',
  'PT5H',
  'PT6H',
  'P1D',
  'P2D',
]);

// ---------------------------------------------------------------------------------------
// The two-day limit (Q96, Q97) and the G13 actor rule (Q98).
// ---------------------------------------------------------------------------------------

/** The longest a log search alert scans (Q96, Q97). */
export const MAX_LOOKBACK_SECONDS = 2 * 86_400;

/**
 * A KQL text without its `//` comments and, when `keepStrings` is false, with every string
 * literal (`"..."`, `'...'`, verbatim `@"..."`) replaced by `""`.
 */
export function stripKql(text: string, keepStrings = false): string {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const char = text.charAt(index);
    if (char === '/' && text.charAt(index + 1) === '/') {
      while (index < text.length && text.charAt(index) !== '\n') index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      const verbatim = out.endsWith('@');
      let end = index + 1;
      while (end < text.length && text.charAt(end) !== char) {
        end += !verbatim && text.charAt(end) === '\\' ? 2 : 1;
      }
      out += keepStrings ? text.slice(index, end + 1) : '""';
      index = end + 1;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

const TIMESPAN_UNITS: readonly (readonly [RegExp, number])[] = [
  [/^(?:d|days?)$/, 86_400],
  [/^(?:h|hrs?|hours?)$/, 3_600],
  [/^(?:m|min|minutes?)$/, 60],
  [/^(?:s|sec|seconds?)$/, 1],
  [/^(?:ms|milli|milliseconds?)$/, 0.001],
  [/^(?:micro|microseconds?)$/, 0.000_001],
  [/^ticks?$/, 0.000_000_1],
];

const TIMESPAN_LITERAL =
  /(?<![A-Za-z0-9_.])(\d+(?:\.\d+)?)(days?|d|hours?|hrs?|h|minutes?|min|milliseconds?|milli|ms|microseconds?|micro|ticks?|m|seconds?|sec|s)(?![A-Za-z0-9_.])/g;

/** The seconds of a KQL timespan literal (`15m`, `2d`, `1.5hours`), or `null`. */
export function timespanSeconds(literal: string): number | null {
  const match = /^(\d+(?:\.\d+)?)([a-z]+)$/.exec(literal.trim());
  if (match === null) return null;
  const [, amount, unit] = match;
  const scale = TIMESPAN_UNITS.find(([pattern]) => pattern.test(unit ?? ''));
  return scale === undefined ? null : Number(amount) * scale[1];
}

/**
 * The two-day limit over one alert's query (see this file's header); one line per problem,
 * naming the alert. `timeRange` is the alert's query time range in seconds (its override,
 * else its window), or `null` when unknown.
 */
export function lookbackProblems(alert: string, text: string, timeRange: number | null): string[] {
  const code = stripKql(text);
  const problems: string[] = [];
  for (const match of code.matchAll(TIMESPAN_LITERAL)) {
    const seconds = timespanSeconds(match[0]);
    if (seconds !== null && seconds > MAX_LOOKBACK_SECONDS) {
      problems.push(
        `alert "${alert}": ${match[0]} is beyond the two days a log search alert scans (Q96, Q97)`,
      );
    }
  }
  for (const match of code.matchAll(/\bago\s*\(([^()]*)\)/g)) {
    const argument = (match[1] ?? '').trim();
    const seconds = timespanSeconds(argument);
    if (seconds === null) {
      problems.push(`alert "${alert}": ago(${argument}) is not a single timespan literal`);
    } else if (timeRange !== null && seconds > timeRange) {
      problems.push(
        `alert "${alert}": ago(${argument}) is beyond the rule's query time range (the override, else the window)`,
      );
    }
  }
  return problems;
}

/** An alert's query time range in seconds: `query_time_range_override`, else `window`. */
export function queryTimeRange(alert: AlertDefinition): number | null {
  return durationSeconds(
    alertField(alert, 'query_time_range_override') ?? alertField(alert, 'window'),
  );
}

const COUNTING_FUNCTIONS: ReadonlySet<string> = new Set([
  'count',
  'countif',
  'dcount',
  'dcountif',
  'sum',
  'sumif',
]);

/** The G13 actor rule (see this file's header); one line per problem, naming the alert. */
export function actorGroupingProblems(alert: string, text: string, actorKey: string): string[] {
  const code = stripKql(text, true);
  const operators = (statement: string): string[] =>
    statement
      .split('|')
      .map((part) => part.trim())
      .filter((part) => part !== '');
  const statements = code
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement !== '');
  const problems: string[] = [];
  const groups = statements.flatMap(operators).some((operator) => {
    if (!/^summarize\b/.test(operator)) return false;
    const by = /\bby\b([\s\S]*)$/.exec(operator);
    return by?.[1]?.includes(actorKey) ?? false;
  });
  if (!groups) {
    problems.push(`alert "${alert}": no summarize groups by ${actorKey} (Q98: per actor)`);
  }
  const last = operators(statements.at(-1) ?? '').at(-1) ?? '';
  const functions = [...last.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)].map((match) => match[1] ?? '');
  const counting =
    last === 'count' ||
    (/^summarize\b/.test(last) &&
      !/\bby\b/.test(last) &&
      !last.includes(actorKey) &&
      functions.every((name) => COUNTING_FUNCTIONS.has(name)));
  if (!counting) {
    problems.push(
      `alert "${alert}": the result is not a count without groups (Q98: no actor id reaches the alert), last operator: ${last}`,
    );
  }
  return problems;
}

// ---------------------------------------------------------------------------------------
// Row coverage.
// ---------------------------------------------------------------------------------------

function quotedLiteral(text: string, value: string): boolean {
  return text.includes(`"${value}"`) || text.includes(`'${value}'`);
}

function queryText(alert: AlertDefinition, directory: AlertsDirectory): string | undefined {
  return alert.kind === 'scheduled_query' ? directory.queries.get(alert.query) : undefined;
}

function meets(
  option: CoverageOption,
  alert: AlertDefinition,
  directory: AlertsDirectory,
): boolean {
  const text = queryText(alert, directory);
  switch (option.kind) {
    case 'any':
      return true;
    case 'mentions':
      return JSON.stringify(alert).includes(option.text) || (text ?? '').includes(option.text);
    case 'table':
      return text !== undefined && kqlTables(text).some((table) => option.tables.includes(table));
    case 'metric':
      return (
        alert.kind === 'metric' &&
        alert.metric_namespace.toLowerCase() === option.namespace.toLowerCase() &&
        option.names.includes(alert.metric_name)
      );
    case 'signals': {
      if (text === undefined) return false;
      const named = new Set(telemetryNamesIn(text));
      return (
        option.names.every((name) => alert.signals.includes(name) && named.has(name)) &&
        option.values.every((value) => quotedLiteral(text, value)) &&
        (option.pattern === undefined || option.pattern.test(text))
      );
    }
  }
}

/** The alerts that may serve a row: its gate, its severity and, if named, its window. */
export function candidatesOf(row: GateRow, directory: AlertsDirectory): AlertDefinition[] {
  return directory.alerts.filter(
    (alert) =>
      alert.gate === row.gate &&
      alert.severity === row.severity &&
      (row.window === undefined || alertField(alert, 'window') === row.window),
  );
}

/** The labels of a row's requirements no alert meets; empty when the row is covered. */
export function uncoveredRequirements(row: GateRow, directory: AlertsDirectory): string[] {
  const candidates = candidatesOf(row, directory);
  return row.requirements
    .filter(
      (requirement) =>
        !candidates.some((alert) =>
          requirement.anyOf.some((option) => meets(option, alert, directory)),
        ),
    )
    .map(({ label }) => label);
}

// ---------------------------------------------------------------------------------------
// Q95: where a signal lands in Application Insights.
// ---------------------------------------------------------------------------------------

function names(list: readonly { readonly name: string }[]): string[] {
  return list.map(({ name }) => name);
}

/** Every log event name the six contract modules declare. */
export const LOG_EVENT_NAMES: ReadonlySet<string> = new Set([
  ...names(catalogContract.LOG_EVENTS),
  ...names(authContract.LOG_EVENTS),
  ...names(authzContract.LOG_EVENTS),
  ...names(identityContract.IDENTITY_LOG_EVENTS),
  ...names(integrationsContract.LOG_EVENTS),
  ...names(workflowsContract.LOG_EVENTS),
]);

/** Every metric name the six contract modules declare. */
export const METRIC_NAMES: ReadonlySet<string> = new Set([
  ...names(catalogContract.METRICS),
  ...names(authContract.METRICS),
  ...names(authzContract.METRICS),
  ...names(identityContract.IDENTITY_METRICS),
  ...names(integrationsContract.METRICS),
  ...names(workflowsContract.METRICS),
]);

/** `Properties["event.name"]` (Q95), with either quote. */
export const EVENT_NAME_PROPERTY = /Properties\s*\[\s*(["'])event\.name\1\s*\]/;

/**
 * Q95: a query that reads a log event finds it in `AppTraces` by `Properties["event.name"]`;
 * a query that reads a Tayzu metric finds it in `AppMetrics`. One line per problem.
 */
export function signalTableProblems(directory: AlertsDirectory): string[] {
  return directory.alerts.flatMap((alert) => {
    const text = queryText(alert, directory);
    if (text === undefined) return [];
    const tables = kqlTables(text);
    const problems: string[] = [];
    const events = alert.signals.filter((name) => LOG_EVENT_NAMES.has(name));
    const metrics = alert.signals.filter((name) => METRIC_NAMES.has(name));
    if (events.length > 0 && !(tables.includes('AppTraces') && EVENT_NAME_PROPERTY.test(text))) {
      problems.push(
        `alert "${alert.name}": log events ${events.join(', ')} are read from AppTraces by Properties["event.name"] (Q95)`,
      );
    }
    if (metrics.length > 0 && !tables.includes('AppMetrics')) {
      problems.push(
        `alert "${alert.name}": metrics ${metrics.join(', ')} are read from AppMetrics`,
      );
    }
    return problems;
  });
}

/**
 * `046` task 5.4 (design D2 "What the state holds", D4 "Key Vault"; Resolved decision Q41):
 * no secret value in the IaC, and as little key material in the state. Requirement "No
 * secret value is part of the IaC" (`specs/platform-deployment/spec.md`): "No secret value
 * MUST appear in the IaC, its variables files or its committed manifests. [...] Key Vault
 * secret values MUST NOT be created by the IaC." Its scenario "A literal secret in the IaC
 * is refused":
 *
 * - **WHEN** a variables file, a manifest or a resource argument holds a literal value for
 *   a variable the secrets inventory classifies as a secret
 * - **THEN** the IaC check fails and names the variable, not the value
 *
 * D2 (Q41): "the ACS resource and the Application Insights component are declared through
 * `azapi` with no key-bearing response exported"; Context "Key material in the state
 * (Q41)": `azurerm` 5.14.0 exports the ACS keys and connection strings and the Application
 * Insights instrumentation key and connection string, so both are `azapi` resources
 * (`Microsoft.Communication/communicationServices@2026-03-18`,
 * `Microsoft.Insights/components`). D4: "no `azurerm_key_vault_secret` resource exists, so
 * no application secret value is created by the IaC"; Context "Administrator password
 * (Q41)": the password is write-only, and "`random_password` would need `hashicorp/random`,
 * which the design does not name".
 *
 * ## Contract (red phase: the check does not exist yet)
 *
 * The orchestrator's decision: the "IaC check" of the scenario is a new static check,
 * `scripts/ci/infra-secrets-check.ts`, run with `tsx` by `scripts/ci/infra-check.sh`
 * outside Docker and with no network.
 *
 * ```ts
 * // scripts/ci/infra-secrets-check.ts
 * // The Secret-class names of a secrets inventory: in every Markdown table that has a
 * // `Class` header cell, each row whose Class cell is exactly `Secret` contributes every
 * // backticked environment-variable name of its first cell (a row may list several), with
 * // a brace list expanded (`A_{X,Y}_B` -> `A_X_B`, `A_Y_B`). Rows classed `Sensitive`,
 * // `Setting` or `Secret or Sensitive`, and tables with no Class column, contribute none.
 * export function parseSecretNames(markdown: string): ReadonlySet<string>;
 * // parseSecretNames of docs/security/secrets.md, read from its fixed repository path:
 * // the inventory is the only source of the Secret-class names.
 * export function readSecretNames(): ReadonlySet<string>;
 * ```
 *
 * CLI: `tsx scripts/ci/infra-secrets-check.ts [root]`, `root` defaulting to the
 * repository's `infra/`. It reads every `*.tf` and `*.json` under `root` (JSON through
 * `scripts/ci/safe-json.ts`: null-prototype, `__proto__`/`constructor`/`prototype`
 * rejected). It exits 0 when nothing is found, and non-zero on any finding, on a file it
 * cannot read or parse safely (naming the file), and on a missing root. Each finding is one
 * line (stdout or stderr) holding the rule id, the file path relative to `root` (forward
 * slashes) and the name below; **never the value**:
 *
 * | Rule id                | What it refuses                                                       | Name printed                     |
 * | ---------------------- | --------------------------------------------------------------------- | -------------------------------- |
 * | `literal-secret`       | a literal for a Secret-class name (see below)                          | the variable                     |
 * | `forbidden-resource`   | `resource "azurerm_key_vault_secret"`, `resource "random_password"`, `resource "azurerm_application_insights_api_key"` | `<type>.<name>` |
 * | `key-bearing-output`   | an `output` whose `value` references a key-bearing attribute          | the output name                  |
 * | `key-bearing-resource` | `azurerm_communication_service`, `azurerm_email_communication_service*`, `azurerm_application_insights`, `azurerm_storage_account` (task 5.6, Q81), `azurerm_relay_namespace` (task 5.6, Q82); and `data "azurerm_application_insights"`, `data "azurerm_communication_service"`, `data "azurerm_log_analytics_workspace"` | `<type>.<name>`; `data.<type>.<name>` |
 * | `key-bearing-export`   | an `azapi_resource` of `Microsoft.Communication/communicationServices@…`, `Microsoft.Insights/components@…`, `Microsoft.Storage/storageAccounts@…` (task 5.6, Q81) or `Microsoft.Relay/namespaces@…` (task 5.6, Q82) whose `response_export_values` (list or map) names a path containing `key`, `connectionString` or `instrumentationKey` (case-insensitive), or `*` | `azapi_resource.<name>` |
 *
 * `literal-secret` covers: in `*.json`, an object key equal to a Secret-class name with a
 * non-empty string value, and an object `{ "name": "<Secret>", "value": "<literal>" }`; in
 * `*.tfvars.json`, also a top-level key equal to a Secret-class name case-insensitively
 * (a variable's value); in `*.tf`, an `env` block or an object with `name = "<Secret>"`
 * and a literal `value`, and a `variable` named like a Secret-class name
 * (case-insensitive) with a non-null `default`. A Key Vault reference (`secret_name`,
 * `secretRef`, `keyVaultUrl`, `secret_name`-style object, no literal) passes. Comments
 * (`#`, `//`) and string contents are not declarations.
 *
 * Hardening of task 5.4 (the cases below "hardening" in each block):
 *
 * - `literal-secret` also covers, in `*.tf`, an object or map attribute at any depth whose
 *   key is a Secret-class name (exact case, quoted or not, `=` or `:`) and whose value is a
 *   literal (a string with literal text, a number, a bool). It prints the key. A reference
 *   (`local.ref`, `"${var.x}"`), `null`, a nested object (`{ secret_name = "..." }`) and a
 *   non-secret key pass.
 * - `forbidden-resource` also covers `azurerm_application_insights_api_key`: it creates an
 *   API key, a secret value, and stores it in the state; unlike the `key-bearing-resource`
 *   types there is no `azapi` form that keeps the key out, so nothing to "declare through".
 * - `key-bearing-resource` also covers the `data` sources that read key material into the
 *   state: `azurerm_application_insights` (instrumentation key, connection string),
 *   `azurerm_communication_service` (keys, connection strings) and
 *   `azurerm_log_analytics_workspace` (shared keys), printed as `data.<type>.<name>`. The
 *   key-free `data "azurerm_client_config"` and `data "azurerm_resource_group"` of the real
 *   root pass, and so does the `azurerm_log_analytics_workspace` resource (its shared keys
 *   are a listed residual, design Context "Key material in the state (Q41)").
 *
 * Task 5.6 (design D17; Resolved decision Q81): "With shared key on, `azurerm_storage_account`
 * stores the account keys in the state, and they open the operators' Cloud Shell share.
 * Decision: as Q41 did for ACS and Application Insights, the storage account, its file
 * service and its share are declared through `azapi` with no `response_export_values` [...]
 * and the secrets check of task 5.4 also refuses `azurerm_storage_account`." So
 * `key-bearing-resource` refuses `resource "azurerm_storage_account"`, and an `azapi_resource`
 * of `Microsoft.Storage/storageAccounts@…` is checked like the ACS and Application Insights
 * ones: no export passes, an export naming `keys` or `*` is a `key-bearing-export`. The
 * `data "azurerm_storage_account"` source is not named by Q81 and is left open here. Q82 (the
 * human, in chat) does the same for the Cloud Shell relay: `azurerm_relay_namespace` stores
 * the namespace's keys and connection strings in the state, so it is a
 * `key-bearing-resource`, and an `azapi_resource` of `Microsoft.Relay/namespaces@…` passes
 * with no export and is a `key-bearing-export` when it exports `keys`, a connection string
 * or `*`.
 *
 * Every rule has a rejecting scratch fixture and a passing look-alike, built in a temp
 * directory per test, so each rule is shown to bite and to discriminate. The real files
 * are checked by the script and, where a direct reading is simple, by this file too.
 *
 * ## Why this fails right now
 *
 * `scripts/ci/infra-secrets-check.ts` does not exist: the CLI cases fail on its existence
 * check, the inventory cases on "Cannot find module" for that module only, and the
 * `infra-check.sh` case because the script does not invoke it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import type * as InfraSecretsCheck from '../../../scripts/ci/infra-secrets-check.js';
import { isRecord, safeCopy } from '../../../scripts/ci/safe-json.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT_PATH = join(repoRoot, 'scripts', 'ci', 'infra-secrets-check.ts');
const INFRA_CHECK_PATH = join(repoRoot, 'scripts', 'ci', 'infra-check.sh');
const INFRA_DIR = join(repoRoot, 'infra');
const SECRETS_DOC_PATH = join(repoRoot, 'docs', 'security', 'secrets.md');
const GITLEAKS_CONFIG_PATH = join(repoRoot, '.gitleaks.toml');
const GITLEAKS_IGNORE_PATH = join(repoRoot, '.gitleaksignore');
const TSX_BIN = join(repoRoot, 'apps', 'api', 'node_modules', '.bin', 'tsx');

/** Each case spawns `tsx`, so it gets more than Vitest's default 5 s. */
const SPAWN = { timeout: 60_000 } as const;

const RULES = [
  'literal-secret',
  'forbidden-resource',
  'key-bearing-output',
  'key-bearing-resource',
  'key-bearing-export',
] as const;
type Rule = (typeof RULES)[number];

/** The key-bearing attributes no `output` may reference (design D2, Q41). */
const KEY_ATTRIBUTES: readonly string[] = [
  'primary_key',
  'secondary_key',
  'primary_access_key',
  'secondary_access_key',
  'connection_string',
  'primary_connection_string',
  'secondary_connection_string',
  'instrumentation_key',
  'primary_shared_key',
  'secondary_shared_key',
  'administrator_password',
  'administrator_password_wo',
];

/** The `azurerm` resource types that store ACS, Application Insights, storage or relay keys (Q41, Q81, Q82). */
const KEY_BEARING_AZURERM: RegExp =
  /^(?:azurerm_communication_service|azurerm_email_communication_service\w*|azurerm_application_insights|azurerm_storage_account|azurerm_relay_namespace)$/;

/**
 * The `azapi` types declared through `azapi` to keep their keys out of the state: task 1.2's
 * (Context "Key material in the state"), the Cloud Shell storage account (task 5.6, Q81) and
 * the Cloud Shell relay (task 5.6, Q82).
 */
const KEY_FREE_AZAPI_TYPE: RegExp =
  /^(?:Microsoft\.Communication\/communicationServices|Microsoft\.Insights\/components|Microsoft\.Storage\/storageAccounts|Microsoft\.Relay\/namespaces)@/i;

/** A `response_export_values` path that would put key material in the state. */
const KEY_BEARING_EXPORT: RegExp = /key|connectionstring|instrumentationkey|^\*$/i;

/** The inventory module under test, loaded per case so the CLI cases run without it. */
function checkModule(): Promise<typeof InfraSecretsCheck> {
  return import('../../../scripts/ci/infra-secrets-check.js');
}

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Running the check.
// ---------------------------------------------------------------------------

interface CheckRun {
  readonly status: number | null;
  readonly output: string;
  readonly lines: readonly string[];
}

/** Runs the check with `args` from `cwd`; asserts first that the script exists. */
function runCheck(args: readonly string[], cwd: string = repoRoot): CheckRun {
  expect(
    existsSync(SCRIPT_PATH),
    'scripts/ci/infra-secrets-check.ts must exist (046 task 5.4, design D2)',
  ).toBe(true);
  const result = spawnSync(TSX_BIN, [SCRIPT_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 50_000,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });
  const output = `${result.stdout}\n${result.stderr}`;
  return {
    status: result.status,
    output,
    lines: output.split('\n').filter((line) => line.trim() !== ''),
  };
}

/** The lines naming a rule id: the findings. */
function findingLines(run: CheckRun): string[] {
  return run.lines.filter((line) =>
    RULES.some((rule) => new RegExp(`(?<![\\w-])${rule}(?![\\w-])`).test(line)),
  );
}

/** A finding line holding the rule, the file relative to the root and the name. */
function expectFinding(run: CheckRun, rule: Rule, file: string, name: string, flags = ''): void {
  const rulePattern = new RegExp(`(?<![\\w-])${rule}(?![\\w-])`);
  const namePattern = new RegExp(`(?<![\\w.])${escapeRegExp(name)}(?![\\w])`, flags);
  const match = run.lines.find(
    (line) => rulePattern.test(line) && line.includes(file) && namePattern.test(line),
  );
  expect(
    match,
    `a "${rule}" finding naming ${file} and ${name}; the output was:\n${run.output}`,
  ).toBeDefined();
}

/** The check failed: a non-zero exit, not a crash with no status. */
function expectRefused(run: CheckRun): void {
  expect(run.status, `the check must fail; the output was:\n${run.output}`).not.toBeNull();
  expect(run.status, `the check must fail; the output was:\n${run.output}`).not.toBe(0);
}

/** The check passed: exit 0 and no finding. */
function expectClean(run: CheckRun): void {
  expect(findingLines(run), `no finding; the output was:\n${run.output}`).toEqual([]);
  expect(run.status, `the check must pass; the output was:\n${run.output}`).toBe(0);
}

function expectValuesNotPrinted(run: CheckRun, values: readonly string[]): void {
  for (const value of values) {
    expect(run.output, `the value of a secret is never printed`).not.toContain(value);
  }
}

// ---------------------------------------------------------------------------
// Scratch roots (never inside infra/).
// ---------------------------------------------------------------------------

const scratchRoots: string[] = [];

afterEach(() => {
  for (const root of scratchRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A temp IaC root holding `files` (paths relative to the root, forward slashes). */
function scratchRoot(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'tayzu-infra-secrets-'));
  scratchRoots.push(root);
  for (const [path, text] of Object.entries(files)) {
    const full = join(root, ...path.split('/'));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return root;
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

// Made-up literals: each reaches no server and is unique to its case.
const LITERAL_TFVARS = 'fake-literal-for-the-check-tfvars';
const LITERAL_MANIFEST_ENV = 'fake-literal-for-the-check-manifest-env';
const LITERAL_MANIFEST_MAP = 'fake-literal-for-the-check-manifest-map';
const LITERAL_ENV_BLOCK = 'fake-literal-for-the-check-env-block';
const LITERAL_LOCAL_OBJECT = 'fake-literal-for-the-check-local-object';
const LITERAL_DEFAULT = 'fake-literal-for-the-check-default';
const LITERAL_DEFAULT_LOWER = 'fake-literal-for-the-check-lower-default';
const LITERAL_VAULT_SECRET = 'fake-literal-for-the-check-vault-secret';
const LITERAL_MAP_UNQUOTED = 'fake-literal-for-the-check-map-unquoted';
const LITERAL_MAP_QUOTED = 'fake-literal-for-the-check-map-quoted';
const LITERAL_MAP_INLINE = 'fake-literal-for-the-check-map-inline';
const LITERAL_MAP_COLON = 'fake-literal-for-the-check-map-colon';
const LITERAL_SMTP_PASSWORD = 'fake-literal-for-the-check-smtp-password';

// ---------------------------------------------------------------------------
// The Secret-class names come from the inventory.
// ---------------------------------------------------------------------------

describe('infra-secrets-check: the Secret-class names come from docs/security/secrets.md', () => {
  it('parses every backticked name of a row whose Class cell is exactly Secret', async () => {
    const { parseSecretNames } = await checkModule();
    const markdown = [
      '# Inventory',
      '',
      '| Variable                   | Class               | Purpose        |',
      '| -------------------------- | ------------------- | -------------- |',
      '| `ALPHA_SECRET`             | Secret              | One secret.    |',
      '| `BETA_URL`, `GAMMA_KEY`    | Secret              | Two at once.   |',
      '| `IOTA_{ONE,TWO}_HEADERS`   | Secret              | A brace list.  |',
      '| `DELTA_ENDPOINT`           | Sensitive           | Not a secret.  |',
      '| `EPSILON_TOKEN`            | Secret or Sensitive | Not exact.     |',
      '| `ETA_SETTING`              | Setting             | A setting.     |',
      '',
      '| Variable            | Job | Class     | Owner    |',
      '| ------------------- | --- | --------- | -------- |',
      '| `ZETA_DATABASE_URL` | Yes | Secret    | Platform |',
      '| `THETA_ADDRESS`     | Yes | Sensitive | Platform |',
      '',
      '| Secret        | Owner    |',
      '| ------------- | -------- |',
      '| `KAPPA_NAME`  | Platform |',
      '',
    ].join('\n');

    const names = parseSecretNames(markdown);

    for (const name of [
      'ALPHA_SECRET',
      'BETA_URL',
      'GAMMA_KEY',
      'IOTA_ONE_HEADERS',
      'IOTA_TWO_HEADERS',
      'ZETA_DATABASE_URL',
    ]) {
      expect(names.has(name), `${name} is Secret-class`).toBe(true);
    }
    for (const name of [
      'DELTA_ENDPOINT',
      'EPSILON_TOKEN',
      'ETA_SETTING',
      'THETA_ADDRESS',
      'KAPPA_NAME',
    ]) {
      expect(names.has(name), `${name} is not Secret-class`).toBe(false);
    }
  });

  it('reads the real inventory: its Secret rows are in, its Sensitive-only names are out', async () => {
    const { parseSecretNames, readSecretNames } = await checkModule();
    const names = readSecretNames();

    for (const name of [
      'DATABASE_URL',
      'AUTH_DATABASE_URL',
      'BETTER_AUTH_SECRETS',
      'VISMA_CONNECT_CLIENT_SECRET',
      'IDENTITY_TOKEN_HMAC_SECRET',
      'OTEL_EXPORTER_OTLP_HEADERS',
      'OTEL_EXPORTER_OTLP_TRACES_HEADERS',
      'OTEL_EXPORTER_OTLP_METRICS_HEADERS',
      'OTEL_EXPORTER_OTLP_LOGS_HEADERS',
      'PURGE_DATABASE_URL',
      'REVERSAL_DATABASE_URL',
      'PURGE_WARNING_DATABASE_URL',
      // `004` task 9.3.
      'INTEGRATIONS_DATABASE_URL',
      'GITHUB_APP_CLIENT_SECRET',
      'GITHUB_APP_PRIVATE_KEY',
      'GITHUB_APP_WEBHOOK_SECRET',
      // `006` task 10.4.
      'WORKFLOWS_DATABASE_URL',
      'WORKFLOW_SECRETS_PRIVATE_KEY',
      'WORKFLOW_SECRETS_PRIVATE_KEY_PREVIOUS',
      'WORKFLOW_CALLBACK_KEY',
      'WORKFLOW_CALLBACK_KEY_PREVIOUS',
    ]) {
      expect(names.has(name), `${name} is Secret in secrets.md`).toBe(true);
    }
    for (const name of [
      'ACS_ENDPOINT',
      'AZURE_CLIENT_ID',
      'CERBOS_ADDRESS',
      'EMAIL_PROVIDER',
      'BETTER_AUTH_URL',
      'TAYZU_OPERATOR_ID',
      'NODE_ENV',
      'GITHUB_APP_ID',
      'GITHUB_APP_SLUG',
      'GITHUB_APP_CLIENT_ID',
      'WORKFLOW_SECRETS_PUBLIC_KEY',
      'WORKFLOW_CALLBACK_BASE_URL',
    ]) {
      expect(names.has(name), `${name} is not Secret in secrets.md`).toBe(false);
    }
    expect([...names].sort()).toEqual([...parseSecretNames(read(SECRETS_DOC_PATH))].sort());
  });

  it.each([
    'INTEGRATIONS_DATABASE_URL',
    'GITHUB_APP_CLIENT_SECRET',
    'GITHUB_APP_PRIVATE_KEY',
    'GITHUB_APP_WEBHOOK_SECRET',
    'WORKFLOWS_DATABASE_URL',
    'WORKFLOW_SECRETS_PRIVATE_KEY',
    'WORKFLOW_CALLBACK_KEY',
  ])(
    '%s has an owner and a rotation that the document describes (004 task 9.3, 006 task 10.4)',
    (name) => {
      const text = read(SECRETS_DOC_PATH);
      const [, rest = ''] = text.split('\n## Owner and rotation of the identity secrets\n');
      const row = (rest.split('\n## ')[0] ?? '')
        .split('\n')
        .find((line) => line.startsWith('|') && (line.split('|')[1] ?? '').includes(`\`${name}\``));
      const [, , owner = '', rotation = ''] = (row ?? '').split('|').map((cell) => cell.trim());
      expect(owner, `the owner of ${name}`).not.toBe('');
      const anchor = /\]\(#([a-z0-9-]+)\)/.exec(rotation)?.[1];
      const anchors = [...text.matchAll(/^#{2,4} (.+)$/gm)].map(([, heading = '']) =>
        heading
          .toLowerCase()
          .replace(/[^a-z0-9 -]/g, '')
          .replaceAll(' ', '-'),
      );
      expect(anchors, `the section of the rotation of ${name}`).toContain(anchor);
    },
  );
});

// ---------------------------------------------------------------------------
// Rule: literal-secret (the scenario).
// ---------------------------------------------------------------------------

describe('Scenario: A literal secret in the IaC is refused', () => {
  it(
    'a variables file with a literal for a Secret-class name fails, naming the variable, not the value',
    SPAWN,
    () => {
      const root = scratchRoot({
        'environments/sandbox.tfvars.json': json({
          environment: 'sandbox',
          region: 'northeurope',
          identity_token_hmac_secret: LITERAL_TFVARS,
        }),
      });

      const run = runCheck([root]);

      expectRefused(run);
      expectFinding(
        run,
        'literal-secret',
        'environments/sandbox.tfvars.json',
        'identity_token_hmac_secret',
        'i',
      );
      expectValuesNotPrinted(run, [LITERAL_TFVARS]);
    },
  );

  it(
    'a literal SMTP password in a variables file is refused, naming the variable (050 task 4.1, design D6, D9)',
    SPAWN,
    async () => {
      // D6: the relay username and password are both Secret class in the inventory.
      const { readSecretNames } = await checkModule();
      const names = readSecretNames();
      for (const name of ['SMTP_USERNAME', 'SMTP_PASSWORD']) {
        expect(names.has(name), `${name} is Secret in secrets.md`).toBe(true);
      }
      expect(names.has('ACS_ENDPOINT'), 'ACS_ENDPOINT has no Secret row').toBe(false);

      const root = scratchRoot({
        'environments/sandbox.tfvars.json': json({
          environment: 'sandbox',
          region: 'northeurope',
          smtp_host: 'smtp.example.invalid',
          smtp_port: 587,
          smtp_password: LITERAL_SMTP_PASSWORD,
        }),
      });

      const run = runCheck([root]);

      expectRefused(run);
      expectFinding(
        run,
        'literal-secret',
        'environments/sandbox.tfvars.json',
        'smtp_password',
        'i',
      );
      expectValuesNotPrinted(run, [LITERAL_SMTP_PASSWORD]);
    },
  );

  it(
    'a manifest with a literal for a Secret-class name fails, naming the variable, not the value',
    SPAWN,
    () => {
      const root = scratchRoot({
        'workloads.json': json({
          jobs: {
            'tayzu-purge': {
              script: 'identity:purge',
              env: [
                { name: 'EMAIL_PROVIDER', value: 'acs' },
                { name: 'PURGE_DATABASE_URL', value: LITERAL_MANIFEST_ENV },
              ],
            },
            'tayzu-migrate': {
              script: 'db:migrate',
              variables: { DATABASE_URL: LITERAL_MANIFEST_MAP },
            },
          },
        }),
      });

      const run = runCheck([root]);

      expectRefused(run);
      expectFinding(run, 'literal-secret', 'workloads.json', 'PURGE_DATABASE_URL');
      expectFinding(run, 'literal-secret', 'workloads.json', 'DATABASE_URL');
      expectValuesNotPrinted(run, [LITERAL_MANIFEST_ENV, LITERAL_MANIFEST_MAP]);
    },
  );

  it(
    'a resource argument with a literal for a Secret-class name fails, naming the variable, not the value',
    SPAWN,
    () => {
      const root = scratchRoot({
        'modules/containers/main.tf': `resource "azurerm_container_app" "api" {
  name                         = "tayzu-api"
  container_app_environment_id = var.environment_id
  resource_group_name          = var.resource_group_name
  revision_mode                = "Single"

  template {
    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"

      env {
        name  = "BETTER_AUTH_SECRETS"
        value = "${LITERAL_ENV_BLOCK}"
      }
    }
  }
}
`,
        'modules/containers/locals.tf': `locals {
  collector_env = [
    { name = "OTEL_EXPORTER_OTLP_ENDPOINT", value = "https://collector.example.invalid" },
    { name = "VISMA_CONNECT_CLIENT_SECRET", value = "${LITERAL_LOCAL_OBJECT}" },
  ]
}
`,
      });

      const run = runCheck([root]);

      expectRefused(run);
      expectFinding(run, 'literal-secret', 'modules/containers/main.tf', 'BETTER_AUTH_SECRETS');
      expectFinding(
        run,
        'literal-secret',
        'modules/containers/locals.tf',
        'VISMA_CONNECT_CLIENT_SECRET',
      );
      expectValuesNotPrinted(run, [LITERAL_ENV_BLOCK, LITERAL_LOCAL_OBJECT]);
    },
  );

  it(
    'a variable named like a Secret-class name with a literal default fails, naming the variable, not the value',
    SPAWN,
    () => {
      const root = scratchRoot({
        'variables.tf': `variable "identity_token_hmac_secret" {
  description = "The recipient cap key."
  type        = string
  sensitive   = true
  default     = "${LITERAL_DEFAULT}"
}

variable "AUTH_DATABASE_URL" {
  type    = string
  default = "${LITERAL_DEFAULT_LOWER}"
}
`,
      });

      const run = runCheck([root]);

      expectRefused(run);
      expectFinding(run, 'literal-secret', 'variables.tf', 'identity_token_hmac_secret', 'i');
      expectFinding(run, 'literal-secret', 'variables.tf', 'AUTH_DATABASE_URL', 'i');
      expectValuesNotPrinted(run, [LITERAL_DEFAULT, LITERAL_DEFAULT_LOWER]);
    },
  );

  it(
    'passes Key Vault references, non-secret values and mentions of a secret name (the look-alikes)',
    SPAWN,
    () => {
      const root = scratchRoot({
        'environments/sandbox.tfvars.json': json({
          environment: 'sandbox',
          region: 'northeurope',
          workload_secrets_ready: false,
          identity_token_hmac_secret_name: 'identity-token-hmac-secret',
        }),
        'workloads.json': json({
          jobs: {
            'tayzu-purge': {
              script: 'identity:purge',
              description: 'PURGE_DATABASE_URL is a Key Vault reference of this job',
              secretNames: ['PURGE_DATABASE_URL', 'AUTH_DATABASE_URL'],
              env: [
                { name: 'PURGE_DATABASE_URL', secretRef: 'purge-database-url' },
                {
                  name: 'IDENTITY_TOKEN_HMAC_SECRET',
                  keyVaultUrl: 'https://vault.example.invalid/secrets/identity-token-hmac-secret',
                },
                { name: 'ACS_ENDPOINT', value: 'https://acs.example.invalid' },
                { name: 'CERBOS_ADDRESS', value: '127.0.0.1:3593' },
              ],
              plain: { EMAIL_PROVIDER: 'acs', ACS_ENDPOINT: 'https://acs.example.invalid' },
              DATABASE_URL: { secret_name: 'database-url' },
            },
          },
        }),
        'modules/containers/main.tf': `# BETTER_AUTH_SECRETS reaches the app only as a Key Vault reference (design D4).
resource "azurerm_container_app" "api" {
  name                         = "tayzu-api"
  container_app_environment_id = var.environment_id
  resource_group_name          = var.resource_group_name
  revision_mode                = "Single"

  secret {
    name                = "better-auth-secrets"
    key_vault_secret_id = "\${var.vault_uri}secrets/better-auth-secrets"
    identity            = var.identity_id
  }

  template {
    container {
      name   = "api"
      image  = var.api_image
      cpu    = 0.5
      memory = "1Gi"

      env {
        name        = "BETTER_AUTH_SECRETS"
        secret_name = "better-auth-secrets"
      }

      env {
        name  = "BETTER_AUTH_URL"
        value = "https://app.example.invalid"
      }
    }
  }
}
`,
        'variables.tf': `variable "identity_token_hmac_secret" {
  description = "Never given a default: the value is set out of band."
  type        = string
  sensitive   = true
  ephemeral   = true
}

variable "auth_database_url" {
  type    = string
  default = null
}
`,
      });

      expectClean(runCheck([root]));
    },
  );

  it(
    'hardening: a map or object attribute keyed by a Secret-class name with a literal value fails (quoted or unquoted key), naming the key, not the value',
    SPAWN,
    () => {
      const root = scratchRoot({
        'modules/containers/main.tf': `resource "azapi_resource" "migrate" {
  type      = "Microsoft.App/jobs@2025-01-01"
  name      = "tayzu-migrate"
  parent_id = var.resource_group_id
  location  = var.location
  body = {
    properties = {
      template = {
        containers = [
          {
            name  = "migrate"
            image = var.api_image
            env   = { DATABASE_URL = "${LITERAL_MAP_UNQUOTED}" }
          },
        ]
      }
    }
  }
}
`,
        'modules/containers/locals.tf': `locals {
  api_env = {
    "BETTER_AUTH_SECRETS" = "${LITERAL_MAP_QUOTED}"
  }
  job_env = { EMAIL_PROVIDER = "acs", IDENTITY_TOKEN_HMAC_SECRET = "${LITERAL_MAP_INLINE}" }
  auth_env = {
    "AUTH_DATABASE_URL": "${LITERAL_MAP_COLON}"
  }
}
`,
      });

      const run = runCheck([root]);

      expectRefused(run);
      expectFinding(run, 'literal-secret', 'modules/containers/main.tf', 'DATABASE_URL');
      expectFinding(run, 'literal-secret', 'modules/containers/locals.tf', 'BETTER_AUTH_SECRETS');
      expectFinding(
        run,
        'literal-secret',
        'modules/containers/locals.tf',
        'IDENTITY_TOKEN_HMAC_SECRET',
      );
      expectFinding(run, 'literal-secret', 'modules/containers/locals.tf', 'AUTH_DATABASE_URL');
      expectValuesNotPrinted(run, [
        LITERAL_MAP_UNQUOTED,
        LITERAL_MAP_QUOTED,
        LITERAL_MAP_INLINE,
        LITERAL_MAP_COLON,
      ]);
    },
  );

  it(
    'hardening: passes map attributes keyed by a Secret-class name whose value is a reference, null or an object, and non-secret keys (the look-alikes)',
    SPAWN,
    () => {
      const root = scratchRoot({
        'modules/containers/locals.tf': `# env = { DATABASE_URL = "in-a-comment" } is what this module never writes.
// Nor { "BETTER_AUTH_SECRETS" = "in-a-comment" }.
locals {
  ref = var.database_url_secret_id
  api_env = {
    DATABASE_URL                = local.ref
    "BETTER_AUTH_SECRETS"       = "\${var.better_auth_secrets_secret_id}"
    AUTH_DATABASE_URL           = { secret_name = "auth-database-url" }
    "PURGE_DATABASE_URL"        = { secret_name = "purge-database-url" }
    IDENTITY_TOKEN_HMAC_SECRET  = null
    VISMA_CONNECT_CLIENT_SECRET = var.visma_connect_client_secret_id
    EMAIL_PROVIDER              = "acs"
    "ACS_ENDPOINT"              = "https://acs.example.invalid"
    BETTER_AUTH_URL             = "https://app.example.invalid"
  }
  notes = "DATABASE_URL = \\"not-a-declaration\\""
  readme = <<-EOT
    BETTER_AUTH_SECRETS = "not-a-declaration either"
  EOT
}
`,
      });

      expectClean(runCheck([root]));
    },
  );
});

// ---------------------------------------------------------------------------
// Rule: forbidden-resource (D4; Context "Administrator password (Q41)").
// ---------------------------------------------------------------------------

describe('infra-secrets-check: no Key Vault secret value and no random_password is created by the IaC', () => {
  it(
    'refuses resource "azurerm_key_vault_secret" and resource "random_password", naming each, not the value',
    SPAWN,
    () => {
      const root = scratchRoot({
        'modules/vault/main.tf': `resource "azurerm_key_vault_secret" "database_url" {
  name         = "database-url"
  key_vault_id = var.vault_id
  value        = "${LITERAL_VAULT_SECRET}"
}
`,
        'modules/database/main.tf': `resource "random_password" "administrator" {
  length  = 32
  special = true
}
`,
      });

      const run = runCheck([root]);

      expectRefused(run);
      expectFinding(
        run,
        'forbidden-resource',
        'modules/vault/main.tf',
        'azurerm_key_vault_secret.database_url',
      );
      expectFinding(
        run,
        'forbidden-resource',
        'modules/database/main.tf',
        'random_password.administrator',
      );
      expectValuesNotPrinted(run, [LITERAL_VAULT_SECRET]);
    },
  );

  it(
    'passes a vault, its reader role and comments or strings that mention those types',
    SPAWN,
    () => {
      const root = scratchRoot({
        'modules/vault/main.tf': `# No resource "azurerm_key_vault_secret" exists (design D4): values are set out of band.
// Nor resource "random_password": the administrator password is write-only (Q41).
resource "azurerm_key_vault" "this" {
  name                      = var.vault_name
  location                  = var.location
  resource_group_name       = var.resource_group_name
  tenant_id                 = var.tenant_id
  sku_name                  = "standard"
  enable_rbac_authorization = true
  purge_protection_enabled  = true
}

resource "azurerm_role_assignment" "secrets_user" {
  scope                = "\${azurerm_key_vault.this.id}/secrets/database-url"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = var.principal_id
}

variable "vault_name" {
  description = "Holds no azurerm_key_vault_secret and no random_password."
  type        = string
}
`,
      });

      expectClean(runCheck([root]));
    },
  );

  it(
    'hardening: refuses resource "azurerm_application_insights_api_key", which creates an API key stored in the state, naming it',
    SPAWN,
    () => {
      const root = scratchRoot({
        'modules/monitoring/main.tf': `resource "azurerm_application_insights_api_key" "reader" {
  name                    = "tayzu-reader"
  application_insights_id = var.insights_id
  read_permissions        = ["aggregate", "api", "draft", "extendqueries", "search"]
}
`,
      });

      const run = runCheck([root]);

      expectRefused(run);
      expectFinding(
        run,
        'forbidden-resource',
        'modules/monitoring/main.tf',
        'azurerm_application_insights_api_key.reader',
      );
    },
  );

  it(
    'hardening: passes comments, strings and a reader role that mention azurerm_application_insights_api_key',
    SPAWN,
    () => {
      const root = scratchRoot({
        'modules/monitoring/main.tf': `# No resource "azurerm_application_insights_api_key" exists: readers use Entra ID (Q41).
resource "azurerm_role_assignment" "insights_reader" {
  scope                = var.insights_id
  role_definition_name = "Monitoring Reader"
  principal_id         = var.principal_id
  description          = "Instead of resource \\"azurerm_application_insights_api_key\\"."
}

variable "insights_id" {
  description = "No azurerm_application_insights_api_key is created for it."
  type        = string
}
`,
      });

      expectClean(runCheck([root]));
    },
  );
});

// ---------------------------------------------------------------------------
// Rule: key-bearing-output (D2 "What the state holds").
// ---------------------------------------------------------------------------

describe('infra-secrets-check: no output exposes a key-bearing attribute', () => {
  it(
    'refuses an output whose value references each key-bearing attribute, in the root and in a module',
    SPAWN,
    () => {
      const outputs = KEY_ATTRIBUTES.map(
        (attribute) => `output "leak_${attribute}" {
  value     = azurerm_example.this.${attribute}
  sensitive = true
}
`,
      ).join('\n');
      const root = scratchRoot({
        'outputs.tf': outputs,
        'modules/monitoring/outputs.tf': `output "ingestion" {
  value = {
    id     = azurerm_example.insights.id
    string = azurerm_example.insights.connection_string
  }
}
`,
      });

      const run = runCheck([root]);

      expectRefused(run);
      for (const attribute of KEY_ATTRIBUTES) {
        expectFinding(run, 'key-bearing-output', 'outputs.tf', `leak_${attribute}`);
      }
      expectFinding(run, 'key-bearing-output', 'modules/monitoring/outputs.tf', 'ingestion');
    },
  );

  it(
    'passes outputs whose value holds no key-bearing attribute, even when the name or description mentions one',
    SPAWN,
    () => {
      const root = scratchRoot({
        'outputs.tf': `output "vault_uri" {
  description = "The vault URI; never a primary_key or a connection_string."
  value       = azurerm_key_vault.this.vault_uri
}

output "primary_key_vault_id" {
  value = azurerm_key_vault.this.id
}

output "connection_string_secret_name" {
  value = "application-insights-connection-string"
}

output "environment" {
  value = var.environment
}
`,
      });

      expectClean(runCheck([root]));
    },
  );
});

// ---------------------------------------------------------------------------
// Rule: key-bearing-resource and key-bearing-export (task 1.2, Q41).
// ---------------------------------------------------------------------------

describe('infra-secrets-check: ACS and Application Insights only through azapi, as task 1.2 decided', () => {
  it(
    'refuses the azurerm ACS, email and Application Insights resources, naming each',
    SPAWN,
    () => {
      const root = scratchRoot({
        'modules/email/main.tf': `resource "azurerm_communication_service" "acs" {
  name                = "tayzu-acs"
  resource_group_name = var.resource_group_name
  data_location       = "Europe"
}

resource "azurerm_email_communication_service" "email" {
  name                = "tayzu-email"
  resource_group_name = var.resource_group_name
  data_location       = "Europe"
}

resource "azurerm_email_communication_service_domain" "domain" {
  name              = "mail.example.invalid"
  email_service_id  = azurerm_email_communication_service.email.id
  domain_management = "CustomerManaged"
}
`,
        'modules/monitoring/main.tf': `resource "azurerm_application_insights" "this" {
  name                = "tayzu-insights"
  location            = var.location
  resource_group_name = var.resource_group_name
  workspace_id        = var.workspace_id
  application_type    = "web"
}
`,
      });

      const run = runCheck([root]);

      expectRefused(run);
      expectFinding(
        run,
        'key-bearing-resource',
        'modules/email/main.tf',
        'azurerm_communication_service.acs',
      );
      expectFinding(
        run,
        'key-bearing-resource',
        'modules/email/main.tf',
        'azurerm_email_communication_service.email',
      );
      expectFinding(
        run,
        'key-bearing-resource',
        'modules/email/main.tf',
        'azurerm_email_communication_service_domain.domain',
      );
      expectFinding(
        run,
        'key-bearing-resource',
        'modules/monitoring/main.tf',
        'azurerm_application_insights.this',
      );
    },
  );

  it(
    'refuses an azapi ACS or Application Insights resource that exports a key-bearing path (list or map form)',
    SPAWN,
    () => {
      const root = scratchRoot({
        'modules/email/main.tf': `resource "azapi_resource" "acs" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "tayzu-acs"
  parent_id = var.resource_group_id
  location  = "global"
  body = {
    properties = {
      dataLocation     = "Europe"
      disableLocalAuth = true
    }
  }
  response_export_values = ["properties.hostName", "properties.primaryKey"]
}
`,
        'modules/monitoring/main.tf': `resource "azapi_resource" "insights" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-insights"
  parent_id = var.resource_group_id
  location  = var.location
  body = {
    kind = "web"
    properties = {
      Application_Type = "web"
      DisableLocalAuth = true
    }
  }
  response_export_values = {
    ingestion = "properties.ConnectionString"
  }
}

resource "azapi_resource" "insights_ikey" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-insights-ikey"
  parent_id = var.resource_group_id
  location  = var.location
  body = {
    kind = "web"
    properties = {
      Application_Type = "web"
    }
  }
  response_export_values = ["properties.InstrumentationKey"]
}
`,
      });

      const run = runCheck([root]);

      expectRefused(run);
      expectFinding(run, 'key-bearing-export', 'modules/email/main.tf', 'azapi_resource.acs');
      expectFinding(
        run,
        'key-bearing-export',
        'modules/monitoring/main.tf',
        'azapi_resource.insights',
      );
      expectFinding(
        run,
        'key-bearing-export',
        'modules/monitoring/main.tf',
        'azapi_resource.insights_ikey',
      );
    },
  );

  it(
    'refuses an azapi Application Insights resource that exports the whole response ("*")',
    SPAWN,
    () => {
      const root = scratchRoot({
        'modules/monitoring/main.tf': `resource "azapi_resource" "insights_all" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-insights"
  parent_id = var.resource_group_id
  location  = var.location
  body = {
    kind = "web"
    properties = {
      Application_Type = "web"
    }
  }
  response_export_values = ["*"]
}
`,
      });

      const run = runCheck([root]);

      expectRefused(run);
      expectFinding(
        run,
        'key-bearing-export',
        'modules/monitoring/main.tf',
        'azapi_resource.insights_all',
      );
    },
  );

  it(
    'passes the azapi ACS and Application Insights resources with key-free exports or none',
    SPAWN,
    () => {
      const root = scratchRoot({
        'modules/email/main.tf': `resource "azapi_resource" "acs" {
  type      = "Microsoft.Communication/communicationServices@2026-03-18"
  name      = "tayzu-acs"
  parent_id = var.resource_group_id
  location  = "global"
  body = {
    properties = {
      dataLocation     = "Europe"
      disableLocalAuth = true
    }
  }
  response_export_values = ["properties.hostName"]
}
`,
        'modules/monitoring/main.tf': `resource "azapi_resource" "insights" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-insights"
  parent_id = var.resource_group_id
  location  = var.location
  body = {
    kind = "web"
    properties = {
      Application_Type    = "web"
      DisableLocalAuth    = true
      WorkspaceResourceId = var.workspace_id
    }
  }
  response_export_values = ["properties.AppId"]
}

resource "azapi_resource" "insights_quiet" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = "tayzu-insights-quiet"
  parent_id = var.resource_group_id
  location  = var.location
  body = {
    kind = "web"
    properties = {
      Application_Type = "web"
      DisableLocalAuth = true
    }
  }
}
`,
      });

      expectClean(runCheck([root]));
    },
  );
});

// ---------------------------------------------------------------------------
// Rule: key-bearing-resource and key-bearing-export for the storage account (task 5.6, Q81).
// ---------------------------------------------------------------------------

describe('infra-secrets-check: the Cloud Shell storage account only through azapi (046 task 5.6, Q81)', () => {
  it('refuses an azurerm_storage_account, naming it', SPAWN, () => {
    const root = scratchRoot({
      'modules/operator/main.tf': `resource "azurerm_storage_account" "cloud_shell" {
  name                            = "tayzucloudshell"
  resource_group_name             = var.resource_group_name
  location                        = var.location
  account_tier                    = "Standard"
  account_replication_type        = "ZRS"
  public_network_access_enabled   = false
  shared_access_key_enabled       = true
  min_tls_version                 = "TLS1_2"
  https_traffic_only_enabled      = true
  allow_nested_items_to_be_public = false
}
`,
    });

    const run = runCheck([root]);

    expectRefused(run);
    expectFinding(
      run,
      'key-bearing-resource',
      'modules/operator/main.tf',
      'azurerm_storage_account.cloud_shell',
    );
  });

  it('refuses an azapi storage account that exports its keys or the whole response', SPAWN, () => {
    const root = scratchRoot({
      'modules/operator/main.tf': `resource "azapi_resource" "storage_keys" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzucloudshell"
  parent_id = var.resource_group_id
  location  = var.location
  body = {
    kind = "StorageV2"
    sku = {
      name = "Standard_ZRS"
    }
    properties = {
      publicNetworkAccess = "Disabled"
    }
  }
  response_export_values = ["keys"]
}

resource "azapi_resource" "storage_all" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzucloudshellall"
  parent_id = var.resource_group_id
  location  = var.location
  body = {
    kind = "StorageV2"
    sku = {
      name = "Standard_ZRS"
    }
    properties = {
      publicNetworkAccess = "Disabled"
    }
  }
  response_export_values = ["*"]
}
`,
    });

    const run = runCheck([root]);

    expectRefused(run);
    expectFinding(
      run,
      'key-bearing-export',
      'modules/operator/main.tf',
      'azapi_resource.storage_keys',
    );
    expectFinding(
      run,
      'key-bearing-export',
      'modules/operator/main.tf',
      'azapi_resource.storage_all',
    );
  });

  it(
    'passes an azapi storage account, its file service and its share with no export',
    SPAWN,
    () => {
      const root = scratchRoot({
        'modules/operator/main.tf': `resource "azapi_resource" "storage" {
  type      = "Microsoft.Storage/storageAccounts@2025-06-01"
  name      = "tayzucloudshell"
  parent_id = var.resource_group_id
  location  = var.location
  body = {
    kind = "StorageV2"
    sku = {
      name = "Standard_ZRS"
    }
    properties = {
      publicNetworkAccess      = "Disabled"
      supportsHttpsTrafficOnly = true
      minimumTlsVersion        = "TLS1_2"
      allowBlobPublicAccess    = false
      allowSharedKeyAccess     = true
      networkAcls = {
        defaultAction = "Deny"
        bypass        = "None"
      }
    }
  }
}

resource "azapi_resource" "file_service" {
  type      = "Microsoft.Storage/storageAccounts/fileServices@2025-06-01"
  name      = "default"
  parent_id = azapi_resource.storage.id
  body = {
    properties = {
      shareDeleteRetentionPolicy = {
        enabled = true
        days    = 7
      }
    }
  }
}

resource "azapi_resource" "share" {
  type      = "Microsoft.Storage/storageAccounts/fileServices/shares@2025-06-01"
  name      = "cloud-shell"
  parent_id = azapi_resource.file_service.id
  body = {
    properties = {
      shareQuota = 6
    }
  }
}
`,
      });

      expectClean(runCheck([root]));
    },
  );
});

// ---------------------------------------------------------------------------
// Rule: key-bearing-resource and key-bearing-export for the relay (task 5.6, Q82).
// ---------------------------------------------------------------------------

describe('infra-secrets-check: the Cloud Shell relay only through azapi (046 task 5.6, Q82)', () => {
  it('refuses an azurerm_relay_namespace, naming it', SPAWN, () => {
    const root = scratchRoot({
      'modules/operator/main.tf': `resource "azurerm_relay_namespace" "cloud_shell" {
  name                = "tayzu-cloud-shell-relay"
  location            = var.location
  resource_group_name = var.resource_group_name
  sku_name            = "Standard"
}
`,
    });

    const run = runCheck([root]);

    expectRefused(run);
    expectFinding(
      run,
      'key-bearing-resource',
      'modules/operator/main.tf',
      'azurerm_relay_namespace.cloud_shell',
    );
  });

  it(
    'refuses an azapi relay that exports its keys, a connection string or the whole response',
    SPAWN,
    () => {
      const relay = (
        name: string,
        exports: string,
      ): string => `resource "azapi_resource" "${name}" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = "tayzu-${name.replace(/_/g, '-')}"
  parent_id = var.resource_group_id
  location  = var.location
  body = {
    sku = {
      name = "Standard"
      tier = "Standard"
    }
  }
  response_export_values = ${exports}
}
`;
      const root = scratchRoot({
        'modules/operator/main.tf': [
          relay('relay_keys', '["keys"]'),
          relay('relay_connection', '{\n    endpoint = "properties.primaryConnectionString"\n  }'),
          relay('relay_all', '["*"]'),
        ].join('\n'),
      });

      const run = runCheck([root]);

      expectRefused(run);
      for (const name of ['relay_keys', 'relay_connection', 'relay_all']) {
        expectFinding(
          run,
          'key-bearing-export',
          'modules/operator/main.tf',
          `azapi_resource.${name}`,
        );
      }
    },
  );

  it('passes an azapi relay with no export', SPAWN, () => {
    const root = scratchRoot({
      'modules/operator/main.tf': `resource "azapi_resource" "relay" {
  type      = "Microsoft.Relay/namespaces@2024-01-01"
  name      = "tayzu-cloud-shell-relay"
  parent_id = var.resource_group_id
  location  = var.location
  body = {
    sku = {
      name = "Standard"
      tier = "Standard"
    }
  }
}
`,
    });

    expectClean(runCheck([root]));
  });
});

// ---------------------------------------------------------------------------
// Rule: key-bearing-resource for data sources (D2 "What the state holds", Q41).
// ---------------------------------------------------------------------------

describe('infra-secrets-check: no data source reads key material into the state', () => {
  it(
    'hardening: refuses data "azurerm_application_insights", "azurerm_communication_service" and "azurerm_log_analytics_workspace", naming each as data.<type>.<name>',
    SPAWN,
    () => {
      const root = scratchRoot({
        'modules/monitoring/data.tf': `data "azurerm_application_insights" "this" {
  name                = "tayzu-insights"
  resource_group_name = var.resource_group_name
}

data "azurerm_log_analytics_workspace" "logs" {
  name                = "tayzu-logs"
  resource_group_name = var.resource_group_name
}
`,
        'modules/email/data.tf': `data "azurerm_communication_service" "acs" {
  name                = "tayzu-acs"
  resource_group_name = var.resource_group_name
}
`,
      });

      const run = runCheck([root]);

      expectRefused(run);
      expectFinding(
        run,
        'key-bearing-resource',
        'modules/monitoring/data.tf',
        'data.azurerm_application_insights.this',
      );
      expectFinding(
        run,
        'key-bearing-resource',
        'modules/monitoring/data.tf',
        'data.azurerm_log_analytics_workspace.logs',
      );
      expectFinding(
        run,
        'key-bearing-resource',
        'modules/email/data.tf',
        'data.azurerm_communication_service.acs',
      );
    },
  );

  it(
    'hardening: passes the key-free data sources of the real root, the workspace resource, and comments or strings that mention the refused data types',
    SPAWN,
    () => {
      const root = scratchRoot({
        'main.tf': `# Never data "azurerm_application_insights" "x" {}: it reads the connection string.
// Nor data "azurerm_communication_service" or data "azurerm_log_analytics_workspace".
data "azurerm_client_config" "current" {}

data "azurerm_resource_group" "environment" {
  name = "tayzu-\${var.environment}"
}

variable "environment" {
  description = "Read through no data \\"azurerm_log_analytics_workspace\\" block."
  type        = string
}
`,
        'modules/monitoring/main.tf': `resource "azurerm_log_analytics_workspace" "this" {
  name                         = "tayzu-logs"
  location                     = var.location
  resource_group_name          = var.resource_group_name
  sku                          = "PerGB2018"
  local_authentication_enabled = false
}
`,
      });

      expectClean(runCheck([root]));
    },
  );
});

// ---------------------------------------------------------------------------
// Fail closed.
// ---------------------------------------------------------------------------

describe('infra-secrets-check: fails closed', () => {
  it(
    'fails on a JSON file with an unsafe key (__proto__, constructor or prototype), naming the file',
    SPAWN,
    () => {
      const root = scratchRoot({
        // Written as text: an object literal would set the prototype instead of a key.
        'workloads.json': '{ "jobs": { "__proto__": { "polluted": true } } }\n',
        'environments/sandbox.tfvars.json':
          '{ "environment": "sandbox", "nested": { "constructor": 1 } }\n',
      });

      const run = runCheck([root]);

      expectRefused(run);
      expect(run.output).toContain('workloads.json');
      expect(run.output).toContain('environments/sandbox.tfvars.json');
    },
  );

  it('fails on a JSON file it cannot parse, naming the file', SPAWN, () => {
    const root = scratchRoot({ 'environments/sandbox.tfvars.json': '{ "environment": \n' });

    const run = runCheck([root]);

    expectRefused(run);
    expect(run.output).toContain('environments/sandbox.tfvars.json');
  });

  it('fails when the root does not exist', SPAWN, () => {
    const root = scratchRoot({});

    expectRefused(runCheck([join(root, 'missing')]));
  });
});

// ---------------------------------------------------------------------------
// The real files.
// ---------------------------------------------------------------------------

/** Every file under `dir` (recursive), skipping `.terraform` directories. */
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '.terraform' ? [] : walk(full);
    return [full];
  });
}

function infraFiles(suffix: string): string[] {
  return walk(INFRA_DIR).filter((path) => path.endsWith(suffix));
}

function relativeToInfra(path: string): string {
  return relative(INFRA_DIR, path).split(sep).join('/');
}

/** HCL with `#` and `//` comments removed outside strings. */
function stripHclComments(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] ?? '';
    if (inString) {
      out += char;
      if (char === '\\') {
        out += text[i + 1] ?? '';
        i += 1;
      } else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === '#' || (char === '/' && text[i + 1] === '/')) {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }
    out += char;
  }
  return out;
}

interface HclBlock {
  readonly kind: string;
  readonly labels: readonly string[];
  readonly body: string;
}

/** The top-level blocks of a comment-stripped HCL text, bodies brace-matched. */
function hclBlocks(text: string): HclBlock[] {
  const blocks: HclBlock[] = [];
  const header = /^([a-z_]+)((?:\s+"[^"]*")*)\s*\{/gm;
  for (const match of text.matchAll(header)) {
    const start = match.index + match[0].length;
    let depth = 1;
    let inString = false;
    let i = start;
    for (; i < text.length && depth > 0; i += 1) {
      const char = text[i];
      if (inString) {
        if (char === '\\') i += 1;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
    }
    blocks.push({
      kind: match[1] ?? '',
      labels: [...(match[2] ?? '').matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? ''),
      body: text.slice(start, i - 1),
    });
  }
  return blocks;
}

function realBlocks(): { file: string; block: HclBlock }[] {
  return infraFiles('.tf').flatMap((path) =>
    hclBlocks(stripHclComments(read(path))).map((block) => ({
      file: relativeToInfra(path),
      block,
    })),
  );
}

/** The string literals of a block's `response_export_values` (list or map form). */
function exportPaths(body: string): string[] | undefined {
  const at = /\bresponse_export_values\s*=\s*([[{])/.exec(body);
  if (at === null) return undefined;
  const open = at[1] ?? '[';
  const close = open === '[' ? ']' : '}';
  const start = at.index + at[0].length;
  let depth = 1;
  let i = start;
  for (; i < body.length && depth > 0; i += 1) {
    if (body[i] === open) depth += 1;
    else if (body[i] === close) depth -= 1;
  }
  return [...body.slice(start, i - 1).matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? '');
}

function unsafeKey(): never {
  throw new Error('an infra JSON file holds an unsafe key (__proto__, constructor or prototype)');
}

/** Every Secret-class name given a non-empty string value somewhere in `value`. */
function literalSecrets(
  value: unknown,
  secretNames: ReadonlySet<string>,
  topLevelVariables: boolean,
): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item: unknown) => literalSecrets(item, secretNames, false));
  }
  if (!isRecord(value)) return [];
  const found: string[] = [];
  const upper = new Set([...secretNames].map((name) => name.toUpperCase()));
  const nameField = value.name;
  if (
    typeof nameField === 'string' &&
    secretNames.has(nameField) &&
    typeof value.value === 'string' &&
    value.value !== ''
  ) {
    found.push(nameField);
  }
  for (const [key, child] of Object.entries(value)) {
    const isSecretKey = topLevelVariables ? upper.has(key.toUpperCase()) : secretNames.has(key);
    if (isSecretKey && typeof child === 'string' && child !== '') found.push(key);
    found.push(...literalSecrets(child, secretNames, false));
  }
  return found;
}

describe('infra/: the real files hold no secret value and no exported key material', () => {
  it('the check passes over the real infra/ by default and when given the directory', SPAWN, () => {
    expectClean(runCheck([]));
    expectClean(runCheck([INFRA_DIR]));
  });

  it('no Secret-class name of the inventory has a value in any infra/**/*.json', async () => {
    const { readSecretNames } = await checkModule();
    const secretNames = readSecretNames();
    const files = infraFiles('.json');
    expect(files.map(relativeToInfra)).toContain('workloads.json');

    for (const path of files) {
      const parsed = safeCopy(JSON.parse(read(path)) as unknown, unsafeKey);
      const isVariablesFile = path.endsWith('.tfvars.json');
      expect(literalSecrets(parsed, secretNames, isVariablesFile), relativeToInfra(path)).toEqual(
        [],
      );
    }
  });

  it('no resource "azurerm_key_vault_secret" or "random_password" is declared', () => {
    const forbidden = realBlocks()
      .filter(({ block }) => block.kind === 'resource')
      .filter(({ block }) =>
        ['azurerm_key_vault_secret', 'random_password'].includes(block.labels[0] ?? ''),
      )
      .map(({ file, block }) => `${file}: ${block.labels.join('.')}`);

    expect(forbidden).toEqual([]);
  });

  it('no output references a key-bearing attribute', () => {
    const attribute = new RegExp(`\\.(?:${KEY_ATTRIBUTES.join('|')})\\b`);
    const outputs = realBlocks().filter(({ block }) => block.kind === 'output');
    expect(outputs.length, 'the root declares outputs').toBeGreaterThan(0);

    const leaking = outputs
      .filter(({ block }) =>
        attribute.test(block.body.replace(/^\s*description\s*=\s*"(?:[^"\\]|\\.)*"\s*$/gm, '')),
      )
      .map(({ file, block }) => `${file}: ${block.labels[0] ?? ''}`);

    expect(leaking).toEqual([]);
  });

  it('ACS, Application Insights, the storage account and the relay are not azurerm resources, and their azapi resources export no key-bearing path', () => {
    const resources = realBlocks().filter(({ block }) => block.kind === 'resource');

    const azurerm = resources
      .filter(({ block }) => KEY_BEARING_AZURERM.test(block.labels[0] ?? ''))
      .map(({ file, block }) => `${file}: ${block.labels.join('.')}`);
    expect(azurerm).toEqual([]);

    const exporting = resources
      .filter(({ block }) => block.labels[0] === 'azapi_resource')
      .filter(({ block }) => {
        const type = /^\s*type\s*=\s*"([^"]*)"/m.exec(block.body)?.[1] ?? '';
        return KEY_FREE_AZAPI_TYPE.test(type);
      })
      .filter(({ block }) =>
        (exportPaths(block.body) ?? []).some((path) => KEY_BEARING_EXPORT.test(path)),
      )
      .map(({ file, block }) => `${file}: ${block.labels.join('.')}`);
    expect(exporting).toEqual([]);
  });

  it('hardening: no Application Insights API key is created and no data source reads key material; the key-free data sources are in use', () => {
    const blocks = realBlocks();

    const apiKeys = blocks
      .filter(({ block }) => block.kind === 'resource')
      .filter(({ block }) => block.labels[0] === 'azurerm_application_insights_api_key')
      .map(({ file, block }) => `${file}: ${block.labels.join('.')}`);
    expect(apiKeys).toEqual([]);

    const data = blocks.filter(({ block }) => block.kind === 'data');
    const keyBearingData = data
      .filter(({ block }) =>
        [
          'azurerm_application_insights',
          'azurerm_communication_service',
          'azurerm_log_analytics_workspace',
        ].includes(block.labels[0] ?? ''),
      )
      .map(({ file, block }) => `${file}: data.${block.labels.join('.')}`);
    expect(keyBearingData).toEqual([]);

    const dataTypes = new Set(data.map(({ block }) => block.labels[0] ?? ''));
    expect(dataTypes, 'the real root reads azurerm_client_config').toContain(
      'azurerm_client_config',
    );
    expect(dataTypes, 'the real root reads azurerm_resource_group').toContain(
      'azurerm_resource_group',
    );
  });
});

// ---------------------------------------------------------------------------
// infra-check.sh runs the check.
// ---------------------------------------------------------------------------

/**
 * The lines the shell runs: comments and blank lines dropped, `\` continuations and
 * pipelines broken after a trailing `|` joined into one line.
 */
function codeLines(text: string): string[] {
  return text
    .replace(/\\\n\s*/g, ' ')
    .replace(/\|\n\s*/g, '| ')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));
}

describe('infra-check.sh runs infra-secrets-check.ts', () => {
  it('invokes it with tsx outside Docker, before any download, with no way to pass silently', () => {
    const lines = codeLines(read(INFRA_CHECK_PATH));
    const invocation = /\btsx\b[^\n]*(?:scripts\/ci|\$\{?SCRIPT_DIR\}?)\/infra-secrets-check\.ts\b/;

    const at = lines.findIndex((line) => invocation.test(line));
    expect(
      at,
      'infra-check.sh runs `tsx scripts/ci/infra-secrets-check.ts`',
    ).toBeGreaterThanOrEqual(0);
    const line = lines[at] ?? '';
    expect(line, 'outside Docker').not.toMatch(/\bdocker\b/);
    expect(line, 'never silenced').not.toMatch(/\|\|\s*(?:true|:)(?=\s|;|$)|&&\s*true\b/);

    // A download that cannot run is a local SKIP that exits the script, so the check,
    // which needs no network, comes before the first download.
    const firstDownload = lines.findIndex((l) => /^\s*install_binary\s+"/.test(l));
    expect(firstDownload, 'infra-check.sh downloads its pinned tools').toBeGreaterThanOrEqual(0);
    expect(at, 'the secrets check runs before the first download').toBeLessThan(firstDownload);
  });
});

// ---------------------------------------------------------------------------
// gitleaks over infra/.
// ---------------------------------------------------------------------------

describe('gitleaks over infra/ is not silenced', () => {
  /** The tracked files under infra/, plus sample paths a new file would take. */
  function infraPaths(): string[] {
    const tracked = execFileSync('git', ['ls-files', '-z', 'infra'], {
      cwd: repoRoot,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((path) => path !== '');
    return [
      ...tracked,
      'infra/main.tf',
      'infra/workloads.json',
      'infra/environments/production.tfvars.json',
      'infra/modules/vault/main.tf',
    ];
  }

  it('.gitleaks.toml keeps the default rules and has no allowlist path covering infra/', () => {
    const config = read(GITLEAKS_CONFIG_PATH);
    expect(config).toMatch(/^\[extend\]\s*\n\s*useDefault\s*=\s*true\s*$/m);

    const pathArrays = [...config.matchAll(/^\s*paths\s*=\s*\[([\s\S]*?)\]/gm)].map(
      (m) => m[1] ?? '',
    );
    const patterns = pathArrays.flatMap((array) =>
      [...array.matchAll(/'''([\s\S]*?)'''|"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map(
        (m) => m[1] ?? m[2] ?? m[3] ?? '',
      ),
    );
    expect(patterns.length, 'the allowlists are path-scoped').toBeGreaterThan(0);

    for (const pattern of patterns) {
      const regex = new RegExp(pattern);
      for (const path of infraPaths()) {
        expect(regex.test(path), `allowlist path ${pattern} covers ${path}`).toBe(false);
      }
    }
  });

  it('.gitleaksignore has no fingerprint for a file under infra/', () => {
    if (!existsSync(GITLEAKS_IGNORE_PATH)) return;
    const entries = read(GITLEAKS_IGNORE_PATH)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'));

    for (const entry of entries) {
      // commit:file:rule:line, or file:rule:line.
      const parts = entry.split(':');
      const file = /^[0-9a-f]{40}$/.test(parts[0] ?? '') ? parts[1] : parts[0];
      expect(file?.startsWith('infra/'), entry).toBe(false);
    }
  });
});

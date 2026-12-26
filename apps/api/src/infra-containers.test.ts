/**
 * `046` task 6.4 (design D1, D6, D7, D9, D15; Resolved decisions Q28, Q33, Q50): the API
 * app's shape. D6: "**API app**: its ingress serves only the environment's VNET (D3, N8),
 * used by the Private Link origin; `minReplicas 1` (`openspec/project.md:113`),
 * `maxReplicas` 3 in production and 2 in the sandbox (Q33: two replicas let `049` exercise
 * the shared limiters) [...]. Liveness and startup probes on `GET /healthz`. Containers: the
 * application image (command default) and the Cerbos sidecar image (D7) bound to loopback
 * only (Q50); `CERBOS_ADDRESS` points at loopback." And: "**Images are not owned by
 * OpenTofu**: every container's `image` is in `lifecycle.ignore_changes`, so `apply`
 * changes infrastructure and the pipeline changes images, always by digest (D9, Q28)."
 * D15: "`infra-containers.test.ts` likewise holds a text rule for
 * `lifecycle.ignore_changes`".
 *
 * Task 6.4 Verify: policies `TAYZU_APP_001` (`minReplicas 1` and `maxReplicas` from the
 * ceiling variable), `TAYZU_APP_002` (liveness and startup probes on `/healthz`) and
 * `TAYZU_APP_003` (two containers, the sidecar's address on loopback), and a text rule
 * asserting every container image in `lifecycle.ignore_changes`; `infra-environments.test.ts`
 * asserts the ceilings 3 and 2.
 *
 * ## Contract (red phase: the API app has one container, no probes, no replica bounds)
 *
 * - Policies, YAML under `infra/__fixtures__/checkov` (D2), each grading only the app named
 *   `tayzu-api` (every other `azurerm_container_app` passes):
 *   - `TAYZU_APP_001`: `template.min_replicas = 1` and `template.max_replicas` declared and
 *     at least 1;
 *   - `TAYZU_APP_002`: the container named `api` has a `liveness_probe` and a
 *     `startup_probe`, each `transport = "HTTP"`, `port = 3000` (the port the app's ingress
 *     targets) and `path = "/healthz"` (`server.ts`'s health route);
 *   - `TAYZU_APP_003`: exactly two `template.container` blocks, one named `api` (the
 *     application image) and one named `cerbos` (the sidecar image of D7); the `cerbos`
 *     container sets neither `command` nor `args`, so it runs the image's own
 *     `config/cerbos.production.yaml`, which binds loopback (Q50); the ingress does not
 *     target the sidecar's ports, 3592 or 3593.
 * - Zero failed checks for each policy with each environment's variables file.
 * - Not vacuous: with each environment's variables file, each policy evaluates exactly one
 *   app named `tayzu-api`, and passes it (Checkov ignores an unknown `--check` id, and
 *   passes every other app).
 * - "`maxReplicas` from the ceiling variable" (D1 "Environment differences are variables
 *   only: [...] replica ceilings"), which a value check cannot see: each environment is
 *   scanned again with a copy of its variables file whose root variable `api_max_replicas`
 *   is a sentinel no environment has, against the fixture policy
 *   `__fixtures__/checkov-app-001/sentinel-checks/TAYZU_APP_901.yaml`, which requires the
 *   sentinel as the API app's `max_replicas`. A literal ceiling, or one read from another
 *   variable, fails it. The values themselves (3 and 2) are `infra-environments.test.ts`.
 * - "`CERBOS_ADDRESS` points at loopback": the API's variables are rendered from
 *   `infra/workloads.json` by a dynamic block that Checkov does not expand, so this file
 *   reads the manifest: the `tayzu-api` entry's `CERBOS_ADDRESS` is `127.0.0.1` and the
 *   gRPC port that `config/cerbos.production.yaml` binds on `127.0.0.1` (D7, Q50).
 * - The port: `main.ts` requires `PORT` (no default), so the `tayzu-api` entry of
 *   `infra/workloads.json` sets `PORT` once, as a plain decimal value, equal to the API
 *   ingress's `target_port` and to the `api` container's liveness and startup probe `port`
 *   in `infra/modules/containers/main.tf`, each read from its file; and `main.ts` still
 *   reads `env.PORT`, so a renamed variable breaks the test.
 * - Text rule (D6 "every container's `image`"; D9, Q28): in every `.tf` file under
 *   `infra/`, every `azurerm_container_app` and `azurerm_container_app_job` lists in its
 *   `lifecycle { ignore_changes = [...] }` the path `template[0].container[<i>].image` of
 *   each of its `container` blocks (static or `dynamic "container"`, counted in order) and
 *   `template[0].init_container[<i>].image` of each `init_container`. `ignore_changes =
 *   all` does not count: it would stop `apply` changing infrastructure. The rule covers the
 *   collector app and the jobs too ("every container").
 * - Self-tests over `__fixtures__/checkov-app-00{1,2,3}/` (never part of `infra/`): each
 *   policy fails each bad resource and passes each good one; the sentinel policy passes a
 *   ceiling from the variable and fails a literal one and one from another variable; the
 *   text rule flags each missing image path.
 * - The pinned Checkov cannot run: the test fails with the runner's message, never skips
 *   (D2; the runner's own failure tests are in `infra-network.test.ts`).
 *
 * ## The shape the implementation needs (for the implementer)
 *
 * - A root variable `api_max_replicas` (`type = number`), set in
 *   `infra/environments/<env>.tfvars.json` (production 3, sandbox 2), passed to
 *   `module "containers"`, which sets the API app's `template.max_replicas` from it, with
 *   `template.min_replicas = 1`.
 * - The API app's containers: `api` (the application image, `var.api_image`, with the
 *   probes above) and `cerbos` (the sidecar image built by the release, a variable like
 *   `var.api_image`; no `command`, no `args`). The API's ingress keeps `target_port = 3000`,
 *   and the manifest's `tayzu-api` entry gains `{ "name": "PORT", "value": "3000" }`.
 * - `lifecycle.ignore_changes` of the API app lists `template[0].container[0].image` and
 *   `template[0].container[1].image`; the collector app lists its container's image too.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isRecord, safeCopy } from '../../../scripts/ci/safe-json.js';
import {
  CHECKOV_EXTERNAL_CHECKS_DIR,
  describeResult,
  environmentVarFiles,
  INFRA_DIR,
  outcomeOf,
  registeredPolicyIds,
  REPO_ROOT,
  runCheckov,
  type CheckovPolicyOutcome,
  type CheckovReport,
  type CheckovResult,
} from './__fixtures__/checkov-runner.js';
import { attribute, childBlocks, evaluate } from './__fixtures__/hcl-eval.js';
import {
  API_GITHUB_PLAIN_VARIABLES,
  API_GITHUB_SECRETS,
  API_WORKFLOW_SECRETS,
  appBlock,
  containerOf,
  containersModule,
  containersOf,
  GITHUB_SWITCH,
  instanceCount,
  INTEGRATIONS_WORKER,
  receivedBy,
  switches,
  type WorkerInfra,
  WORKERS,
} from './__fixtures__/workers-infra.js';

const APP_POLICIES = [
  { id: 'TAYZU_APP_001', about: 'minReplicas 1 and a declared ceiling' },
  { id: 'TAYZU_APP_002', about: 'liveness and startup probes on /healthz' },
  { id: 'TAYZU_APP_003', about: 'the application and the Cerbos sidecar on loopback' },
] as const;

type AppPolicyId = (typeof APP_POLICIES)[number]['id'];

const APP_POLICY_IDS: AppPolicyId[] = APP_POLICIES.map((policy) => policy.id);

const CONTAINER_APP = 'azurerm_container_app';
const CONTAINER_APP_JOB = 'azurerm_container_app_job';
/** The API app's name (the `tayzu-<workload>` names of D6). */
const API_APP_NAME = 'tayzu-api';

/** The root variable of the API's replica ceiling (D1 "replica ceilings", D6, Q33). */
const CEILING_VARIABLE = 'api_max_replicas';
/** A ceiling no environment has; `TAYZU_APP_901.yaml` requires it on the API app. */
const SENTINEL_CEILING = 87;
const SENTINEL_POLICY = 'TAYZU_APP_901';

const FIXTURES_ROOT = fileURLToPath(new URL('./__fixtures__/', import.meta.url));
const SENTINEL_CHECKS_DIR = join(FIXTURES_ROOT, 'checkov-app-001', 'sentinel-checks');

const WORKLOADS_PATH = join(INFRA_DIR, 'workloads.json');
const CERBOS_PRODUCTION_CONFIG = join(REPO_ROOT, 'config', 'cerbos.production.yaml');

/** Each Checkov container takes about 10 s to start; the runs go in parallel. */
const CHECKOV_TIMEOUT_MS = 300_000;

const ENVIRONMENTS = environmentVarFiles();
const environmentNames = ENVIRONMENTS.map(({ environment }) => environment);

function fixtureDir(policy: AppPolicyId): string {
  return join(FIXTURES_ROOT, `checkov-app-${policy.slice(-3)}`);
}

function unsafeKey(): never {
  throw new Error('a JSON file holds an unsafe key (__proto__, constructor or prototype)');
}

function readJsonObject(path: string): Record<string, unknown> {
  const copy = safeCopy(JSON.parse(readFileSync(path, 'utf8')) as unknown, unsafeKey);
  if (!isRecord(copy)) throw new Error(`${path} is not a JSON object`);
  return copy;
}

/**
 * A copy of a variables file with the ceiling set to the sentinel, written under `dir`.
 * The key is set whether or not the file already has it: a file without it is reported by
 * the sentinel run (nothing passes) and by `infra-environments.test.ts`.
 */
function writeSentinelVarFile(source: string, dir: string): string {
  const target = join(dir, basename(source).replace(/\.tfvars\.json$/, '.sentinel.tfvars.json'));
  writeFileSync(
    target,
    JSON.stringify({ ...readJsonObject(source), [CEILING_VARIABLE]: SENTINEL_CEILING }),
  );
  return target;
}

/**
 * The resource type of a Checkov address: the segment before the resource name, for
 * example `azurerm_container_app` in `module.containers.azurerm_container_app.api`.
 */
function resourceType(address: string): string {
  const match = /([a-z0-9_]+)\.[^.[]+(?:\[[^\]]*\])?$/.exec(address);
  return match?.[1] ?? '';
}

function resources(results: readonly CheckovResult[]): string[] {
  return [...new Set(results.map((result) => result.resource))].sort();
}

/** The container apps among `results` whose source declares `name = "tayzu-api"`. */
function apiApps(results: readonly CheckovResult[]): CheckovResult[] {
  const nameLine = new RegExp(`^\\s*name\\s*=\\s*"${API_APP_NAME}"\\s*$`, 'm');
  return results.filter(
    (result) => resourceType(result.resource) === CONTAINER_APP && nameLine.test(result.code),
  );
}

let scratch = '';
const appRuns = new Map<string, CheckovReport>();
const sentinelRuns = new Map<string, CheckovReport>();
const appFixtureRuns = new Map<AppPolicyId, CheckovReport>();
let sentinelFixtureRun: CheckovReport | undefined;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'tayzu-checkov-app-'));
  const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
    const [real, sentinel] = await Promise.all([
      runCheckov({ checks: APP_POLICY_IDS, varFile: path }),
      runCheckov({
        checks: [SENTINEL_POLICY],
        varFile: writeSentinelVarFile(path, scratch),
        externalChecksDir: SENTINEL_CHECKS_DIR,
      }),
    ]);
    appRuns.set(environment, real);
    sentinelRuns.set(environment, sentinel);
  });
  const fixtureRuns = APP_POLICY_IDS.map(async (policy) => {
    const directory = fixtureDir(policy);
    appFixtureRuns.set(
      policy,
      await runCheckov({
        checks: [policy],
        varFile: join(directory, 'fixture.tfvars.json'),
        directory,
      }),
    );
  });
  const sentinelFixture = (async () => {
    const directory = fixtureDir('TAYZU_APP_001');
    sentinelFixtureRun = await runCheckov({
      checks: [SENTINEL_POLICY],
      varFile: writeSentinelVarFile(join(directory, 'fixture.tfvars.json'), scratch),
      directory,
      externalChecksDir: SENTINEL_CHECKS_DIR,
    });
  })();
  await Promise.all([...environmentRuns, ...fixtureRuns, sentinelFixture]);
}, CHECKOV_TIMEOUT_MS);

afterAll(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
});

function appRun(environment: string): CheckovReport {
  const found = appRuns.get(environment);
  if (found === undefined) throw new Error(`no Checkov run of the app policies for ${environment}`);
  return found;
}

function sentinelRun(environment: string): CheckovPolicyOutcome {
  const found = sentinelRuns.get(environment);
  if (found === undefined) throw new Error(`no sentinel Checkov run for ${environment}`);
  return outcomeOf(found, SENTINEL_POLICY);
}

function appFixture(policy: AppPolicyId): CheckovPolicyOutcome {
  const report = appFixtureRuns.get(policy);
  if (report === undefined) throw new Error(`no Checkov run of the ${policy} fixture`);
  return outcomeOf(report, policy);
}

function sentinelFixture(): CheckovPolicyOutcome {
  if (sentinelFixtureRun === undefined) throw new Error('no sentinel run of the app-001 fixture');
  return outcomeOf(sentinelFixtureRun, SENTINEL_POLICY);
}

const environmentPolicyPairs = environmentNames.flatMap((environment) =>
  APP_POLICIES.map((policy) => ({ environment, ...policy })),
);

describe("infra: the API app's replicas, probes and sidecar (046 D6, Q33, Q50)", () => {
  it.each(APP_POLICY_IDS)('%s is a policy registered under infra/__fixtures__/checkov', (id) => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${id} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(id);
  });

  it.each(environmentPolicyPairs)(
    '$environment: zero failed $id checks ($about) with the environment variables file',
    ({ environment, id }) => {
      const outcome = outcomeOf(appRun(environment), id);
      expect(outcome.failed.map(describeResult), `resources failing ${id}`).toEqual([]);
    },
  );

  it.each(environmentPolicyPairs)(
    '$environment: $id evaluates exactly one app named tayzu-api, and passes it ($about)',
    ({ environment, id }) => {
      const outcome = outcomeOf(appRun(environment), id);
      expect(
        apiApps([...outcome.passed, ...outcome.failed]).map(describeResult),
        `${id} evaluated ${CONTAINER_APP} named "${API_APP_NAME}" (the root declares exactly one)`,
      ).toHaveLength(1);
      expect(
        apiApps(outcome.passed).map(describeResult),
        `${id} passed no ${CONTAINER_APP} named "${API_APP_NAME}"`,
      ).toHaveLength(1);
    },
  );

  it.each(environmentNames)(
    `%s: the API app's maxReplicas comes from the root variable ${CEILING_VARIABLE}`,
    (environment) => {
      const outcome = sentinelRun(environment);
      expect(
        outcome.failed.map(describeResult),
        `API apps whose max_replicas does not follow ${CEILING_VARIABLE} (a literal ceiling, ` +
          `or another variable)`,
      ).toEqual([]);
      expect(
        apiApps(outcome.passed).map(describeResult),
        `no API app took the sentinel ceiling ${String(SENTINEL_CEILING)} of ${CEILING_VARIABLE}: ` +
          'the root does not pass it to the app',
      ).toHaveLength(1);
    },
  );

  it("the API's CERBOS_ADDRESS points at the sidecar's gRPC listener on loopback (D6, D7, Q50)", () => {
    const config = readFileSync(CERBOS_PRODUCTION_CONFIG, 'utf8');
    const listen = /^\s*grpcListenAddr:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(config)?.[1];
    expect(listen, `no grpcListenAddr in ${CERBOS_PRODUCTION_CONFIG}`).toBeDefined();
    const [host, port] = (listen ?? '').split(':');
    expect(host, 'the sidecar binds its gRPC listener on loopback only (Q50)').toBe('127.0.0.1');
    expect(port ?? '', 'the gRPC listener has a port').toMatch(/^\d+$/);

    const manifest = readJsonObject(WORKLOADS_PATH);
    const apps = manifest.apps;
    const api = isRecord(apps) ? apps[API_APP_NAME] : undefined;
    expect(isRecord(api), `infra/workloads.json has no apps.${API_APP_NAME}`).toBe(true);
    const env = isRecord(api) && Array.isArray(api.env) ? (api.env as unknown[]) : [];
    const values = env
      .filter(isRecord)
      .filter((entry) => entry.name === 'CERBOS_ADDRESS')
      .map((entry) => entry.value);
    expect(values, `apps.${API_APP_NAME} sets CERBOS_ADDRESS once, as a plain value`).toEqual([
      `127.0.0.1:${port ?? ''}`,
    ]);
  });
});

/**
 * The API process listens on the port its ingress and its probes target (D6). `main.ts`
 * requires `PORT` (no default), so the manifest's `tayzu-api` entry must set it, as a plain
 * decimal value, to the `target_port` of the API app's ingress and to the `port` of the
 * `api` container's liveness and startup probes in `infra/modules/containers/main.tf`.
 * Both sides are read from the files; `PORT` is a Setting (`docs/security/secrets.md`),
 * never a secret, and an API-only variable (no job receives it).
 */
const API_ENTRY_POINT = join(REPO_ROOT, 'apps', 'api', 'src', 'main.ts');
const CONTAINERS_MODULE = join(INFRA_DIR, 'modules', 'containers', 'main.tf');
const PORT_VARIABLE = 'PORT';

/** The API app's resource block in the containers module, found by `name = "tayzu-api"`. */
function apiAppBlock(): HclBlock | undefined {
  const body = parseHcl(readFileSync(CONTAINERS_MODULE, 'utf8'));
  return blocksOf(body, 'resource').find(
    (block) =>
      block.labels[0] === CONTAINER_APP &&
      block.body.attributes.some(
        (attribute) => attribute.name === 'name' && attribute.expression === `"${API_APP_NAME}"`,
      ),
  );
}

function attributeExpression(block: HclBlock | undefined, name: string): string | undefined {
  return block?.body.attributes.find((attribute) => attribute.name === name)?.expression;
}

describe('infra: the API listens on the port its ingress and probes target (046 D6)', () => {
  it("the API's PORT (infra/workloads.json) is its ingress target_port and its probes' port, and main.ts reads PORT", () => {
    const entryPoint = readFileSync(API_ENTRY_POINT, 'utf8');
    expect(
      /\benv\[\s*['"]PORT['"]\s*\]|\benv\.PORT\b/.test(entryPoint),
      `${relative(REPO_ROOT, API_ENTRY_POINT)} no longer reads env.PORT`,
    ).toBe(true);

    const apps = readJsonObject(WORKLOADS_PATH).apps;
    const api = isRecord(apps) ? apps[API_APP_NAME] : undefined;
    expect(isRecord(api), `infra/workloads.json has no apps.${API_APP_NAME}`).toBe(true);
    const env = isRecord(api) && Array.isArray(api.env) ? (api.env as unknown[]) : [];
    const ports = env
      .filter(isRecord)
      .filter((entry) => entry.name === PORT_VARIABLE)
      .map((entry) => entry.value);
    expect(ports, `apps.${API_APP_NAME}.env sets ${PORT_VARIABLE} exactly once`).toHaveLength(1);
    const port = ports[0];
    expect(typeof port, `${PORT_VARIABLE} is a plain string value`).toBe('string');
    expect(port, `${PORT_VARIABLE} is a plain decimal port, not a placeholder`).toMatch(
      /^[1-9]\d{0,4}$/,
    );

    const app = apiAppBlock();
    expect(
      app,
      `no ${CONTAINER_APP} named "${API_APP_NAME}" in ${CONTAINERS_MODULE}`,
    ).toBeDefined();
    const ingress = app === undefined ? [] : blocksOf(app.body, 'ingress');
    expect(ingress, 'the API app has one ingress block').toHaveLength(1);
    expect(
      attributeExpression(ingress[0], 'target_port'),
      `the API ingress targets ${PORT_VARIABLE}`,
    ).toBe(port);

    const containers = (app === undefined ? [] : blocksOf(app.body, 'template')).flatMap(
      (template) => blocksOf(template.body, 'container'),
    );
    const application = containers.find(
      (container) => attributeExpression(container, 'name') === '"api"',
    );
    expect(application, 'the API app has a container named "api"').toBeDefined();
    for (const probe of ['liveness_probe', 'startup_probe']) {
      const probes = application === undefined ? [] : blocksOf(application.body, probe);
      expect(probes, `the "api" container has one ${probe}`).toHaveLength(1);
      expect(attributeExpression(probes[0], 'port'), `the ${probe} targets ${PORT_VARIABLE}`).toBe(
        port,
      );
    }
  });
});

// ---------------------------------------------------------------------------------------
// The text rule: every container image is in lifecycle.ignore_changes (D6, D9, Q28).
// A small HCL reader, as in infra-state.test.ts: comments stripped, then blocks and
// attributes.
// ---------------------------------------------------------------------------------------

interface HclAttribute {
  readonly name: string;
  /** The expression's source text, trimmed. */
  readonly expression: string;
}

interface HclBody {
  readonly attributes: readonly HclAttribute[];
  readonly blocks: readonly HclBlock[];
}

interface HclBlock {
  readonly type: string;
  readonly labels: readonly string[];
  readonly body: HclBody;
}

const IDENTIFIER = /[A-Za-z_][A-Za-z0-9_-]*/y;
const HEREDOC_START = /<<(-?)([A-Za-z_][A-Za-z0-9_-]*)[ \t]*\r?\n/y;

function lineOf(text: string, position: number): number {
  return text.slice(0, position).split('\n').length;
}

function readError(text: string, position: number, message: string): Error {
  return new Error(`HCL reader: ${message} at line ${String(lineOf(text, position))}`);
}

/** The index just past a template interpolation `${ ... }` or directive `%{ ... }`. */
function skipTemplate(text: string, start: number): number {
  let depth = 0;
  let i = start + 1; // at the `{`
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === '"') {
      i = skipString(text, i);
      continue;
    }
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  throw readError(text, start, 'unterminated template interpolation');
}

/** The index just past the quoted string that starts at `start`. */
function skipString(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if ((ch === '$' || ch === '%') && text.charAt(i + 1) === '{') {
      i = skipTemplate(text, i);
      continue;
    }
    if (ch === '"') return i + 1;
    if (ch === '\n') break;
    i += 1;
  }
  throw readError(text, start, 'unterminated string');
}

/** The index just past the heredoc that starts at `start`, or `undefined` if none does. */
function skipHeredoc(text: string, start: number): number | undefined {
  HEREDOC_START.lastIndex = start;
  const match = HEREDOC_START.exec(text);
  if (match === null) return undefined;
  const marker = match[2] ?? '';
  let lineStart = start + match[0].length;
  while (lineStart < text.length) {
    const newline = text.indexOf('\n', lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    if (text.slice(lineStart, lineEnd).trim() === marker) return lineEnd;
    lineStart = lineEnd + 1;
  }
  throw readError(text, start, `unterminated heredoc ${marker}`);
}

/** The text with every comment replaced by spaces; strings and heredocs copied as they are. */
function stripHclComments(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    const next = text.charAt(i + 1);
    if (ch === '"') {
      const end = skipString(text, i);
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '<' && next === '<') {
      const end = skipHeredoc(text, i);
      if (end !== undefined) {
        out += text.slice(i, end);
        i = end;
        continue;
      }
    }
    if (ch === '#' || (ch === '/' && next === '/')) {
      while (i < text.length && text.charAt(i) !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) throw readError(text, i, 'unterminated block comment');
      out += text.slice(i, end + 2).replace(/[^\n]/g, ' ');
      i = end + 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function skipBlank(text: string, start: number, newlines: boolean): number {
  let i = start;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === ' ' || ch === '\t' || ch === '\r' || (newlines && ch === '\n')) i += 1;
    else break;
  }
  return i;
}

function readIdentifier(text: string, start: number): string | undefined {
  IDENTIFIER.lastIndex = start;
  const match = IDENTIFIER.exec(text);
  return match === null ? undefined : match[0];
}

/** An attribute's expression, up to the end of its line at bracket depth 0. */
function readExpression(text: string, start: number): { expression: string; end: number } {
  let depth = 0;
  let i = start;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === '"') {
      i = skipString(text, i);
      continue;
    }
    if (ch === '<' && text.charAt(i + 1) === '<') {
      const end = skipHeredoc(text, i);
      if (end !== undefined) {
        i = end;
        continue;
      }
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0 && ch === '}') break; // the enclosing one-line block closes
      depth -= 1;
      if (depth < 0) throw readError(text, i, `unbalanced ${ch}`);
    }
    if (ch === '\n' && depth === 0) break;
    i += 1;
  }
  if (depth !== 0) throw readError(text, start, 'unbalanced expression');
  const expression = text.slice(start, i).trim();
  if (expression === '') throw readError(text, start, 'empty expression');
  return { expression, end: i };
}

function readBody(text: string, start: number, nested: boolean): { body: HclBody; end: number } {
  const attributes: HclAttribute[] = [];
  const blocks: HclBlock[] = [];
  let i = start;
  for (;;) {
    i = skipBlank(text, i, true);
    if (i >= text.length) {
      if (nested) throw readError(text, start, 'unterminated block');
      return { body: { attributes, blocks }, end: i };
    }
    if (text.charAt(i) === '}') {
      if (!nested) throw readError(text, i, 'unexpected }');
      return { body: { attributes, blocks }, end: i + 1 };
    }
    const name = readIdentifier(text, i);
    if (name === undefined)
      throw readError(text, i, `unexpected ${JSON.stringify(text.charAt(i))}`);
    i = skipBlank(text, i + name.length, false);
    if (text.charAt(i) === '=' && text.charAt(i + 1) !== '=') {
      const { expression, end } = readExpression(text, i + 1);
      attributes.push({ name, expression });
      i = end;
      continue;
    }
    const labels: string[] = [];
    for (;;) {
      i = skipBlank(text, i, false);
      const ch = text.charAt(i);
      if (ch === '{') break;
      if (ch === '"') {
        const end = skipString(text, i);
        labels.push(text.slice(i + 1, end - 1));
        i = end;
        continue;
      }
      const label = readIdentifier(text, i);
      if (label === undefined) {
        throw readError(text, i, `expected a block label or { after ${name}`);
      }
      labels.push(label);
      i += label.length;
    }
    const inner = readBody(text, i + 1, true);
    blocks.push({ type: name, labels, body: inner.body });
    i = inner.end;
  }
}

function parseHcl(text: string): HclBody {
  return readBody(stripHclComments(text), 0, false).body;
}

function blocksOf(body: HclBody, type: string): HclBlock[] {
  return body.blocks.filter((block) => block.type === type);
}

/** The resource types whose containers' images the pipeline owns (D6, D9). */
const WORKLOAD_TYPES: ReadonlySet<string> = new Set([CONTAINER_APP, CONTAINER_APP_JOB]);

/** The image paths a workload's template declares, in order (`template[0].<kind>[<i>].image`). */
function imagePaths(resource: HclBlock): string[] {
  const paths: string[] = [];
  blocksOf(resource.body, 'template').forEach((template, t) => {
    for (const kind of ['container', 'init_container']) {
      let index = 0;
      for (const block of template.body.blocks) {
        const isKind =
          block.type === kind || (block.type === 'dynamic' && block.labels[0] === kind);
        if (!isKind) continue;
        paths.push(`template[${String(t)}].${kind}[${String(index)}].image`);
        index += 1;
      }
    }
  });
  return paths;
}

/** The entries of `[a, b, ...]`, split at bracket depth 0, whitespace removed. */
function listEntries(expression: string): string[] | undefined {
  const text = expression.trim();
  if (!text.startsWith('[') || !text.endsWith(']')) return undefined;
  const entries: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text.slice(1, -1)) {
    if (ch === '[' || ch === '(' || ch === '{') depth += 1;
    if (ch === ']' || ch === ')' || ch === '}') depth -= 1;
    if (ch === ',' && depth === 0) {
      entries.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  entries.push(current);
  return entries.map((entry) => entry.replace(/\s+/g, '')).filter((entry) => entry !== '');
}

/** One `<type>.<name>` per container app and job of `text`, with its image findings. */
function imageIgnoreFindings(text: string): {
  readonly inspected: string[];
  readonly findings: string[];
} {
  const inspected: string[] = [];
  const findings: string[] = [];
  for (const resource of blocksOf(parseHcl(text), 'resource')) {
    const [type, name] = resource.labels;
    if (type === undefined || name === undefined || !WORKLOAD_TYPES.has(type)) continue;
    const address = `${type}.${name}`;
    inspected.push(address);
    const ignored = new Set<string>();
    for (const lifecycle of blocksOf(resource.body, 'lifecycle')) {
      for (const attribute of lifecycle.body.attributes) {
        if (attribute.name !== 'ignore_changes') continue;
        if (attribute.expression.trim() === 'all') {
          findings.push(
            `${address}: ignore_changes = all would stop apply changing its infrastructure`,
          );
          continue;
        }
        const entries = listEntries(attribute.expression);
        if (entries === undefined) {
          findings.push(`${address}: ignore_changes is not a list of attribute paths`);
          continue;
        }
        for (const entry of entries) ignored.add(entry);
      }
    }
    for (const path of imagePaths(resource)) {
      if (!ignored.has(path)) {
        findings.push(`${address}: ${path} is not in lifecycle.ignore_changes`);
      }
    }
  }
  return { inspected, findings };
}

function tfFilesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === '__fixtures__' || entry.startsWith('.')) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...tfFilesUnder(path));
    else if (entry.endsWith('.tf')) out.push(path);
  }
  return out.sort();
}

function realImageFindings(): { inspected: string[]; findings: string[] } {
  const inspected: string[] = [];
  const findings: string[] = [];
  for (const path of tfFilesUnder(INFRA_DIR)) {
    const file = relative(REPO_ROOT, path);
    const result = imageIgnoreFindings(readFileSync(path, 'utf8'));
    inspected.push(...result.inspected.map((address) => `${file}: ${address}`));
    findings.push(...result.findings.map((finding) => `${file}: ${finding}`));
  }
  return { inspected, findings };
}

describe('infra: every container image is in lifecycle.ignore_changes (046 D6, D9, Q28)', () => {
  it('every container app and job under infra/ ignores the image of each of its containers', () => {
    const { findings } = realImageFindings();
    expect(findings, 'container images OpenTofu would own (the pipeline owns them)').toEqual([]);
  });

  it('the rule inspects the API app, the collector app and the jobs', () => {
    const { inspected } = realImageFindings();
    expect(inspected).toEqual(
      expect.arrayContaining([
        'infra/modules/containers/main.tf: azurerm_container_app.api',
        'infra/modules/containers/main.tf: azurerm_container_app.otel_collector',
        'infra/modules/containers/main.tf: azurerm_container_app_job.this',
      ]),
    );
  });
});

// ---------------------------------------------------------------------------------------
// Self-tests: the policies, the sentinel policy and the text rule are not vacuous.
// ---------------------------------------------------------------------------------------

interface SelfTestCase {
  readonly resource: string;
  readonly why: string;
}

const SELF_TESTS: Readonly<
  Record<
    AppPolicyId,
    { readonly passes: readonly SelfTestCase[]; readonly fails: readonly SelfTestCase[] }
  >
> = {
  TAYZU_APP_001: {
    passes: [
      {
        resource: 'azurerm_container_app.from_variable',
        why: 'one replica, the ceiling from the root variable',
      },
      { resource: 'module.containers.azurerm_container_app.api', why: 'the same in a module' },
      {
        resource: 'azurerm_container_app.literal_ceiling',
        why: 'a literal ceiling (caught by the sentinel run, not by the policy)',
      },
      {
        resource: 'azurerm_container_app.other_variable',
        why: 'a ceiling from another variable (caught by the sentinel run)',
      },
      { resource: 'azurerm_container_app.not_the_api', why: 'another app, no replica bounds' },
    ],
    fails: [
      { resource: 'azurerm_container_app.min_zero', why: 'scales to zero' },
      {
        resource: 'azurerm_container_app.min_unset',
        why: 'the minimum left to the provider (zero)',
      },
      { resource: 'azurerm_container_app.min_two', why: 'two replicas at least, not one' },
      {
        resource: 'azurerm_container_app.max_unset',
        why: "the ceiling left to Azure's default of 10",
      },
      { resource: 'azurerm_container_app.max_zero', why: 'a ceiling of zero' },
    ],
  },
  TAYZU_APP_002: {
    passes: [
      {
        resource: 'azurerm_container_app.compliant',
        why: 'both probes on the application container, the sidecar beside it',
      },
      {
        resource: 'azurerm_container_app.one_container',
        why: 'both probes, the application container alone',
      },
      { resource: 'module.containers.azurerm_container_app.api', why: 'the same in a module' },
      { resource: 'azurerm_container_app.not_the_api', why: 'another app, no probe' },
    ],
    fails: [
      { resource: 'azurerm_container_app.no_probes', why: 'no probe at all' },
      { resource: 'azurerm_container_app.no_liveness', why: 'no liveness probe' },
      { resource: 'azurerm_container_app.no_startup', why: 'no startup probe' },
      {
        resource: 'azurerm_container_app.readiness_only',
        why: 'a readiness probe on /healthz instead of liveness and startup',
      },
      {
        resource: 'azurerm_container_app.liveness_other_path',
        why: 'the liveness probe on /',
      },
      {
        resource: 'azurerm_container_app.startup_other_path',
        why: 'the startup probe on another route',
      },
      { resource: 'azurerm_container_app.liveness_tcp', why: 'a TCP liveness probe' },
      {
        resource: 'azurerm_container_app.startup_other_port',
        why: "the startup probe on the sidecar's port",
      },
      {
        resource: 'azurerm_container_app.probes_on_sidecar',
        why: 'both probes on the sidecar, none on the application',
      },
    ],
  },
  TAYZU_APP_003: {
    passes: [
      {
        resource: 'azurerm_container_app.compliant',
        why: 'the application and the sidecar, the ingress on the application',
      },
      { resource: 'module.containers.azurerm_container_app.api', why: 'the same in a module' },
      { resource: 'azurerm_container_app.not_the_api', why: 'another app, one container' },
    ],
    fails: [
      { resource: 'azurerm_container_app.one_container', why: 'no sidecar' },
      { resource: 'azurerm_container_app.three_containers', why: 'a third container' },
      {
        resource: 'azurerm_container_app.sidecar_missing',
        why: 'two containers, the second not the sidecar',
      },
      {
        resource: 'azurerm_container_app.application_missing',
        why: 'two containers, the application missing',
      },
      {
        resource: 'azurerm_container_app.sidecar_args',
        why: "the sidecar's arguments override its loopback configuration",
      },
      { resource: 'azurerm_container_app.sidecar_command', why: "the sidecar's command replaced" },
      {
        resource: 'azurerm_container_app.ingress_to_sidecar',
        why: "the ingress targets the sidecar's gRPC port",
      },
      {
        resource: 'azurerm_container_app.ingress_to_sidecar_http',
        why: "the ingress targets the sidecar's HTTP port",
      },
    ],
  },
};

const fixturePasses = APP_POLICY_IDS.flatMap((policy) =>
  SELF_TESTS[policy].passes.map((testCase) => ({ policy, ...testCase })),
);
const fixtureFails = APP_POLICY_IDS.flatMap((policy) =>
  SELF_TESTS[policy].fails.map((testCase) => ({ policy, ...testCase })),
);

describe('infra: the app policies are not vacuous (self-tests over __fixtures__/checkov-app-00N)', () => {
  it.each(fixturePasses)('$policy passes $resource: $why', ({ policy, resource }) => {
    const outcome = appFixture(policy);
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(fixtureFails)('$policy fails $resource: $why', ({ policy, resource }) => {
    const outcome = appFixture(policy);
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });
});

const SENTINEL_PASSES: readonly SelfTestCase[] = [
  { resource: 'azurerm_container_app.from_variable', why: 'the ceiling from the root variable' },
  {
    resource: 'module.containers.azurerm_container_app.api',
    why: 'the root variable passed through a module',
  },
  { resource: 'azurerm_container_app.not_the_api', why: 'another app' },
];

const SENTINEL_FAILS: readonly SelfTestCase[] = [
  { resource: 'azurerm_container_app.literal_ceiling', why: 'a literal ceiling' },
  { resource: 'azurerm_container_app.other_variable', why: 'a ceiling from another variable' },
  { resource: 'azurerm_container_app.max_unset', why: 'no ceiling' },
];

describe(`infra: the ${CEILING_VARIABLE} sentinel is not vacuous (self-test of ${SENTINEL_POLICY})`, () => {
  it.each(SENTINEL_PASSES)('passes $resource: $why', ({ resource }) => {
    const outcome = sentinelFixture();
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(SENTINEL_FAILS)('fails $resource: $why', ({ resource }) => {
    const outcome = sentinelFixture();
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });

  it(`${SENTINEL_POLICY} lives outside infra/__fixtures__/checkov, so CI never runs it`, () => {
    expect([...registeredPolicyIds()]).not.toContain(SENTINEL_POLICY);
    expect([...registeredPolicyIds(SENTINEL_CHECKS_DIR)]).toEqual([SENTINEL_POLICY]);
  });
});

const TWO_CONTAINER_APP = `
resource "azurerm_container_app" "api" {
  name = "tayzu-api"

  template {
    min_replicas = 1

    container {
      name  = "api"
      image = var.api_image # the application
    }

    container {
      name  = "cerbos"
      image = var.cerbos_image
    }
  }

  lifecycle {
    # The pipeline owns the images.
    ignore_changes = [
      template[0].container[0].image,
      template[0].container[1].image,
    ]

    precondition {
      condition     = var.api_image != null
      error_message = "The API app needs an image."
    }
  }
}
`;

const ONE_CONTAINER_JOB = `
resource "azurerm_container_app_job" "this" {
  for_each = { for name, job in local.jobs : name => job }

  template {
    container {
      name  = "job"
      image = var.job_image
    }
  }

  lifecycle {
    ignore_changes = [template[0].container[0].image]
  }
}
`;

describe('infra: the ignore_changes text rule is not vacuous', () => {
  it('passes an app that ignores both of its images and a job that ignores its one', () => {
    const result = imageIgnoreFindings(`${TWO_CONTAINER_APP}\n${ONE_CONTAINER_JOB}`);
    expect(result.inspected).toEqual([
      'azurerm_container_app.api',
      'azurerm_container_app_job.this',
    ]);
    expect(result.findings).toEqual([]);
  });

  it("flags the sidecar's image when only the first container's is ignored", () => {
    const text = TWO_CONTAINER_APP.replace('      template[0].container[1].image,\n', '');
    expect(imageIgnoreFindings(text).findings).toEqual([
      'azurerm_container_app.api: template[0].container[1].image is not in lifecycle.ignore_changes',
    ]);
  });

  it('flags every image of a workload with no lifecycle block', () => {
    const text = ONE_CONTAINER_JOB.replace(/ {2}lifecycle \{[\s\S]*?\n {2}\}\n/, '');
    expect(imageIgnoreFindings(text).findings).toEqual([
      'azurerm_container_app_job.this: template[0].container[0].image is not in lifecycle.ignore_changes',
    ]);
  });

  it('flags ignore_changes = all, which would stop apply changing infrastructure', () => {
    const text = ONE_CONTAINER_JOB.replace(
      'ignore_changes = [template[0].container[0].image]',
      'ignore_changes = all',
    );
    const { findings } = imageIgnoreFindings(text);
    expect(findings).toContain(
      'azurerm_container_app_job.this: ignore_changes = all would stop apply changing its infrastructure',
    );
    expect(findings).toContain(
      'azurerm_container_app_job.this: template[0].container[0].image is not in lifecycle.ignore_changes',
    );
  });

  it('flags an ignored attribute other than the image', () => {
    const text = ONE_CONTAINER_JOB.replace(
      'template[0].container[0].image]',
      'template[0].container[0].env]',
    );
    expect(imageIgnoreFindings(text).findings).toEqual([
      'azurerm_container_app_job.this: template[0].container[0].image is not in lifecycle.ignore_changes',
    ]);
  });

  it('counts a dynamic "container" block as a container, in order', () => {
    const text = ONE_CONTAINER_JOB.replace(
      '  }\n\n  lifecycle',
      '\n    dynamic "container" {\n      for_each = each.value.sidecar ? [1] : []\n' +
        '      content {\n        name  = "cerbos"\n        image = var.cerbos_image\n      }\n' +
        '    }\n  }\n\n  lifecycle',
    );
    expect(imageIgnoreFindings(text).findings).toEqual([
      'azurerm_container_app_job.this: template[0].container[1].image is not in lifecycle.ignore_changes',
    ]);
  });

  it('flags an init container whose image is not ignored', () => {
    const text = ONE_CONTAINER_JOB.replace(
      '  template {\n',
      '  template {\n    init_container {\n      name  = "init"\n      image = var.job_image\n    }\n\n',
    );
    expect(imageIgnoreFindings(text).findings).toEqual([
      'azurerm_container_app_job.this: template[0].init_container[0].image is not in lifecycle.ignore_changes',
    ]);
  });

  it('ignores other resource types and comments that mention a container', () => {
    const text = `
# resource "azurerm_container_app" "commented" { template { container { image = "x" } } }
resource "azurerm_container_app_environment" "this" {
  name = "tayzu-environment"
}
`;
    expect(imageIgnoreFindings(text)).toEqual({ inspected: [], findings: [] });
  });
});

// ---------------------------------------------------------------------------------------
// Task 6.5: the jobs' triggers (TAYZU_APP_004) and the secrets gate (TAYZU_APP_006).
// ---------------------------------------------------------------------------------------

/*
 * `046` task 6.5 (design D1, D2, D5, D6; N10). Task 6.5 Verify: "`infra-containers.test.ts`
 * covers policies `TAYZU_APP_004` (every job's trigger type from the manifest field the design
 * names) and `TAYZU_APP_006` (every container app, job and secret-scoped role assignment
 * counted on `workload_secrets_ready`), for the seven jobs of the design's table". D5: "The
 * secret-scoped assignments and the apps and jobs that need them are created only when the
 * per-environment variable `workload_secrets_ready` is true (default `false`, N10)". D6: the
 * jobs' triggers (manual, daily schedule, schedule disabled) and D1: the manifest holds each
 * job's "schedule, sidecar". The per-job values (which trigger, which sidecar, the purge switch)
 * are the manifest's, asserted by `infra-workloads.test.ts` ("Sidecars and schedules follow each
 * job's design"); Checkov expands neither a for_each over a decoded JSON file nor a dynamic
 * block (D2).
 *
 * ## Contract (red phase: one static manual trigger, and the jobs gated by a filtered `for`)
 *
 * - `TAYZU_APP_004`, every `azurerm_container_app_job`: a `dynamic "manual_trigger_config"` and
 *   a `dynamic "schedule_trigger_config"` (the trigger chosen per job from its manifest entry),
 *   no `event_trigger_config`, and a `cron_expression` that is not a literal cron.
 * - `TAYZU_APP_006`, every `azurerm_container_app`, `azurerm_container_app_job` and
 *   `azurerm_role_assignment` of `Key Vault Secrets User` (by name or by the built-in id): its
 *   `count` renders to 0 or its `for_each` to an empty collection with the gate off (a copy of
 *   each environment file, whatever its stage: `049` D4). Only `count = var.workload_secrets_ready ? 1 : 0` and
 *   `for_each = var.workload_secrets_ready ? <collection> : {}` render; a `for` expression
 *   filtered by `if var.workload_secrets_ready` (the jobs today) does not, and Checkov then
 *   reports the resource under neither result.
 * - Zero failed checks for each policy with each environment's variables file.
 * - Not vacuous: `TAYZU_APP_004` reports and passes every job resource declared under `infra/`
 *   (at least one); `TAYZU_APP_006` reports every container app, job and role assignment
 *   declared under `infra/` (matched by file and `<type>.<name>`), so none escapes unrendered,
 *   and passes every container app and job.
 * - Counted on `workload_secrets_ready`, which a value check cannot see (a literal `count = 0`,
 *   `for_each = {}` or another variable also renders empty): each environment is scanned again
 *   with a copy of its variables file that turns the gate on, and `TAYZU_APP_006` must then pass
 *   no container app, no job and no `Key Vault Secrets User` assignment.
 * - Self-tests over `__fixtures__/checkov-app-004/` and `__fixtures__/checkov-app-006/` (never
 *   part of `infra/`): each policy passes each good resource and fails each bad one; the
 *   filtered gate is reported by neither result and is the one resource the "reported" rule
 *   flags; with the gate on, the gated resources no longer pass and the look-alikes (a literal
 *   0, an empty literal, another variable) still do, so the gate-on rule flags exactly them.
 *
 * ## The shape the implementation needs (for the implementer)
 *
 * - `azurerm_container_app_job.this`: `for_each = var.workload_secrets_ready ? local.jobs : {}`
 *   (not a filtered `for`), the static `manual_trigger_config` replaced by the two dynamic
 *   trigger blocks of `infra-workloads.test.ts`'s contract, the cron read from the entry.
 * - Every secret-scoped `Key Vault Secrets User` assignment (task 7.1 creates them) uses one of
 *   the two rendered gate forms.
 */

const JOB_POLICIES = [
  { id: 'TAYZU_APP_004', about: "every job's trigger chosen from its manifest entry" },
  {
    id: 'TAYZU_APP_006',
    about: 'every app, job and Key Vault secret read counted on workload_secrets_ready',
  },
] as const;

type JobPolicyId = (typeof JOB_POLICIES)[number]['id'];

const JOB_POLICY_IDS: JobPolicyId[] = JOB_POLICIES.map((policy) => policy.id);
const TRIGGER_POLICY: JobPolicyId = 'TAYZU_APP_004';
const GATE_POLICY: JobPolicyId = 'TAYZU_APP_006';

/** D5, N10: the per-environment gate of the apps, the jobs and the secret-scoped reads. */
const GATE_VARIABLE = 'workload_secrets_ready';
const ROLE_ASSIGNMENT = 'azurerm_role_assignment';
const SECRETS_USER_ROLE = 'Key Vault Secrets User';
/** The built-in Key Vault Secrets User role's id. */
const SECRETS_USER_ROLE_ID = '4633458b-17de-408a-b874-0445c86b69e6';

const GATED_TYPES: ReadonlySet<string> = new Set([CONTAINER_APP, CONTAINER_APP_JOB]);
const GATE_REPORTED_TYPES: ReadonlySet<string> = new Set([
  CONTAINER_APP,
  CONTAINER_APP_JOB,
  ROLE_ASSIGNMENT,
]);

function jobFixtureDir(policy: JobPolicyId): string {
  return join(FIXTURES_ROOT, `checkov-app-${policy.slice(-3)}`);
}

/** A copy of a variables file with the gate on or off, written under `dir`. */
function writeGateVarFile(source: string, dir: string, tag: string, on: boolean): string {
  const target = join(dir, `${tag}.gate-${on ? 'on' : 'off'}.tfvars.json`);
  const values = readJsonObject(source);
  // `004` task 9.3: GitHub's switch goes with the gate, so that the gate-on runs see the worker.
  const github = Object.hasOwn(values, GITHUB_SWITCH) ? { [GITHUB_SWITCH]: on } : {};
  writeFileSync(target, JSON.stringify({ ...values, [GATE_VARIABLE]: on, ...github }));
  return target;
}

interface DeclaredResource {
  /** The declaring file, relative to the repository root. */
  readonly file: string;
  /** `<type>.<name>`. */
  readonly address: string;
}

/** The resources of `types` declared in the `.tf` files under `dir` (fixtures skipped). */
function declaredResources(dir: string, types: ReadonlySet<string>): DeclaredResource[] {
  const declared: DeclaredResource[] = [];
  for (const path of tfFilesUnder(dir)) {
    for (const resource of blocksOf(parseHcl(readFileSync(path, 'utf8')), 'resource')) {
      const [type, name] = resource.labels;
      if (type === undefined || name === undefined || !types.has(type)) continue;
      declared.push({ file: relative(REPO_ROOT, path), address: `${type}.${name}` });
    }
  }
  return declared;
}

/** `<type>.<name>` of a Checkov address, its module path and instance key removed. */
function bareAddress(resource: string): string {
  return resource
    .replace(/\[[^\]]*\]$/, '')
    .split('.')
    .slice(-2)
    .join('.');
}

/** The declared resources Checkov reports under neither result of `outcome`. */
function unreported(
  declared: readonly DeclaredResource[],
  outcome: CheckovPolicyOutcome,
): string[] {
  const reported = [...outcome.passed, ...outcome.failed];
  return declared
    .filter(
      (resource) =>
        !reported.some(
          (result) =>
            result.file === resource.file && bareAddress(result.resource) === resource.address,
        ),
    )
    .map((resource) => `${resource.file}: ${resource.address}`);
}

/** A role assignment of the Key Vault Secrets User role, by name or by id. */
function isSecretRead(result: CheckovResult): boolean {
  return (
    resourceType(result.resource) === ROLE_ASSIGNMENT &&
    (result.code.includes(`"${SECRETS_USER_ROLE}"`) || result.code.includes(SECRETS_USER_ROLE_ID))
  );
}

/**
 * The gate-on rule: with the gate on, every gated resource is created, so `TAYZU_APP_006`
 * passes none. What it still passes is gated on something else (a literal or another variable).
 */
function passedWithGateOn(outcome: CheckovPolicyOutcome): string[] {
  return resources(
    outcome.passed.filter(
      (result) => GATED_TYPES.has(resourceType(result.resource)) || isSecretRead(result),
    ),
  );
}

describe('infra: the jobs take their trigger from the manifest and every workload waits for its secrets (046 D5, D6, N10; TAYZU_APP_004, TAYZU_APP_006)', () => {
  let jobScratch = '';
  const jobRuns = new Map<string, CheckovReport>();
  const gateOnRuns = new Map<string, CheckovReport>();
  const jobFixtureRuns = new Map<JobPolicyId, CheckovReport>();
  let gateOnFixtureRun: CheckovReport | undefined;

  beforeAll(async () => {
    jobScratch = mkdtempSync(join(tmpdir(), 'tayzu-checkov-jobs-'));
    const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
      const [real, gateOn] = await Promise.all([
        runCheckov({
          checks: JOB_POLICY_IDS,
          // The gate off, whatever stage the environment is in (049 D4).
          varFile: writeGateVarFile(path, jobScratch, environment, false),
        }),
        runCheckov({
          checks: [GATE_POLICY],
          varFile: writeGateVarFile(path, jobScratch, environment, true),
        }),
      ]);
      jobRuns.set(environment, real);
      gateOnRuns.set(environment, gateOn);
    });
    const fixtureRuns = JOB_POLICY_IDS.map(async (policy) => {
      const directory = jobFixtureDir(policy);
      jobFixtureRuns.set(
        policy,
        await runCheckov({
          checks: [policy],
          varFile: join(directory, 'fixture.tfvars.json'),
          directory,
        }),
      );
    });
    const gateOnFixture = (async () => {
      const directory = jobFixtureDir(GATE_POLICY);
      gateOnFixtureRun = await runCheckov({
        checks: [GATE_POLICY],
        varFile: writeGateVarFile(
          join(directory, 'fixture.tfvars.json'),
          jobScratch,
          'fixture',
          true,
        ),
        directory,
      });
    })();
    await Promise.all([...environmentRuns, ...fixtureRuns, gateOnFixture]);
  }, CHECKOV_TIMEOUT_MS);

  afterAll(() => {
    if (jobScratch !== '') rmSync(jobScratch, { recursive: true, force: true });
  });

  function jobRun(environment: string, policy: JobPolicyId): CheckovPolicyOutcome {
    const found = jobRuns.get(environment);
    if (found === undefined)
      throw new Error(`no Checkov run of the job policies for ${environment}`);
    return outcomeOf(found, policy);
  }

  function gateOnRun(environment: string): CheckovPolicyOutcome {
    const found = gateOnRuns.get(environment);
    if (found === undefined) throw new Error(`no gate-on Checkov run for ${environment}`);
    return outcomeOf(found, GATE_POLICY);
  }

  function jobFixture(policy: JobPolicyId): CheckovPolicyOutcome {
    const report = jobFixtureRuns.get(policy);
    if (report === undefined) throw new Error(`no Checkov run of the ${policy} fixture`);
    return outcomeOf(report, policy);
  }

  function gateOnFixture(): CheckovPolicyOutcome {
    if (gateOnFixtureRun === undefined) throw new Error('no gate-on run of the app-006 fixture');
    return outcomeOf(gateOnFixtureRun, GATE_POLICY);
  }

  const pairs = environmentNames.flatMap((environment) =>
    JOB_POLICIES.map((policy) => ({ environment, ...policy })),
  );

  describe('the policies over infra/', () => {
    it.each(JOB_POLICY_IDS)('%s is a policy registered under infra/__fixtures__/checkov', (id) => {
      expect(
        [...registeredPolicyIds()],
        `no policy with id ${id} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
      ).toContain(id);
    });

    it.each(pairs)(
      '$environment: zero failed $id checks ($about) with the environment variables file',
      ({ environment, id }) => {
        const outcome = jobRun(environment, id);
        expect(outcome.failed.map(describeResult), `resources failing ${id}`).toEqual([]);
      },
    );

    it.each(environmentNames)(
      `%s: ${TRIGGER_POLICY} reports and passes every job resource declared under infra/`,
      (environment) => {
        const declared = declaredResources(INFRA_DIR, new Set([CONTAINER_APP_JOB]));
        expect(declared.length, 'infra/ declares a Container Apps job').toBeGreaterThan(0);
        const outcome = jobRun(environment, TRIGGER_POLICY);
        expect(unreported(declared, outcome), `jobs ${TRIGGER_POLICY} did not evaluate`).toEqual(
          [],
        );
        expect(
          outcome.passed.filter((result) => resourceType(result.resource) === CONTAINER_APP_JOB)
            .length,
          `${TRIGGER_POLICY} passed no job`,
        ).toBeGreaterThan(0);
      },
    );

    it.each(environmentNames)(
      `%s: ${GATE_POLICY} reports every container app, job and role assignment declared under infra/ (none escapes unrendered), and passes every app and job`,
      (environment) => {
        const declared = declaredResources(INFRA_DIR, GATE_REPORTED_TYPES);
        const outcome = jobRun(environment, GATE_POLICY);
        expect(
          unreported(declared, outcome),
          `resources ${GATE_POLICY} cannot render (a gate in a form Checkov does not evaluate)`,
        ).toEqual([]);
        const workloads = declared.filter((resource) =>
          GATED_TYPES.has(resource.address.split('.')[0] ?? ''),
        );
        expect(
          workloads.map((resource) => resource.address),
          'infra/ declares the API app, the collector app and the jobs',
        ).toEqual(
          expect.arrayContaining([
            `${CONTAINER_APP}.api`,
            `${CONTAINER_APP}.otel_collector`,
            `${CONTAINER_APP_JOB}.this`,
          ]),
        );
        const passed = new Set(
          outcome.passed.map((result) => `${result.file}: ${bareAddress(result.resource)}`),
        );
        for (const resource of workloads) {
          expect(
            passed.has(`${resource.file}: ${resource.address}`),
            `${GATE_POLICY} passes ${resource.file}: ${resource.address} with the gate off`,
          ).toBe(true);
        }
      },
    );

    it.each(environmentNames)(
      `%s: every app, job and Key Vault secret read is counted on ${GATE_VARIABLE}: with the gate on, ${GATE_POLICY} passes none of them`,
      (environment) => {
        const outcome = gateOnRun(environment);
        expect(
          passedWithGateOn(outcome),
          `resources still off with ${GATE_VARIABLE} on (a literal 0, an empty literal, or another variable)`,
        ).toEqual([]);
        // Not vacuous: the gate-on run evaluated the root (its other role assignments pass).
        expect(
          outcome.passed.filter((result) => resourceType(result.resource) === ROLE_ASSIGNMENT)
            .length,
          'the gate-on run passed no role assignment at all',
        ).toBeGreaterThan(0);
      },
    );
  });

  describe('the job policies are not vacuous (self-tests over __fixtures__/checkov-app-004 and -006)', () => {
    const triggerPasses: readonly SelfTestCase[] = [
      {
        resource: 'azurerm_container_app_job.from_manifest',
        why: 'both triggers dynamic, chosen per job, the cron from the entry',
      },
      { resource: 'module.containers.azurerm_container_app_job.this', why: 'the same in a module' },
    ];
    const triggerFails: readonly SelfTestCase[] = [
      { resource: 'azurerm_container_app_job.manual_only', why: 'every job started manually' },
      { resource: 'azurerm_container_app_job.literal_schedule', why: 'one literal schedule' },
      {
        resource: 'azurerm_container_app_job.static_manual',
        why: 'a static manual trigger beside the dynamic schedule',
      },
      {
        resource: 'azurerm_container_app_job.manual_dynamic_only',
        why: 'no schedule trigger for a scheduled job',
      },
      {
        resource: 'azurerm_container_app_job.schedule_dynamic_only',
        why: 'no manual trigger for a manual job',
      },
      { resource: 'azurerm_container_app_job.event_trigger', why: 'an event trigger' },
      { resource: 'azurerm_container_app_job.literal_cron', why: 'a literal cron' },
      { resource: 'azurerm_container_app_job.no_trigger', why: 'no trigger' },
    ];

    it.each(triggerPasses)(`${TRIGGER_POLICY} passes $resource: $why`, ({ resource }) => {
      const outcome = jobFixture(TRIGGER_POLICY);
      expect(resources(outcome.passed)).toContain(resource);
      expect(resources(outcome.failed)).not.toContain(resource);
    });

    it.each(triggerFails)(`${TRIGGER_POLICY} fails $resource: $why`, ({ resource }) => {
      const outcome = jobFixture(TRIGGER_POLICY);
      expect(resources(outcome.failed)).toContain(resource);
      expect(resources(outcome.passed)).not.toContain(resource);
    });

    const gatedResources: readonly SelfTestCase[] = [
      { resource: 'azurerm_container_app.counted', why: 'an app counted on the gate' },
      {
        resource: 'azurerm_container_app_job.from_manifest',
        why: 'jobs iterating the manifest only with the gate on',
      },
      {
        resource: 'azurerm_role_assignment.secret_reads',
        why: 'one secret-scoped read per workload secret, only with the gate on',
      },
      {
        resource: 'azurerm_role_assignment.secret_read_counted',
        why: 'a secret-scoped read counted on the gate',
      },
      {
        resource: 'azurerm_role_assignment.secret_read_by_id',
        why: 'the role by its built-in id, counted on the gate',
      },
      {
        resource: 'module.containers.azurerm_container_app.api',
        why: 'an app in a module, the gate passed in',
      },
      {
        resource: 'module.containers.azurerm_container_app_job.this',
        why: 'jobs in a module, the gate passed in',
      },
    ];
    const lookAlikes: readonly SelfTestCase[] = [
      { resource: 'azurerm_container_app.literal_zero', why: 'count = 0' },
      { resource: 'azurerm_container_app.other_flag', why: 'counted on another variable' },
      { resource: 'azurerm_container_app_job.empty_literal', why: 'for_each = {}' },
      {
        resource: 'azurerm_role_assignment.secret_read_other_flag',
        why: 'a secret-scoped read counted on another variable',
      },
    ];
    const gatePasses: readonly SelfTestCase[] = [
      ...gatedResources,
      ...lookAlikes.map((testCase) => ({
        ...testCase,
        why: `${testCase.why} (caught by the gate-on run, not by the policy)`,
      })),
      { resource: 'azurerm_role_assignment.acr_pull', why: 'not a secret-scoped read' },
    ];
    const gateFails: readonly SelfTestCase[] = [
      { resource: 'azurerm_container_app.ungated', why: 'an app with no count' },
      { resource: 'azurerm_container_app.always[0]', why: 'an app with count = 1' },
      { resource: 'azurerm_container_app_job.single', why: 'a job with no for_each' },
      {
        resource: 'azurerm_container_app_job.static_map["tayzu-static"]',
        why: 'jobs iterating a map whatever the gate',
      },
      {
        resource: 'azurerm_role_assignment.secret_read_ungated',
        why: 'a secret-scoped read whatever the gate',
      },
      {
        resource: 'azurerm_role_assignment.secret_read_by_id_ungated',
        why: 'the role by id, whatever the gate',
      },
    ];

    it.each(gatePasses)(
      `${GATE_POLICY} passes $resource with the gate off: $why`,
      ({ resource }) => {
        const outcome = jobFixture(GATE_POLICY);
        expect(resources(outcome.passed)).toContain(resource);
        expect(resources(outcome.failed)).not.toContain(resource);
      },
    );

    it.each(gateFails)(`${GATE_POLICY} fails $resource with the gate off: $why`, ({ resource }) => {
      const outcome = jobFixture(GATE_POLICY);
      expect(resources(outcome.failed)).toContain(resource);
      expect(resources(outcome.passed)).not.toContain(resource);
    });

    it(`${GATE_POLICY} reports a job gated by a filtered for expression under neither result, and the reported rule flags exactly it`, () => {
      const outcome = jobFixture(GATE_POLICY);
      const all = [...resources(outcome.passed), ...resources(outcome.failed)];
      expect(
        all.some((resource) => bareAddress(resource) === 'azurerm_container_app_job.filtered'),
      ).toBe(false);
      const directory = jobFixtureDir(GATE_POLICY);
      expect(unreported(declaredResources(directory, GATE_REPORTED_TYPES), outcome)).toEqual([
        `${relative(REPO_ROOT, join(directory, 'main.tf'))}: azurerm_container_app_job.filtered`,
      ]);
    });

    it.each(gatedResources)(
      `with the gate on, ${GATE_POLICY} no longer passes $resource: $why`,
      ({ resource }) => {
        const outcome = gateOnFixture();
        expect(resources(outcome.passed).map(bareAddress)).not.toContain(bareAddress(resource));
      },
    );

    it('with the gate on, the gate-on rule flags exactly the look-alikes, which still pass', () => {
      expect(passedWithGateOn(gateOnFixture())).toEqual(
        lookAlikes.map((testCase) => testCase.resource).sort(),
      );
    });
  });
});

// ---------------------------------------------------------------------------------------
// Task 6.6: the collector app (TAYZU_APP_005) and the registry pull of every workload.
// ---------------------------------------------------------------------------------------

/*
 * `046` task 6.6 (design D5, D6, D8; Q26, Q39, Q44, Q67). Task 6.6 Verify:
 * "`apps/api/src/infra-containers.test.ts` covers policy `TAYZU_APP_005` (one replica, a
 * VNET-only HTTPS ingress with `external_enabled = true` and IP restrictions for the Container
 * Apps and Cloud Shell subnets, Q67, its own identity)". D6: "**Collector app** (Q26, Q44): one
 * internal app, `minReplicas 1`, `maxReplicas 1` (kept at one, the loss of which D11 alerts on),
 * with its own identity, receiving OTLP/HTTP on the environment-only HTTPS ingress, reachable from
 * the VNET only (`external_enabled = true` inside the internal environment, IP security
 * restrictions admitting the Container Apps and Cloud Shell subnets, Q67)". D5: "One
 * user-assigned managed identity per workload [...]. Each gets `AcrPull` on the registry", and
 * (Q39) "pull only through the workloads' managed identities (`AcrPull`)". Requirement "Every
 * workload has its own identity and the narrowest role": "Each container app and each job MUST
 * run under its own user-assigned managed identity. A workload's identity MUST be able to [...]
 * pull images from the platform's registry."
 *
 * ## Contract (red phase: the collector app already has the shape of TAYZU_APP_005, which is
 * written here; the API app and the collector app pull from no registry)
 *
 * - `TAYZU_APP_005`, YAML under `infra/__fixtures__/checkov`, grading only the app named
 *   `tayzu-otel-collector` (every other app passes): `template.min_replicas = 1` and
 *   `template.max_replicas = 1`; an ingress with `external_enabled = true`, no
 *   `allow_insecure_connections = true` and a transport other than `tcp`; exactly two static
 *   `ip_security_restriction` blocks, both `Allow`, for `10.20.0.0/23` and `10.20.4.0/24`;
 *   `identity.type = "UserAssigned"` with exactly one `identity_ids` entry.
 * - Zero failed checks with each environment's variables file, and not vacuous: with each
 *   environment's file it evaluates exactly one app named `tayzu-otel-collector`, and passes it.
 *   No sentinel run: the collector's bounds are fixed at one (D6, Q44), not a variable, and the
 *   ranges are the network module's literal prefixes (Q70). Checkov connects no module output to
 *   another module's input, so ranges passed in from `module.network` would render unresolved
 *   and fail `TAYZU_NET_004` (4.4); the ranges are instead compared with the subnets' prefixes
 *   by a text rule.
 * - Text rules (the parts a YAML check cannot see):
 *   - its own identity: the collector app's one `identity_ids` entry reads the `identity` of the
 *     containers-module local bound to the manifest's `apps["tayzu-otel-collector"]` entry, and no
 *     other container app or job of `infra/` names the same entry;
 *   - the subnets: its two `ip_address_range` values are exactly the `address_prefixes` of the
 *     `container-apps` and `cloud-shell` subnets of `azurerm_virtual_network.this` in
 *     `infra/modules/network/main.tf`;
 *   - the registry (orchestrator's decision for 6.6, a gap found in 6.4): every
 *     `azurerm_container_app` and `azurerm_container_app_job` of `infra/` has exactly one static
 *     `registry` block with exactly `server = var.registry_login_server` and `identity` equal to
 *     its own `identity_ids` entry (no `username`, no `password_secret_name`), as the jobs have
 *     since 6.1; the containers module declares `registry_login_server`, and the root sets it from
 *     a module output, never a literal.
 * - Self-tests: `__fixtures__/checkov-app-005/` for the policy (each good resource passes, each
 *   bad one fails), and inline HCL for the registry rule.
 *
 * ## The shape the implementation needs (for the implementer)
 *
 * - `azurerm_container_app.api` and `azurerm_container_app.otel_collector` gain
 *   `registry { server = var.registry_login_server, identity = <the same expression as their
 *   identity_ids entry> }`, as `azurerm_container_app_job.this` has.
 * - The collector keeps its replicas, its static restrictions, its ingress and its identity.
 */

const COLLECTOR_POLICY = 'TAYZU_APP_005';
/** The collector app's name (the `tayzu-<workload>` names of D6). */
const COLLECTOR_APP_NAME = 'tayzu-otel-collector';
const NETWORK_MODULE = join(INFRA_DIR, 'modules', 'network', 'main.tf');
const CONTAINERS_VARIABLES = join(INFRA_DIR, 'modules', 'containers', 'variables.tf');
const ROOT_MAIN = join(INFRA_DIR, 'main.tf');
/** Q67: the Container Apps infrastructure subnet and Cloud Shell's container subnet. */
const COLLECTOR_SUBNETS: readonly string[] = ['container-apps', 'cloud-shell'];
/** The containers module's input naming the registry (D5, Q39). */
const REGISTRY_INPUT = 'registry_login_server';

/** The container apps among `results` whose source declares `name = "tayzu-otel-collector"`. */
function collectorApps(results: readonly CheckovResult[]): CheckovResult[] {
  const nameLine = new RegExp(`^\\s*name\\s*=\\s*"${COLLECTOR_APP_NAME}"\\s*$`, 'm');
  return results.filter(
    (result) => resourceType(result.resource) === CONTAINER_APP && nameLine.test(result.code),
  );
}

function attributeOf(body: HclBody | undefined, name: string): string | undefined {
  return body?.attributes.find((attribute) => attribute.name === name)?.expression;
}

/** The one entry of a resource's `identity { identity_ids = [<entry>] }`, whitespace removed. */
function identityEntry(resource: HclBlock): string | undefined {
  const identities = blocksOf(resource.body, 'identity');
  if (identities.length !== 1) return undefined;
  const entries = listEntries(attributeOf(identities[0]?.body, 'identity_ids') ?? '');
  return entries?.length === 1 ? entries[0] : undefined;
}

/** Every container app and job declared in the `.tf` files under `infra/`. */
function infraWorkloadResources(): { file: string; address: string; block: HclBlock }[] {
  return tfFilesUnder(INFRA_DIR).flatMap((path) =>
    blocksOf(parseHcl(readFileSync(path, 'utf8')), 'resource')
      .filter((block) => WORKLOAD_TYPES.has(block.labels[0] ?? ''))
      .map((block) => ({
        file: relative(REPO_ROOT, path),
        address: `${block.labels[0] ?? ''}.${block.labels[1] ?? ''}`,
        block,
      })),
  );
}

/** The collector app's resource block in the containers module, found by its name. */
function collectorAppBlock(): HclBlock | undefined {
  const body = parseHcl(readFileSync(CONTAINERS_MODULE, 'utf8'));
  return blocksOf(body, 'resource').find(
    (block) =>
      block.labels[0] === CONTAINER_APP &&
      attributeOf(block.body, 'name') === `"${COLLECTOR_APP_NAME}"`,
  );
}

/** The literal string of an expression `"..."`, or undefined. */
function stringLiteral(expression: string | undefined): string | undefined {
  return /^"([^"$]*)"$/.exec(expression?.trim() ?? '')?.[1];
}

/**
 * The registry rule over one HCL text: one finding per container app or job that does not pull
 * from `var.registry_login_server` with its own identity.
 */
function registryFindings(text: string): {
  readonly inspected: string[];
  readonly findings: string[];
} {
  const inspected: string[] = [];
  const findings: string[] = [];
  for (const resource of blocksOf(parseHcl(text), 'resource')) {
    const [type, name] = resource.labels;
    if (type === undefined || name === undefined || !WORKLOAD_TYPES.has(type)) continue;
    const address = `${type}.${name}`;
    inspected.push(address);
    const dynamicRegistries = resource.body.blocks.filter(
      (block) => block.type === 'dynamic' && block.labels[0] === 'registry',
    );
    if (dynamicRegistries.length > 0) {
      findings.push(`${address}: the registry is a dynamic block, not one static registry block`);
    }
    const registries = blocksOf(resource.body, 'registry');
    if (registries.length !== 1) {
      findings.push(
        `${address}: has ${String(registries.length)} registry blocks, expected exactly one`,
      );
      continue;
    }
    const registry = registries[0]?.body;
    const keys = (registry?.attributes ?? []).map((attribute) => attribute.name).sort();
    if (keys.join(',') !== 'identity,server' || (registry?.blocks.length ?? 0) > 0) {
      findings.push(
        `${address}: the registry block sets ${keys.join(', ') || 'nothing'}, expected exactly server and identity (no username or password)`,
      );
    }
    const server = (attributeOf(registry, 'server') ?? '').replace(/\s+/g, '');
    if (server !== `var.${REGISTRY_INPUT}`) {
      findings.push(`${address}: the registry server is not var.${REGISTRY_INPUT}`);
    }
    const own = identityEntry(resource);
    const pulledWith = (attributeOf(registry, 'identity') ?? '').replace(/\s+/g, '');
    if (own === undefined) {
      findings.push(`${address}: has no identity block with exactly one identity_ids entry`);
    } else if (pulledWith !== own) {
      findings.push(`${address}: the registry identity is not its own identity_ids entry`);
    }
  }
  return { inspected, findings };
}

function realRegistryFindings(): { inspected: string[]; findings: string[] } {
  const inspected: string[] = [];
  const findings: string[] = [];
  for (const path of tfFilesUnder(INFRA_DIR)) {
    const file = relative(REPO_ROOT, path);
    const result = registryFindings(readFileSync(path, 'utf8'));
    inspected.push(...result.inspected.map((address) => `${file}: ${address}`));
    findings.push(...result.findings.map((finding) => `${file}: ${finding}`));
  }
  return { inspected, findings };
}

describe("infra: the collector app's replica, ingress and identity (046 D6, D8; Q26, Q44, Q67; TAYZU_APP_005)", () => {
  const collectorRuns = new Map<string, CheckovReport>();
  let collectorFixtureRun: CheckovReport | undefined;

  beforeAll(async () => {
    const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
      collectorRuns.set(
        environment,
        await runCheckov({ checks: [COLLECTOR_POLICY], varFile: path }),
      );
    });
    const fixtureRun = (async () => {
      const directory = join(FIXTURES_ROOT, 'checkov-app-005');
      collectorFixtureRun = await runCheckov({
        checks: [COLLECTOR_POLICY],
        varFile: join(directory, 'fixture.tfvars.json'),
        directory,
      });
    })();
    await Promise.all([...environmentRuns, fixtureRun]);
  }, CHECKOV_TIMEOUT_MS);

  function collectorRun(environment: string): CheckovPolicyOutcome {
    const found = collectorRuns.get(environment);
    if (found === undefined) throw new Error(`no ${COLLECTOR_POLICY} run for ${environment}`);
    return outcomeOf(found, COLLECTOR_POLICY);
  }

  function collectorFixture(): CheckovPolicyOutcome {
    if (collectorFixtureRun === undefined) throw new Error('no Checkov run of the app-005 fixture');
    return outcomeOf(collectorFixtureRun, COLLECTOR_POLICY);
  }

  it(`${COLLECTOR_POLICY} is a policy registered under infra/__fixtures__/checkov`, () => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${COLLECTOR_POLICY} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(COLLECTOR_POLICY);
  });

  it.each(environmentNames)(
    `%s: zero failed ${COLLECTOR_POLICY} checks (one replica, an HTTPS ingress external inside the internal environment and restricted to the Container Apps and Cloud Shell subnets, its own user-assigned identity)`,
    (environment) => {
      const outcome = collectorRun(environment);
      expect(outcome.failed.map(describeResult), `resources failing ${COLLECTOR_POLICY}`).toEqual(
        [],
      );
    },
  );

  it.each(environmentNames)(
    `%s: ${COLLECTOR_POLICY} evaluates exactly one app named ${COLLECTOR_APP_NAME}, and passes it`,
    (environment) => {
      const outcome = collectorRun(environment);
      expect(
        collectorApps([...outcome.passed, ...outcome.failed]).map(describeResult),
        `${COLLECTOR_POLICY} evaluated ${CONTAINER_APP} named "${COLLECTOR_APP_NAME}" (the root declares exactly one)`,
      ).toHaveLength(1);
      expect(
        collectorApps(outcome.passed).map(describeResult),
        `${COLLECTOR_POLICY} passed no ${CONTAINER_APP} named "${COLLECTOR_APP_NAME}"`,
      ).toHaveLength(1);
    },
  );

  it("its own identity: the collector app's one identity is the manifest's collector entry's, and no other app or job names it", () => {
    const collector = collectorAppBlock();
    expect(
      collector,
      `no ${CONTAINER_APP} named "${COLLECTOR_APP_NAME}" in ${CONTAINERS_MODULE}`,
    ).toBeDefined();
    const own = collector === undefined ? undefined : identityEntry(collector);
    expect(
      own,
      `${COLLECTOR_APP_NAME} has one identity block with one identity_ids entry`,
    ).toBeDefined();

    const locals = blocksOf(parseHcl(readFileSync(CONTAINERS_MODULE, 'utf8')), 'locals').flatMap(
      (block) => block.body.attributes,
    );
    const bound = locals
      .filter((attribute) =>
        new RegExp(`\\.apps\\s*\\[\\s*"${COLLECTOR_APP_NAME}"\\s*\\]$`).test(attribute.expression),
      )
      .map((attribute) => attribute.name);
    expect(
      bound,
      `one local of the containers module is the manifest's apps["${COLLECTOR_APP_NAME}"] entry`,
    ).toHaveLength(1);
    expect(own ?? '', `the identity reads local.${bound[0] ?? ''}.identity`).toContain(
      `local.${bound[0] ?? '<none>'}.identity`,
    );

    const others = infraWorkloadResources().filter(
      ({ file, address }) =>
        !(
          file === relative(REPO_ROOT, CONTAINERS_MODULE) &&
          address === `${CONTAINER_APP}.otel_collector`
        ),
    );
    expect(
      others.length,
      'infra/ declares other workloads (the API app, the jobs)',
    ).toBeGreaterThan(0);
    for (const { file, address, block } of others) {
      expect(
        identityEntry(block),
        `${file}: ${address} does not run under the collector's identity`,
      ).not.toBe(own);
    }
  });

  it("the IP restrictions are the Container Apps and Cloud Shell subnets: their ranges are exactly those subnets' prefixes in infra/modules/network", () => {
    const vnet = blocksOf(parseHcl(readFileSync(NETWORK_MODULE, 'utf8')), 'resource').find(
      (block) => block.labels[0] === 'azurerm_virtual_network' && block.labels[1] === 'this',
    );
    expect(vnet, `azurerm_virtual_network.this in ${NETWORK_MODULE}`).toBeDefined();
    const prefixes = COLLECTOR_SUBNETS.flatMap((subnet) => {
      const block = blocksOf(vnet?.body ?? { attributes: [], blocks: [] }, 'subnet').find(
        (candidate) => stringLiteral(attributeOf(candidate.body, 'name')) === subnet,
      );
      expect(block, `the VNET declares the ${subnet} subnet`).toBeDefined();
      const entries = listEntries(attributeOf(block?.body, 'address_prefixes') ?? '') ?? [];
      expect(entries.length, `the ${subnet} subnet has address prefixes`).toBeGreaterThan(0);
      return entries.map((entry) => stringLiteral(entry) ?? entry);
    });

    const collector = collectorAppBlock();
    const ingress = collector === undefined ? [] : blocksOf(collector.body, 'ingress');
    expect(ingress, `${COLLECTOR_APP_NAME} has one ingress`).toHaveLength(1);
    const ranges = blocksOf(
      ingress[0]?.body ?? { attributes: [], blocks: [] },
      'ip_security_restriction',
    ).map((restriction) => {
      const expression = attributeOf(restriction.body, 'ip_address_range');
      return stringLiteral(expression) ?? expression ?? '';
    });
    expect([...ranges].sort(), `${COLLECTOR_APP_NAME}'s ip_address_range values`).toEqual(
      [...prefixes].sort(),
    );
  });

  const passes: readonly SelfTestCase[] = [
    {
      resource: 'azurerm_container_app.compliant',
      why: 'one replica, its own identity, the HTTPS ingress restricted to the two subnets',
    },
    {
      resource: 'azurerm_container_app.explicit_https',
      why: 'the same with the HTTP transport and insecure connections off, stated',
    },
    {
      resource: 'module.containers.azurerm_container_app.otel_collector',
      why: 'the same in a module, gated, its identity and secrets from a manifest entry',
    },
    { resource: 'azurerm_container_app.not_the_collector', why: 'another app (the API)' },
  ];
  const fails: readonly SelfTestCase[] = [
    { resource: 'azurerm_container_app.min_zero', why: 'scales to zero' },
    { resource: 'azurerm_container_app.min_unset', why: 'the minimum left to the provider' },
    { resource: 'azurerm_container_app.max_two', why: 'two replicas at most, not one' },
    { resource: 'azurerm_container_app.max_unset', why: "the ceiling left to Azure's default" },
    { resource: 'azurerm_container_app.no_ingress', why: 'no ingress' },
    {
      resource: 'azurerm_container_app.environment_only',
      why: 'an environment-only ingress the VNET cannot reach (Q67)',
    },
    { resource: 'azurerm_container_app.insecure', why: 'insecure connections allowed' },
    { resource: 'azurerm_container_app.tcp_transport', why: 'a TCP ingress, no TLS' },
    { resource: 'azurerm_container_app.no_restrictions', why: 'no IP restriction' },
    {
      resource: 'azurerm_container_app.apps_subnet_only',
      why: 'only the Container Apps subnet (the operator path cannot reach it)',
    },
    {
      resource: 'azurerm_container_app.shell_subnet_only',
      why: 'only the Cloud Shell subnet (the workloads cannot export)',
    },
    { resource: 'azurerm_container_app.extra_subnet', why: 'a third range' },
    { resource: 'azurerm_container_app.wrong_range', why: 'the database subnet for Cloud Shell' },
    { resource: 'azurerm_container_app.deny_rule', why: 'a Deny rule in place of an Allow' },
    {
      resource: 'azurerm_container_app.dynamic_restrictions',
      why: 'restrictions from a dynamic block Checkov does not expand',
    },
    { resource: 'azurerm_container_app.no_identity', why: 'no identity' },
    { resource: 'azurerm_container_app.system_assigned', why: 'a system-assigned identity' },
    {
      resource: 'azurerm_container_app.both_identity_kinds',
      why: 'a system-assigned identity beside the user-assigned one',
    },
    { resource: 'azurerm_container_app.two_identities', why: 'two user-assigned identities' },
  ];

  it.each(passes)(`${COLLECTOR_POLICY} passes $resource: $why`, ({ resource }) => {
    const outcome = collectorFixture();
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(fails)(`${COLLECTOR_POLICY} fails $resource: $why`, ({ resource }) => {
    const outcome = collectorFixture();
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });
});

const REGISTRY_APP = `
resource "azurerm_container_app" "api" {
  name = "tayzu-api"

  identity {
    type         = "UserAssigned"
    identity_ids = [var.workload_identities[local.api.identity].id]
  }

  registry {
    server   = var.registry_login_server
    identity = var.workload_identities[ local.api.identity ].id # spacing differs
  }
}
`;

const REGISTRY_JOB = `
resource "azurerm_container_app_job" "this" {
  for_each = var.workload_secrets_ready ? local.job_names : {}

  identity {
    type         = "UserAssigned"
    identity_ids = [var.workload_identities[local.jobs[each.key].identity].id]
  }

  registry {
    server   = var.registry_login_server
    identity = var.workload_identities[local.jobs[each.key].identity].id
  }
}
`;

describe('infra: every container app and job pulls its images from the registry with its own identity (046 D5, D6; Q39)', () => {
  it('every container app and job under infra/ has one registry block: server var.registry_login_server, identity its own identity_ids entry, no username or password', () => {
    const { findings } = realRegistryFindings();
    expect(findings, 'workloads that do not pull with their own identity').toEqual([]);
  });

  it('the rule inspects the API app, the collector app and the jobs', () => {
    const { inspected } = realRegistryFindings();
    expect(inspected).toEqual(
      expect.arrayContaining([
        'infra/modules/containers/main.tf: azurerm_container_app.api',
        'infra/modules/containers/main.tf: azurerm_container_app.otel_collector',
        'infra/modules/containers/main.tf: azurerm_container_app_job.this',
      ]),
    );
  });

  it(`the containers module declares ${REGISTRY_INPUT}, and the root sets it from a module output, never a literal`, () => {
    const variables = blocksOf(parseHcl(readFileSync(CONTAINERS_VARIABLES, 'utf8')), 'variable');
    expect(variables.map((block) => block.labels[0])).toContain(REGISTRY_INPUT);
    const containers = blocksOf(parseHcl(readFileSync(ROOT_MAIN, 'utf8')), 'module').find(
      (block) => block.labels[0] === 'containers',
    );
    expect(containers, 'the root declares module "containers"').toBeDefined();
    expect(
      (attributeOf(containers?.body, REGISTRY_INPUT) ?? '').replace(/\s+/g, ''),
      `the root's module "containers" sets ${REGISTRY_INPUT} from a module output`,
    ).toMatch(/^module\.[A-Za-z_][\w-]*\.[A-Za-z_][\w-]*$/);
  });

  describe('the registry rule is not vacuous', () => {
    it('passes an app and a job that pull with their own identity (whitespace aside)', () => {
      expect(registryFindings(`${REGISTRY_APP}\n${REGISTRY_JOB}`)).toEqual({
        inspected: ['azurerm_container_app.api', 'azurerm_container_app_job.this'],
        findings: [],
      });
    });

    const broken: readonly { why: string; text: string; finding: string }[] = [
      {
        why: 'no registry block (the 6.4 gap)',
        text: REGISTRY_APP.replace(/ {2}registry \{[\s\S]*?\n {2}\}\n/, ''),
        finding: 'has 0 registry blocks',
      },
      {
        why: "another workload's identity",
        text: REGISTRY_APP.replace(
          'identity = var.workload_identities[ local.api.identity ].id',
          'identity = var.workload_identities[local.collector.identity].id',
        ),
        finding: 'is not its own identity_ids entry',
      },
      {
        why: 'a literal registry server',
        text: REGISTRY_APP.replace(
          'server   = var.registry_login_server',
          'server   = "tayzu.azurecr.io"',
        ),
        finding: 'server is not var.registry_login_server',
      },
      {
        why: 'an admin user and password instead of the identity',
        text: REGISTRY_APP.replace(
          'identity = var.workload_identities[ local.api.identity ].id # spacing differs',
          'username = "admin"\n    password_secret_name = "registry-password"',
        ),
        finding: 'expected exactly server and identity',
      },
      {
        why: 'a password beside the identity',
        text: REGISTRY_APP.replace(
          '# spacing differs',
          '\n    password_secret_name = "registry-password"',
        ),
        finding: 'expected exactly server and identity',
      },
      {
        why: 'two registry blocks',
        text: REGISTRY_APP.replace(
          '  registry {',
          '  registry {\n    server   = var.registry_login_server\n    identity = var.workload_identities[local.api.identity].id\n  }\n\n  registry {',
        ),
        finding: 'has 2 registry blocks',
      },
      {
        why: 'a dynamic registry block',
        text: REGISTRY_APP.replace(
          / {2}registry \{[\s\S]*?\n {2}\}\n/,
          '  dynamic "registry" {\n    for_each = [1]\n    content {\n      server   = var.registry_login_server\n      identity = var.workload_identities[local.api.identity].id\n    }\n  }\n',
        ),
        finding: 'the registry is a dynamic block',
      },
      {
        why: 'no identity block to pull with',
        text: REGISTRY_JOB.replace(/ {2}identity \{[\s\S]*?\n {2}\}\n/, ''),
        finding: 'has no identity block',
      },
    ];

    it.each(broken)('flags $why', ({ text, finding }) => {
      const result = registryFindings(text);
      expect(result.inspected).toHaveLength(1);
      expect(
        result.findings.some((line) => line.includes(finding)),
        `a finding includes "${finding}"; got ${JSON.stringify(result.findings)}`,
      ).toBe(true);
    });

    it('ignores other resource types', () => {
      expect(
        registryFindings('resource "azurerm_container_registry" "this" {\n  name = "tayzu"\n}\n'),
      ).toEqual({ inspected: [], findings: [] });
    });
  });
});

// ---------------------------------------------------------------------------------------
// The two workers (004 task 9.3, design D1, D7, D11; 006 task 10.4, design D1, D4).
// ---------------------------------------------------------------------------------------

/*
 * Requirement "The worker of integrations" (004 `specs/platform-deployment/spec.md`): "The
 * infrastructure MUST define the worker as a Container App of the same image, without ingress, with
 * its own identity, its own database role and only the secrets that it needs." Scenario "What the
 * worker can reach": "WHEN the infrastructure is planned THEN the worker has no ingress and no secret
 * of sessions, email or migrations".
 *
 * Requirement "The worker of workflows" (006 `specs/platform-deployment/spec.md`): "The workflows MUST
 * run in a workload of their own, from the image of the API, without ingress, with its own identity
 * and database role. Only it MUST have the private key of the secrets of the organizations."
 *
 * The rules over every app of this file and its siblings (its image in `ignore_changes`, its registry
 * with its own identity, the gate of TAYZU_APP_006, versionless references) reach the worker too.
 * The count depends on `var.workload_secrets_ready` alone, and for the integrations worker the switch
 * of GitHub is in a local: the pinned Checkov does not render a conditional inside another, and renders two variables in one
 * condition differently from one run to the next.
 */
describe.each(WORKERS)('infra: the worker $app (004 task 9.3, 006 task 10.4)', (spec) => {
  const both = switches(true, true);

  function workerEntry(): Record<string, unknown> {
    const { apps } = readJsonObject(WORKLOADS_PATH);
    const entry = isRecord(apps) ? apps[spec.app] : undefined;
    if (!isRecord(entry)) throw new Error(`infra/workloads.json has no apps.${spec.app}`);
    return entry;
  }

  function plainValue(name: string): unknown {
    const { env } = workerEntry();
    const entries = Array.isArray(env) ? (env as unknown[]).filter(isRecord) : [];
    return entries.find((entry) => entry.name === name)?.value;
  }

  it('What the worker can reach: it has no ingress, so nothing reaches it', () => {
    const { body } = appBlock(containersModule(), spec.app);
    expect(childBlocks(body, 'ingress')).toEqual([]);
    expect(childBlocks(body, 'dynamic', 'ingress')).toEqual([]);
  });

  it('What the worker can reach: its container receives only its own secrets, and none of sessions, email or migrations', () => {
    const module = containersModule();
    const worker = appBlock(module, spec.app);
    const { vaultSecrets, variables } = receivedBy(module, worker, spec.identity, both);
    expect(vaultSecrets).toEqual(Object.values(spec.secrets).sort());
    expect(variables).toEqual(expect.arrayContaining(Object.keys(spec.secrets)));
    // The sidecar gets nothing.
    expect(childBlocks(containerOf(worker, 'cerbos').body, 'env')).toEqual([]);
    expect(childBlocks(containerOf(worker, 'cerbos').body, 'dynamic', 'env')).toEqual([]);
  });

  it('it runs the image of the API, by the digest of the release, with its own Cerbos beside it', () => {
    const module = containersModule();
    const worker = appBlock(module, spec.app);
    const imagesOf = (name: string, container: string): string | undefined =>
      attribute(containerOf(appBlock(module, name), container).body, 'image')?.source;
    expect(containersOf(worker).map(({ body }) => attribute(body, 'name')?.source)).toEqual([
      `"${spec.identity}"`,
      '"cerbos"',
    ]);
    expect(childBlocks(worker.body, 'template')).toHaveLength(1);
    expect(imagesOf(spec.app, spec.identity)).toBe('var.api_image');
    expect(imagesOf(API_APP_NAME, 'api')).toBe('var.api_image');
    expect(imagesOf(spec.app, 'cerbos')).toBe(imagesOf(API_APP_NAME, 'cerbos'));
    // The configuration of the image listens on the loopback only.
    const cerbos = containerOf(worker, 'cerbos').body;
    expect(attribute(cerbos, 'command')).toBeUndefined();
    expect(attribute(cerbos, 'args')).toBeUndefined();
    expect(plainValue('CERBOS_ADDRESS')).toBe('127.0.0.1:3593');
  });

  it("it runs the command of its manifest entry, as the arguments of the image's node", () => {
    const module = containersModule();
    const { body } = containerOf(appBlock(module, spec.app), spec.identity);
    const args = attribute(body, 'args');
    if (args === undefined) throw new Error('the worker has no args: it would start the API');
    expect(evaluate(args.expression, { module, variables: both })).toEqual(workerEntry().command);
    expect(attribute(body, 'command')).toBeUndefined();
  });

  it('exactly one replica: one run at a time is enough for now', () => {
    // At least one, because nothing from outside would start it: it has no ingress and no scale
    // rule. At most one is a choice of capacity and not of correctness: the lease of the queue
    // already lets several workers share the queue, so a later change can raise it.
    const [template] = childBlocks(appBlock(containersModule(), spec.app).body, 'template');
    if (template === undefined) throw new Error('the worker has no template');
    expect(attribute(template.body, 'min_replicas')?.source).toBe('1');
    expect(attribute(template.body, 'max_replicas')?.source).toBe('1');
  });

  it('it has 30 seconds to give its work back', () => {
    // Its process stops by itself after 25.
    const [template] = childBlocks(appBlock(containersModule(), spec.app).body, 'template');
    if (template === undefined) throw new Error('the worker has no template');
    expect(attribute(template.body, 'termination_grace_period_seconds')?.source).toBe('30');
  });

  it.each(['startup_probe', 'liveness_probe'])('its %s asks /healthz of its port', (probe) => {
    const { body } = containerOf(appBlock(containersModule(), spec.app), spec.identity);
    const probes = childBlocks(body, probe);
    expect(probes).toHaveLength(1);
    const port = plainValue(PORT_VARIABLE);
    expect(port).toMatch(/^[1-9]\d{0,4}$/);
    const source = (name: string): string | undefined =>
      probes[0] === undefined ? undefined : attribute(probes[0].body, name)?.source;
    expect([source('transport'), source('path'), source('port')]).toEqual([
      '"HTTP"',
      '"/healthz"',
      port,
    ]);
  });

  it('it is in the environment of the API, and exists only with the secrets, and with the App of GitHub if it uses it', () => {
    const module = containersModule();
    const worker = appBlock(module, spec.app);
    const environmentOf = (name: string): string | undefined =>
      attribute(appBlock(module, name).body, 'container_app_environment_id')?.source;
    expect(environmentOf(spec.app)).toBe(environmentOf(API_APP_NAME));
    const count = (secrets: boolean, github: boolean): number =>
      instanceCount(module, worker, switches(secrets, github));
    expect(count(true, true)).toBe(1);
    expect(count(true, false)).toBe(spec.needsGithub ? 0 : 1);
    expect(count(false, true)).toBe(0);
    expect(count(false, false)).toBe(0);
  });

  it('it has the resources of the other worker', () => {
    const module = containersModule();
    const resourcesOf = ({ app }: WorkerInfra): (string | undefined)[] =>
      containersOf(appBlock(module, app)).flatMap(({ body }) => [
        attribute(body, 'cpu')?.source,
        attribute(body, 'memory')?.source,
      ]);
    expect(resourcesOf(spec)).not.toContain(undefined);
    expect(resourcesOf(spec)).toEqual(resourcesOf(INTEGRATIONS_WORKER));
  });
});

describe('infra: what the API receives of GitHub and of the workflows (004 D2, D11; 006 D10, D11)', () => {
  it('What each process receives: the API has the public key of the secrets and the key of the reports in every environment, and never the private key', () => {
    const module = containersModule();
    const api = appBlock(module, API_APP_NAME);
    for (const github of [true, false]) {
      const { vaultSecrets, variables } = receivedBy(module, api, 'api', switches(true, github));
      const ofWorkflows = (values: readonly string[]): string[] =>
        values.filter((value) => /^workflow/i.test(value));
      expect(ofWorkflows(variables)).toEqual(Object.keys(API_WORKFLOW_SECRETS).sort());
      expect(ofWorkflows(vaultSecrets)).toEqual(Object.values(API_WORKFLOW_SECRETS).sort());
    }
  });

  it('without the App of GitHub the API is deployed and receives none of its variables, so GitHub is not available (D2)', () => {
    const module = containersModule();
    const api = appBlock(module, API_APP_NAME);
    const names = [...Object.keys(API_GITHUB_PLAIN_VARIABLES), ...Object.keys(API_GITHUB_SECRETS)];
    const read = (github: boolean) => receivedBy(module, api, 'api', switches(true, github));
    const ofGithub = (values: readonly string[]): string[] =>
      values.filter((value) => /^github/i.test(value));

    expect(instanceCount(module, api, switches(true, false))).toBe(1);
    expect(ofGithub(read(true).variables)).toEqual(names.sort());
    expect(ofGithub(read(true).vaultSecrets)).toEqual(Object.values(API_GITHUB_SECRETS).sort());
    // Not one of them: with a part, `parseGithubConfig` stops the start.
    expect(ofGithub(read(false).variables)).toEqual([]);
    expect(ofGithub(read(false).vaultSecrets)).toEqual([]);
    expect(read(false).variables).toContain('DATABASE_URL');
  });
});

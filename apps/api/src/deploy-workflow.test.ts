/**
 * `046` tasks 9.1 to 9.5 (design D9; N3, N4, N5; J1, J2; Resolved decisions
 * Q12, Q29, Q42, Q46, Q74, Q91, Q104, Q106, Q108 and Q109): the deployment
 * workflow `.github/workflows/deploy.yml`.
 *
 * Q109: `az containerapp update --image` changes one container per call, so it
 * would give the API and its Cerbos sidecar two revisions from different
 * commits (J2). Each app and job is therefore updated exactly once, with
 * `--yaml <file>`, from a YAML the release generates, and the digest rule reads
 * the images from that generation: an `az containerapp [job] show --output
 * yaml > <file>` followed by one
 * `yq -i '(.properties.template.containers[] | select(.name == "<container>")).image = strenv(<VAR>)' <file>`
 * per container, where `<VAR>` is exported in the step (or set inline before
 * `yq`, or in an `env:`) as `<registry>/<repo>@${<DIGEST>}`, and `<DIGEST>` is
 * written to `$GITHUB_ENV` (or `$GITHUB_OUTPUT`, read as
 * `${{ steps.<id>.outputs.<DIGEST> }}`) by the step that pushes the images.
 * A loop variable in a file path is expanded through its `for` loop, like
 * `--name`. Two orchestrator choices go with Q109: a pull request plans the
 * sandbox only (one approval, and production's state is never decrypted for
 * unmerged code), and the plan artifact is kept 1 to 7 days.
 *
 * Q108: the five tasks verify parts of the same file, so one red phase writes
 * their tests here, one `describe` per task, and one green phase writes the
 * workflow. Like the other workflow text tests, this file lives in
 * `apps/api/src` because `.github` is outside every package, and it reads the
 * workflow with the shared reader of `__fixtures__/workflow-yaml.ts` (D15).
 *
 * The jobs are found by their GitHub environment, not by their keys: the plan
 * job is the one job whose environment starts with `plan-`, the apply job
 * `deploy-` and the release job `release-` (D9, N4). A job "logs in" when a
 * step uses `azure/login`; a job "reaches Azure" when it logs in or runs `az`
 * or `tofu`. Shell text is read after joining backslash continuations; a
 * command's `--name "$x"` is resolved through the nearest `for x in ...; do`
 * before it.
 *
 * Each rule returns its violations; none means it holds. The real file must
 * have none. Every rule also runs against a compliant sketch of the workflow,
 * `__fixtures__/deploy-workflow/deploy.yml`, and against mutated copies, so
 * that no rule is vacuous (the `identity-maintenance-workflow.test.ts`
 * precedent).
 *
 * Q116 (amends D5, D9 and Q46): on a dispatch, a first job keyed `images`, in
 * `release-<env>` with the release identity, builds and pushes the three images
 * by commit (also tagged `master`), reads each digest from `RepoDigests` and
 * exposes it as a job output. The plan `needs: images` and writes
 * `TF_VAR_application_image`, `TF_VAR_cerbos_image` and
 * `TF_VAR_otel_collector_image` to `$GITHUB_ENV` as `<registry>/<repo>@<digest>`
 * from those outputs; on a pull request it resolves each one, before
 * `tofu plan`, from the running app or job, else from the `master` tag's digest
 * in the registry, else leaves it unset (a guarded write, never an `env:`
 * entry, since an empty value would still be set). The release `needs: images`,
 * builds and pushes nothing, and deploys the digests of `needs.images.outputs`.
 * The build, push and `RepoDigests` assertions of 9.5 and Q114 moved from the
 * release job to the images job with that decision. The images job is found by
 * its key, since it shares `release-<env>` with the release job; the release job
 * is the other `release-<env>` job.
 *
 * `049` tasks 2.1, 2.2 and 2.4 (design D2, D3, D7; Q17, Q19, Q20): a dispatch has
 * a `scope`, each job's and step's real `if:` is evaluated over every scope and
 * every result of the earlier jobs, the plan requires CI's IaC job itself, and
 * the public logs show no address, budget or resource definition. The three
 * notification inputs therefore come from secrets of `plan-<env>`, which amends
 * Q74's "only secret" in the stricter direction.
 */
import { spawnSync } from 'node:child_process';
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
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  GITHUB_PLAIN_VARIABLES,
  GITHUB_SWITCH,
  INTEGRATIONS_WORKER,
  type WorkerInfra,
  WORKERS,
  WORKFLOWS_WORKER,
} from './__fixtures__/workers-infra.js';
import {
  PINNED_ACTION,
  type YamlNode,
  child,
  jobsOf,
  listOf,
  normalizeExpression,
  parseYaml,
  runOf,
  stepsOf,
  textOf,
  triggerNode,
  unquote,
  usesOf,
  withOf,
} from './__fixtures__/workflow-yaml.js';

const REPO_ROOT = new URL('../../../', import.meta.url);
const WORKFLOW_PATH = fileURLToPath(new URL('.github/workflows/deploy.yml', REPO_ROOT));
const FIXTURE_PATH = fileURLToPath(
  new URL('./__fixtures__/deploy-workflow/deploy.yml', import.meta.url),
);
const VARIABLES_PATH = fileURLToPath(new URL('infra/variables.tf', REPO_ROOT));
const ENVIRONMENTS_DIR = fileURLToPath(new URL('infra/environments/', REPO_ROOT));
const WORKLOADS_PATH = fileURLToPath(new URL('infra/workloads.json', REPO_ROOT));

const MISSING = '.github/workflows/deploy.yml does not exist';

type Rule = (text: string) => string[];

/** The rule's violations on the real file, or the one missing-file violation. */
function onRealFile(rule: Rule): string[] {
  if (!existsSync(WORKFLOW_PATH)) return [MISSING];
  return rule(readFileSync(WORKFLOW_PATH, 'utf8'));
}

const FIXTURE = readFileSync(FIXTURE_PATH, 'utf8');

/** The fixture with each `[from, to]` replaced once; fails loudly if a `from` is absent. */
function mutate(...pairs: [string, string][]): string {
  let text = FIXTURE;
  for (const [from, to] of pairs) {
    if (!text.includes(from)) throw new Error(`fixture mutation target not found: ${from}`);
    text = text.replace(from, to);
  }
  return text;
}

// ---------------------------------------------------------------------------
// Repository inputs: the required root variables and the workloads manifest.
// ---------------------------------------------------------------------------

/**
 * The root variables with no `default` that no `infra/environments/*.tfvars.json`
 * sets: the values that are never committed and reach the plan as `TF_VAR_*`
 * from the environment's variables (D1, D9; Q76, Q79, Q104, Q106).
 */
function uncommittedRootVariables(): string[] {
  const text = readFileSync(VARIABLES_PATH, 'utf8');
  const committed = new Set<string>();
  for (const file of readdirSync(ENVIRONMENTS_DIR)) {
    if (!file.endsWith('.tfvars.json')) continue;
    const parsed: unknown = JSON.parse(readFileSync(`${ENVIRONMENTS_DIR}${file}`, 'utf8'));
    if (typeof parsed === 'object' && parsed !== null) {
      for (const key of Object.keys(parsed)) committed.add(key);
    }
  }
  const names: string[] = [];
  for (const match of text.matchAll(/^variable\s+"([^"]+)"\s*\{([\s\S]*?)^\}/gm)) {
    const name = match[1] ?? '';
    const body = match[2] ?? '';
    if (!/^\s*default\s*=/m.test(body) && !committed.has(name)) names.push(name);
  }
  return names.sort();
}

const REQUIRED_ROOT_VARIABLES = uncommittedRootVariables();
const PASSWORD_VARIABLE = 'database_administrator_password';
const PASSWORD_SECRET = 'TF_VAR_DATABASE_ADMINISTRATOR_PASSWORD';
/** 049 Q17: masked in the public logs, so secrets of `plan-<env>`, not variables. */
const SECRET_PLAN_VARIABLES = ['alert_owner_email', 'alert_gsoc_email', 'monthly_budget_amount'];
/** 049 D3: the relay's values, variables of `plan-<env>`. */
const RELAY_PLAN_VARIABLES = [
  'email_dkim_records',
  'email_domain_verification_values',
  'email_recipient_domain_allowlist',
  'email_spf_include',
  'smtp_host',
];

interface ManifestJob {
  name: string;
  sidecar: boolean;
}

function manifestJobs(): ManifestJob[] {
  const parsed = JSON.parse(readFileSync(WORKLOADS_PATH, 'utf8')) as {
    jobs?: Record<string, { sidecar?: unknown }>;
  };
  return Object.entries(parsed.jobs ?? {}).map(([name, job]) => ({
    name,
    sidecar: job.sidecar === true,
  }));
}

const MIGRATE_JOB = 'tayzu-migrate';
const API_APP = 'tayzu-api';
const SIDECAR_CONTAINER = 'cerbos';
const JOBS = manifestJobs();

// ---------------------------------------------------------------------------
// Workflow helpers.
// ---------------------------------------------------------------------------

function environmentName(job: YamlNode): string {
  const environment = child(job, 'environment');
  if (environment === undefined) return '';
  return environment.value !== '' ? environment.value : (child(environment, 'name')?.value ?? '');
}

/** Collapses whitespace, also inside `${{ }}`, so equal expressions compare equal. */
function squash(value: string): string {
  return value
    .replace(/\$\{\{\s*/g, '${{ ')
    .replace(/\s*\}\}/g, ' }}')
    .replace(/\s+/g, ' ')
    .trim();
}

function jobsWithPrefix(root: YamlNode, prefix: string): YamlNode[] {
  return jobsOf(root).filter((job) => environmentName(job).startsWith(prefix));
}

function suffixOf(job: YamlNode, prefix: string): string {
  return squash(environmentName(job).slice(prefix.length));
}

function actionOf(step: YamlNode): string {
  return usesOf(step).split('@')[0] ?? '';
}

function isLoginJob(job: YamlNode): boolean {
  return stepsOf(job).some((step) => actionOf(step) === 'azure/login');
}

function reachesAzure(job: YamlNode): boolean {
  return (
    isLoginJob(job) || stepsOf(job).some((step) => /(?:^|[\s;&|(])(?:az|tofu)\s/m.test(runOf(step)))
  );
}

function jobName(job: YamlNode): string {
  return String(job.key);
}

/** The value of an `env` entry seen by a step: the step's, the job's, then the workflow's. */
function envValue(
  root: YamlNode,
  job: YamlNode,
  step: YamlNode | undefined,
  name: string,
): string | undefined {
  for (const scope of [step, job, root]) {
    const entry = child(child(scope, 'env'), name);
    if (entry !== undefined) return entry.value;
  }
  return undefined;
}

/** Every `env` entry the job's steps can see: the workflow's, the job's and each step's. */
function envEntries(root: YamlNode, job: YamlNode): YamlNode[] {
  const scopes = [root, job, ...stepsOf(job)];
  return scopes.flatMap((scope) => child(scope, 'env')?.children ?? []);
}

/** Shell text with backslash continuations joined into one line. */
function joined(run: string): string {
  return run.replace(/\\\r?\n\s*/g, ' ');
}

const VARS_REF = /^\$\{\{\s*vars\.[A-Za-z_][A-Za-z0-9_]*\s*\}\}$/;

/** The condition text of a job's `if:`, normalized. */
function jobCondition(job: YamlNode): string {
  const node = child(job, 'if');
  return node === undefined ? '' : normalizeExpression(textOf(node));
}

/** The parts of `expression` split on `operator` outside parentheses, trimmed. */
function splitTopLevel(expression: string, operator: '&&' | '||'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expression.length; i += 1) {
    const char = expression[i];
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    else if (depth === 0 && expression.startsWith(operator, i)) {
      parts.push(expression.slice(start, i).trim());
      start = i + operator.length;
      i += operator.length - 1;
    }
  }
  parts.push(expression.slice(start).trim());
  return parts;
}

/** The expression without one pair of parentheses that wraps all of it. */
function unwrap(expression: string): string {
  if (!expression.startsWith('(') || !expression.endsWith(')')) return expression;
  const inner = expression.slice(1, -1);
  let depth = 0;
  for (const char of inner) {
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    if (depth < 0) return expression;
  }
  return depth === 0 ? inner.trim() : expression;
}

/**
 * True when the condition is a conjunction, never negated, one of whose top-level conjuncts
 * contains `term` and no `||` (a parenthesized disjunction elsewhere does not weaken it).
 * `!cancelled()` negates no term, and the apply needs it (049 D2).
 */
function requiresTerm(condition: string, term: RegExp): boolean {
  const negatable = condition.replace(/!\s*cancelled\(\)/g, 'cancelled()');
  if (/!(?!=)/.test(negatable) || splitTopLevel(condition, '||').length > 1) return false;
  return splitTopLevel(condition, '&&').some((part) => !/\|\|/.test(part) && term.test(part));
}

const ENABLED = /(?:vars\.TAYZU_DEPLOY_ENABLED == 'true'|'true' == vars\.TAYZU_DEPLOY_ENABLED)/;
const MASTER = /(?:github\.ref == 'refs\/heads\/master'|'refs\/heads\/master' == github\.ref)/;
const DISPATCH =
  /(?:github\.event_name == 'workflow_dispatch'|'workflow_dispatch' == github\.event_name)/;

/** The one job with the environment prefix, or a violation. */
function single(root: YamlNode, prefix: string): YamlNode | string {
  const found = jobsWithPrefix(root, prefix);
  if (found.length !== 1) {
    return `expected one job in a ${prefix}<env> environment, found ${String(found.length)}`;
  }
  const job = found[0];
  if (job === undefined) return `no ${prefix}<env> job`;
  if (suffixOf(job, prefix) === '') return `job ${jobName(job)} names no target environment`;
  return job;
}

/** Q116: the job that builds and pushes the images, in `release-<env>` like the release. */
const IMAGES_JOB = 'images';

/** The release job: the one `release-<env>` job other than the images job (Q116). */
function releaseJob(root: YamlNode): YamlNode | string {
  const found = jobsWithPrefix(root, 'release-').filter((job) => jobName(job) !== IMAGES_JOB);
  if (found.length !== 1) {
    return `expected one job besides ${IMAGES_JOB} in a release-<env> environment, found ${String(found.length)}`;
  }
  const job = found[0];
  if (job === undefined) return 'no release-<env> job';
  if (suffixOf(job, 'release-') === '') return `job ${jobName(job)} names no target environment`;
  return job;
}

/** The images job, found by its key (Q116), or a violation. */
function imagesJob(root: YamlNode): YamlNode | string {
  return (
    jobsOf(root).find((job) => jobName(job) === IMAGES_JOB) ??
    `the workflow has no ${IMAGES_JOB} job (Q116)`
  );
}

function argValue(args: string, flags: readonly string[]): string | undefined {
  for (const flag of flags) {
    const pattern = new RegExp(
      `(?:^|\\s)${flag.replace(/-/g, '\\-')}(?:=|\\s+)("[^"]*"|'[^']*'|[^\\s"']+)`,
    );
    const match = pattern.exec(args);
    if (match !== null) return unquote(match[1] ?? '');
  }
  return undefined;
}

/** The plan file name and its captured output file, read from the plan job. */
interface PlanReading {
  outFile: string | undefined;
  varFile: string | undefined;
  capture: string | undefined;
  step: YamlNode | undefined;
}

const TOFU_PLAN = /\btofu\b(?:\s+-chdir=\S+)?\s+plan\b([^\n]*)/;

function readPlan(job: YamlNode): PlanReading {
  for (const step of stepsOf(job)) {
    const match = TOFU_PLAN.exec(joined(runOf(step)));
    if (match === null) continue;
    const args = match[1] ?? '';
    const capture = /(?:\|\s*tee\s+(?:-a\s+)?|>{1,2}\s*)("[^"]*"|'[^']*'|[^\s|;]+)/.exec(args);
    const outArgs = args.split(/\||>/)[0] ?? '';
    return {
      outFile: argValue(outArgs, ['-out']),
      varFile: argValue(outArgs, ['-var-file']),
      capture: capture === null ? undefined : unquote(capture[1] ?? ''),
      step,
    };
  }
  return { outFile: undefined, varFile: undefined, capture: undefined, step: undefined };
}

function basename(path: string): string {
  return (
    path
      .split('/')
      .filter((part) => part !== '')
      .pop() ?? ''
  );
}

function uploadSteps(job: YamlNode): YamlNode[] {
  return stepsOf(job).filter((step) => actionOf(step) === 'actions/upload-artifact');
}

/** An `az containerapp` call of the release, with its position in the job. */
interface AzCall {
  kind: 'job update' | 'job start' | 'execution show' | 'update';
  names: string[];
  container: string | undefined;
  image: string | undefined;
  /** Each target with its `--yaml` file, the loop variable expanded. */
  targets: { name: string; file: string | undefined }[];
  args: string;
  position: number;
  stepIndex: number;
  jobKey: string;
}

/** A path with `${x}` written as `$x` and its whitespace collapsed. */
function shellNorm(value: string): string {
  return squash(value).replace(/\$\{(\w+)\}/g, '$$$1');
}

/** `raw` with the loop variable `variable` (from `$v` or `${v}`) replaced by `value`. */
function substitute(raw: string, variable: string, value: string): string {
  return raw.replace(new RegExp(`\\$\\{?${variable}\\}?(?!\\w)`, 'g'), value);
}

/** `raw` expanded once per value of the first loop variable it names. */
function expandLoop(text: string, index: number, raw: string): string[] {
  for (const match of raw.matchAll(/\$\{?(\w+)\}?/g)) {
    const variable = match[1] ?? '';
    const values = resolveNames(text, index, `$${variable}`);
    if (values.length > 0) return values.map((value) => substitute(raw, variable, value));
  }
  return [raw];
}

const AZ_CALL =
  /\baz\s+containerapp\s+(job\s+execution\s+show|job\s+update|job\s+start|update)\b([^\n;)|]*)/g;
const FOR_LOOP = /\bfor\s+(\w+)\s+in\s+([^;\n]+?)\s*;\s*do\b/g;

function resolveNames(text: string, index: number, raw: string | undefined): string[] {
  if (raw === undefined) return [];
  const variable = /^\$\{?(\w+)\}?$/.exec(raw);
  if (variable === null) return [raw];
  let names: string[] = [];
  for (const loop of text.matchAll(FOR_LOOP)) {
    if (loop.index > index) break;
    if (loop[1] === variable[1]) names = (loop[2] ?? '').split(/\s+/).filter((n) => n !== '');
  }
  return names;
}

function azCalls(job: YamlNode): AzCall[] {
  const calls: AzCall[] = [];
  stepsOf(job).forEach((step, stepIndex) => {
    const text = joined(runOf(step));
    for (const match of text.matchAll(AZ_CALL)) {
      const kind = (match[1] ?? '')
        .replace(/\s+/g, ' ')
        .replace('job execution show', 'execution show') as AzCall['kind'];
      const args = match[2] ?? '';
      const index = match.index;
      const rawName = argValue(args, ['--name', '-n']);
      const rawYaml = argValue(args, ['--yaml']);
      const names = resolveNames(text, index, rawName);
      const variable = /^\$\{?(\w+)\}?$/.exec(rawName ?? '')?.[1];
      calls.push({
        kind,
        names,
        container: argValue(args, ['--container-name']),
        image: argValue(args, ['--image', '-i']),
        targets: names.map((name) => ({
          name,
          file:
            rawYaml === undefined
              ? undefined
              : shellNorm(variable === undefined ? rawYaml : substitute(rawYaml, variable, name)),
        })),
        args,
        position: stepIndex * 1_000_000 + index,
        stepIndex,
        jobKey: jobName(job),
      });
    }
  });
  return calls;
}

function positionsOf(job: YamlNode, pattern: RegExp): number[] {
  const found: number[] = [];
  stepsOf(job).forEach((step, stepIndex) => {
    const text = joined(runOf(step));
    for (const match of text.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))) {
      found.push(stepIndex * 1_000_000 + match.index);
    }
  });
  return found;
}

// ---------------------------------------------------------------------------
// Task 9.1: triggers, permissions and pins (D9; N5, b7, b8).
// ---------------------------------------------------------------------------

function triggerViolations(text: string): string[] {
  const root = parseYaml(text);
  const on = triggerNode(root);
  if (on === undefined) return ['the workflow declares no `on:` block'];
  const listed = listOf(on);
  const names = listed.length > 0 ? listed : on.children.map((c) => String(c.key));
  const violations: string[] = [];
  for (const name of names) {
    if (name !== 'pull_request' && name !== 'workflow_dispatch') {
      violations.push(`trigger other than pull_request and workflow_dispatch: ${name}`);
    }
  }
  const pullRequest = child(on, 'pull_request');
  if (!listOf(child(pullRequest, 'paths')).includes('infra/**')) {
    violations.push('pull_request does not trigger on infra/**');
  }
  const inputs = child(child(on, 'workflow_dispatch'), 'inputs')?.children ?? [];
  const choice = inputs.find(
    (input) =>
      child(input, 'type')?.value === 'choice' &&
      JSON.stringify([...listOf(child(input, 'options'))].sort()) ===
        JSON.stringify(['production', 'sandbox']),
  );
  if (choice === undefined) {
    violations.push('workflow_dispatch has no choice input of sandbox and production');
  }
  return violations;
}

function permissionViolations(text: string): string[] {
  const root = parseYaml(text);
  const violations: string[] = [];
  const top = child(root, 'permissions');
  const topEntries = (top?.children ?? []).map((c) => `${String(c.key)}: ${c.value}`);
  if (
    top === undefined ||
    top.value !== '' ||
    JSON.stringify(topEntries) !== '["contents: read"]'
  ) {
    violations.push(
      `top-level permissions are not exactly contents: read (${topEntries.join(', ')})`,
    );
  }
  for (const job of jobsOf(root)) {
    const own = child(job, 'permissions');
    if (own !== undefined && own.value !== '') {
      violations.push(`job ${jobName(job)} permissions are \`${own.value}\``);
    }
    let idToken = false;
    for (const entry of own?.children ?? []) {
      const scope = String(entry.key);
      if (scope === 'id-token' && entry.value === 'write') idToken = true;
      else if (entry.value !== 'read' && entry.value !== 'none') {
        violations.push(`job ${jobName(job)} sets ${scope}: ${entry.value}`);
      }
    }
    if (idToken && !isLoginJob(job)) {
      violations.push(`job ${jobName(job)} has id-token: write but does not log in`);
    }
    if (!idToken && isLoginJob(job)) {
      violations.push(`job ${jobName(job)} logs in without its own id-token: write`);
    }
  }
  return violations;
}

function pinViolations(text: string): string[] {
  const violations: string[] = [];
  for (const job of jobsOf(parseYaml(text))) {
    const reusable = child(job, 'uses');
    if (reusable !== undefined && !PINNED_ACTION.test(reusable.value)) {
      violations.push(`job ${jobName(job)} uses ${reusable.value}, not pinned by SHA`);
    }
    for (const step of stepsOf(job)) {
      const uses = child(step, 'uses');
      if (uses !== undefined && !PINNED_ACTION.test(uses.value)) {
        violations.push(`job ${jobName(job)} uses ${uses.value}, not pinned by SHA`);
      }
    }
  }
  return violations;
}

function checkoutViolations(text: string): string[] {
  const violations: string[] = [];
  for (const job of jobsOf(parseYaml(text))) {
    for (const step of stepsOf(job)) {
      if (actionOf(step) !== 'actions/checkout') continue;
      if (withOf(step, 'persist-credentials') !== 'false') {
        violations.push(`job ${jobName(job)} checks out without persist-credentials: false`);
      }
    }
  }
  return violations;
}

/** Repository code run on the runner: a package manager, a runtime, or a script file. */
const REPOSITORY_CODE = [
  /(?:^|[\s;&|(`])(?:pnpm|npm|npx|yarn|corepack|node|tsx|bun|deno|python3?|pip3?)(?=\s|$)/m,
  /(?:^|[;&|(`]\s*|\s)(?:bash|sh|zsh|source)\s+(?!-c\b)[^\s-]/m,
  /(?:^|[;&|(`]\s*)\.\s+\S/m,
  /(?:^|[\s;&|(`])\.{0,2}\/?(?:scripts|apps|packages|infra|config|\.github)\/\S+\.(?:sh|ts|js|mjs|cjs|py)\b/m,
  /\bdocker\s+(?:run|compose|exec|create)\b/,
];

function oidcJobCodeViolations(text: string): string[] {
  const violations: string[] = [];
  for (const job of jobsOf(parseYaml(text))) {
    if (!isLoginJob(job)) continue;
    for (const step of stepsOf(job)) {
      const uses = usesOf(step);
      if (uses.startsWith('./')) {
        violations.push(`job ${jobName(job)} holds an OIDC token and uses ${uses}`);
      }
      const run = joined(runOf(step));
      if (REPOSITORY_CODE.some((pattern) => pattern.test(run))) {
        violations.push(`job ${jobName(job)} holds an OIDC token and runs repository code`);
      }
      const shell = child(step, 'shell')?.value ?? '';
      if (shell !== '' && shell !== 'bash' && shell !== 'sh') {
        violations.push(`job ${jobName(job)} runs a step with shell \`${shell}\``);
      }
    }
  }
  return violations;
}

const OTHER_BUILDERS =
  /\baz\s+acr\s+build\b|\bbuildah\b|\bpodman\b|\bkaniko\b|\bpack\s+build\b|\bdocker\s+(?:commit|import)\b/;

function imageBuildViolations(text: string): string[] {
  const violations: string[] = [];
  for (const job of jobsOf(parseYaml(text))) {
    for (const step of stepsOf(job)) {
      if (/^docker\/build-push-action$|kaniko|buildah/i.test(actionOf(step))) {
        violations.push(`job ${jobName(job)} builds an image with ${usesOf(step)}`);
      }
      if (OTHER_BUILDERS.test(joined(runOf(step)))) {
        violations.push(`job ${jobName(job)} builds an image outside docker build`);
      }
    }
  }
  return violations;
}

function clientIdViolations(text: string): string[] {
  const violations: string[] = [];
  let logins = 0;
  for (const job of jobsOf(parseYaml(text))) {
    for (const step of stepsOf(job)) {
      if (actionOf(step) !== 'azure/login') continue;
      logins += 1;
      if (environmentName(job) === '') {
        violations.push(`job ${jobName(job)} logs in outside a GitHub environment`);
      }
      if (!VARS_REF.test(withOf(step, 'client-id'))) {
        violations.push(
          `job ${jobName(job)} reads its client id from \`${withOf(step, 'client-id')}\``,
        );
      }
      for (const entry of child(step, 'with')?.children ?? []) {
        if (/\bsecrets\b/.test(textOf(entry))) {
          violations.push(`job ${jobName(job)} passes ${String(entry.key)} from secrets`);
        }
        if (entry.key === 'creds' || entry.key === 'client-secret') {
          violations.push(`job ${jobName(job)} passes a stored cloud credential (${entry.key})`);
        }
      }
    }
  }
  if (logins === 0) violations.push('no job logs in to Azure');
  return violations;
}

function concurrencyViolations(text: string): string[] {
  const root = parseYaml(text);
  const violations: string[] = [];
  const environmentJobs = jobsOf(root).filter((job) => environmentName(job) !== '');
  if (environmentJobs.length === 0) return ['no job runs in a GitHub environment'];
  for (const job of environmentJobs) {
    const concurrency = child(job, 'concurrency') ?? child(root, 'concurrency');
    const group = squash(
      concurrency === undefined
        ? ''
        : concurrency.value !== ''
          ? concurrency.value
          : (child(concurrency, 'group')?.value ?? ''),
    );
    const suffix = squash(environmentName(job).replace(/^[a-z]+-/, ''));
    if (group === '' || !group.includes(suffix)) {
      violations.push(`job ${jobName(job)} has no concurrency group for its environment ${suffix}`);
    }
  }
  return violations;
}

const UNTRUSTED_EXPRESSION =
  /\binputs\b|\bgithub\s*\.\s*event\b|\bgithub\s*\.\s*head_ref\b|\bgithub\s*\[/;

function runInterpolationViolations(text: string): string[] {
  const violations: string[] = [];
  for (const job of jobsOf(parseYaml(text))) {
    for (const step of stepsOf(job)) {
      for (const expression of runOf(step).match(/\$\{\{[\s\S]*?\}\}/g) ?? []) {
        if (UNTRUSTED_EXPRESSION.test(expression)) {
          violations.push(`job ${jobName(job)} interpolates ${expression} inside run:`);
        }
      }
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Task 9.2: inert until enabled (D9, Q29).
// ---------------------------------------------------------------------------

function enablementViolations(text: string): string[] {
  const jobs = jobsOf(parseYaml(text)).filter(reachesAzure);
  if (jobs.length === 0) return ['no job reaches Azure'];
  const violations: string[] = [];
  for (const job of jobs) {
    if (!requiresTerm(jobCondition(job), ENABLED)) {
      violations.push(
        `job ${jobName(job)} reaches Azure without requiring vars.TAYZU_DEPLOY_ENABLED == 'true'`,
      );
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Task 9.3: the plan (D9, Q29, Q42, Q46, N5).
// ---------------------------------------------------------------------------

function planEnvironmentViolations(text: string): string[] {
  const plan = single(parseYaml(text), 'plan-');
  if (typeof plan === 'string') return [plan];
  const logins = stepsOf(plan).filter((step) => actionOf(step) === 'azure/login');
  if (logins.length !== 1) return [`the plan job has ${String(logins.length)} azure/login steps`];
  const clientId = withOf(logins[0] as YamlNode, 'client-id');
  return VARS_REF.test(clientId) ? [] : [`the plan identity's client id is \`${clientId}\``];
}

function planCommandViolations(text: string): string[] {
  const root = parseYaml(text);
  const plan = single(root, 'plan-');
  if (typeof plan === 'string') return [plan];
  const reading = readPlan(plan);
  if (reading.step === undefined) return ['the plan job runs no tofu plan'];
  const violations: string[] = [];
  if (reading.outFile === undefined || reading.outFile === '') {
    violations.push('tofu plan has no -out file');
  }
  const varFile = /(?:^|\/)environments\/(.+)\.tfvars\.json$/.exec(reading.varFile ?? '');
  if (varFile === null) {
    violations.push(
      `tofu plan reads no environments/<env>.tfvars.json (${String(reading.varFile)})`,
    );
    return violations;
  }
  const part = varFile[1] ?? '';
  const variable = /^\$\{?(\w+)\}?$/.exec(part);
  const resolved = variable === null ? part : envValue(root, plan, reading.step, variable[1] ?? '');
  if (resolved === undefined || squash(resolved) !== suffixOf(plan, 'plan-')) {
    violations.push(
      `the variables file ${part} is not the plan environment's (${suffixOf(plan, 'plan-')})`,
    );
  }
  return violations;
}

/**
 * The plan environment's expressions that are `sandbox` on a pull request, where
 * `inputs.environment` is empty (Q109: a pull request plans the sandbox only).
 */
const SANDBOX_ON_PULL_REQUEST = new Set([
  'sandbox',
  "${{ inputs.environment || 'sandbox' }}",
  "${{ github.event_name == 'workflow_dispatch' && inputs.environment || 'sandbox' }}",
]);

function planPullRequestViolations(text: string): string[] {
  const root = parseYaml(text);
  const plan = single(root, 'plan-');
  if (typeof plan === 'string') return [plan];
  const violations: string[] = [];
  const suffix = suffixOf(plan, 'plan-');
  if (!SANDBOX_ON_PULL_REQUEST.has(suffix)) {
    violations.push(`a pull request plans plan-${suffix}, not plan-sandbox`);
  }
  const keys = stepsOf(plan).flatMap((step) =>
    [...joined(runOf(step)).matchAll(/-backend-config=["']?key=([^"'\s]+)\.tfstate\b/g)].map(
      (m) => ({ step, key: m[1] ?? '' }),
    ),
  );
  if (keys.length === 0) violations.push('the plan names no state key');
  for (const { step, key } of keys) {
    const variable = /^\$\{?(\w+)\}?$/.exec(key);
    const resolved = variable === null ? key : envValue(root, plan, step, variable[1] ?? '');
    if (resolved === undefined || squash(resolved) !== suffix) {
      violations.push(`the plan reads the state ${key}.tfstate, not its environment's (${suffix})`);
    }
  }
  return violations;
}

function planVariablesViolations(text: string): string[] {
  const root = parseYaml(text);
  const plan = single(root, 'plan-');
  if (typeof plan === 'string') return [plan];
  const entries = envEntries(root, plan);
  const violations: string[] = [];
  for (const name of REQUIRED_ROOT_VARIABLES) {
    const context = SECRET_PLAN_VARIABLES.includes(name) ? 'secrets' : 'vars';
    const expected = `\${{ ${context}.TF_VAR_${name.toUpperCase()} }}`;
    const entry = entries.find((e) => e.key === `TF_VAR_${name}`);
    if (entry === undefined || squash(entry.value) !== expected) {
      violations.push(`the plan job does not read TF_VAR_${name} from ${expected}`);
    }
  }
  if (entries.some((e) => e.key?.toLowerCase() === `tf_var_${PASSWORD_VARIABLE}`)) {
    violations.push('the plan job receives the database administrator password (Q74)');
  }
  return violations;
}

const SUMMARY = /\bGITHUB_STEP_SUMMARY\b/;

function planSummaryViolations(text: string): string[] {
  const root = parseYaml(text);
  const violations: string[] = [];
  if (/\btofu\b[^\n]*\bshow\b[^\n]*-json|\btofu\b[^\n]*-json\b/.test(joined(text))) {
    violations.push('the workflow runs tofu with -json');
  }
  if (/-show-sensitive\b/.test(text)) violations.push('the workflow unmasks sensitive values');
  if (/\bTF_ENCRYPTION\b/.test(text)) violations.push('the workflow overrides the encryption');
  const plan = single(root, 'plan-');
  if (typeof plan === 'string') return [...violations, plan];
  const { capture } = readPlan(plan);
  if (capture === undefined) violations.push('the tofu plan output is not captured to a file');
  let writers = 0;
  for (const job of jobsOf(root)) {
    for (const step of stepsOf(job)) {
      const run = runOf(step);
      if (!SUMMARY.test(run)) continue;
      if (job !== plan) {
        violations.push(`job ${jobName(job)} writes a job summary`);
        continue;
      }
      if (TOFU_PLAN.test(joined(run))) {
        writers += 1;
        continue;
      }
      if (capture === undefined || !run.includes(capture)) {
        violations.push('a job summary step does not read the captured tofu plan output');
      }
      if (/\btofu\b|\bjq\b|\bprintenv\b|(?:^|\s)env(?:\s|$)|\$\{\{/m.test(run)) {
        violations.push('a job summary step adds text other than the tofu plan output');
      }
      writers += 1;
    }
  }
  if (writers === 0) violations.push('the plan job writes no job summary');
  return violations;
}

function planArtifactViolations(text: string): string[] {
  const root = parseYaml(text);
  const violations: string[] = [];
  for (const job of jobsOf(root)) {
    for (const step of uploadSteps(job)) {
      const stepIf = child(step, 'if');
      const gated =
        requiresTerm(jobCondition(job), DISPATCH) ||
        (stepIf !== undefined && requiresTerm(normalizeExpression(stepIf.value), DISPATCH));
      if (!gated) violations.push(`job ${jobName(job)} uploads an artifact on a pull request`);
    }
  }
  const plan = single(root, 'plan-');
  if (typeof plan === 'string') return [...violations, plan];
  const { outFile } = readPlan(plan);
  const upload = uploadSteps(plan).find(
    (step) => outFile !== undefined && basename(withOf(step, 'path')) === basename(outFile),
  );
  if (upload === undefined) {
    violations.push('the plan job does not upload its plan file');
    return violations;
  }
  const retention = withOf(upload, 'retention-days');
  if (!/^[1-7]$/.test(retention)) {
    violations.push(`the plan file is kept ${retention || 'the default'} days, not 1 to 7`);
  }
  return violations;
}

const TOFU_APPLY = /\b(?:tofu|terraform)\b[^\n]*\s(?:apply|destroy)\b|-auto-approve\b/;

function planNoApplyViolations(text: string): string[] {
  const plan = single(parseYaml(text), 'plan-');
  if (typeof plan === 'string') return [plan];
  return stepsOf(plan).some((step) => TOFU_APPLY.test(joined(runOf(step))))
    ? ['the plan job applies']
    : [];
}

// ---------------------------------------------------------------------------
// Task 9.4: an apply waits for a human and applies the approved file (D9, Q12, Q46).
// ---------------------------------------------------------------------------

const CLOUD_SECRET_ENV =
  /^(?:ARM_CLIENT_SECRET|AZURE_CLIENT_SECRET|ARM_ACCESS_KEY|ARM_SAS_TOKEN|ARM_CLIENT_CERTIFICATE\w*|AZURE_CLIENT_CERTIFICATE\w*|AZURE_STORAGE_KEY|AZURE_STORAGE_CONNECTION_STRING)$/i;

/**
 * No stored cloud secret anywhere: no `creds` or `client-secret`, no cloud
 * credential variable, no wholesale secrets, and the only `secrets.` references are
 * the database administrator password of Q74, mapped to its `TF_VAR_` in the
 * apply job, and the three inputs of 049 Q17, each mapped to its own in the plan job.
 */
function storedSecretViolations(text: string): string[] {
  const root = parseYaml(text);
  const violations: string[] = [];
  if (/\bsecrets\s*\[|toJSON\(\s*secrets\s*\)|secrets:\s*inherit/i.test(text)) {
    violations.push('the workflow exposes secrets wholesale');
  }
  const apply = jobsWithPrefix(root, 'deploy-');
  const plan = jobsWithPrefix(root, 'plan-');
  for (const job of jobsOf(root)) {
    const scopes: YamlNode[] = [job, ...stepsOf(job)];
    for (const scope of scopes) {
      for (const entry of child(scope, 'with')?.children ?? []) {
        if (entry.key === 'creds' || entry.key === 'client-secret') {
          violations.push(`job ${jobName(job)} passes a stored cloud credential (${entry.key})`);
        }
      }
    }
    for (const entry of envEntries(root, job)) {
      if (CLOUD_SECRET_ENV.test(String(entry.key))) {
        violations.push(
          `job ${jobName(job)} sees a cloud credential variable ${String(entry.key)}`,
        );
      }
    }
    for (const scope of [root, ...scopes]) {
      for (const node of walk(scope)) {
        for (const match of `${node.value}\n${node.block ?? ''}`.matchAll(
          /\bsecrets\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)/g,
        )) {
          const name = match[1] ?? '';
          const isPassword =
            name.toUpperCase() === PASSWORD_SECRET &&
            apply.includes(job) &&
            node.key === `TF_VAR_${PASSWORD_VARIABLE}`;
          const isPlanInput =
            plan.includes(job) &&
            SECRET_PLAN_VARIABLES.some(
              (v) =>
                name.toUpperCase() === `TF_VAR_${v.toUpperCase()}` && node.key === `TF_VAR_${v}`,
            );
          if (!isPassword && !isPlanInput)
            violations.push(`job ${jobName(job)} references secrets.${name}`);
        }
      }
    }
  }
  return [...new Set(violations)];
}

/** The node and its descendants, but not the `steps` of a job (walked per step). */
function walk(node: YamlNode): YamlNode[] {
  const nodes = [node];
  for (const c of node.children) {
    if (c.key === 'steps' || c.key === 'jobs') continue;
    nodes.push(...walk(c));
  }
  return nodes;
}

function gatedJobViolations(text: string): string[] {
  const root = parseYaml(text);
  const violations: string[] = [];
  for (const prefix of ['deploy-', 'release-']) {
    const job = prefix === 'release-' ? releaseJob(root) : single(root, prefix);
    if (typeof job === 'string') {
      violations.push(job);
      continue;
    }
    if (!requiresTerm(jobCondition(job), MASTER)) {
      violations.push(`job ${jobName(job)} does not run only on refs/heads/master`);
    }
    const idToken = child(child(job, 'permissions'), 'id-token')?.value;
    if (idToken !== 'write') violations.push(`job ${jobName(job)} has no id-token: write`);
  }
  return violations;
}

function appliedPlanViolations(text: string): string[] {
  const root = parseYaml(text);
  const plan = single(root, 'plan-');
  const apply = single(root, 'deploy-');
  if (typeof plan === 'string' || typeof apply === 'string') {
    return [plan, apply].filter((v): v is string => typeof v === 'string');
  }
  const violations: string[] = [];
  const needs = listOf(child(apply, 'needs'));
  if (!needs.includes(jobName(plan))) violations.push('the apply job does not need the plan job');

  const { outFile } = readPlan(plan);
  const upload = uploadSteps(plan).find(
    (step) => outFile !== undefined && basename(withOf(step, 'path')) === basename(outFile),
  );
  const artifact = upload === undefined ? undefined : squash(withOf(upload, 'name'));
  const download = stepsOf(apply).find(
    (step) =>
      actionOf(step) === 'actions/download-artifact' &&
      artifact !== undefined &&
      squash(withOf(step, 'name')) === artifact,
  );
  if (download === undefined)
    violations.push("the apply job does not download the plan's artifact");

  const applies = stepsOf(apply).flatMap((step) =>
    [...joined(runOf(step)).matchAll(/\btofu\b(?:\s+-chdir=\S+)?\s+apply\b([^\n;|&]*)/g)].map(
      (m) => m[1] ?? '',
    ),
  );
  if (applies.length === 0) violations.push('the apply job runs no tofu apply');
  const file = outFile === undefined ? undefined : basename(outFile);
  for (const args of applies) {
    const positional = args
      .trim()
      .split(/\s+/)
      .filter((a) => a !== '' && !a.startsWith('-'))
      .map((a) => basename(unquote(a)));
    if (file === undefined || positional.length !== 1 || positional[0] !== file) {
      violations.push(`tofu apply does not apply exactly the plan file (${args.trim()})`);
    }
  }
  if (stepsOf(apply).some((step) => TOFU_PLAN.test(joined(runOf(step))))) {
    violations.push('the apply job runs a tofu plan of its own');
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Task 9.5: migrations first, then the release, by digest (D9, J1, J2, Q46, Q91, N3).
// ---------------------------------------------------------------------------

function releaseIdentityViolations(text: string): string[] {
  const release = releaseJob(parseYaml(text));
  if (typeof release === 'string') return [release];
  const logins = stepsOf(release).filter((step) => actionOf(step) === 'azure/login');
  if (logins.length !== 1)
    return [`the release job has ${String(logins.length)} azure/login steps`];
  const clientId = withOf(logins[0] as YamlNode, 'client-id');
  return VARS_REF.test(clientId) ? [] : [`the release identity's client id is \`${clientId}\``];
}

interface DockerBuild {
  file: string;
  tag: string;
  push: boolean;
  position: number;
}

function dockerBuilds(job: YamlNode): DockerBuild[] {
  const builds: DockerBuild[] = [];
  stepsOf(job).forEach((step, stepIndex) => {
    const text = joined(runOf(step));
    for (const match of text.matchAll(/\bdocker\s+(?:buildx\s+)?build\b([^\n;|&]*)/g)) {
      const args = match[1] ?? '';
      builds.push({
        file: argValue(args, ['-f', '--file']) ?? 'Dockerfile',
        tag: argValue(args, ['-t', '--tag']) ?? '',
        push: /(?:^|\s)--push\b/.test(args),
        position: stepIndex * 1_000_000 + match.index,
      });
    }
  });
  return builds;
}

const COMMIT_SHA = /\$\{?GITHUB_SHA\}?|\$\{\{\s*github\.sha\s*\}\}/;

const WAIT_LOOP = /\b(?:for|while|until)\b/;

function migrationOrderViolations(text: string): string[] {
  const release = releaseJob(parseYaml(text));
  if (typeof release === 'string') return [release];
  const violations: string[] = [];
  const calls = azCalls(release);
  const names = (call: AzCall): string[] => call.names;
  const migrateUpdate = calls.find(
    (c) => c.kind === 'job update' && names(c).includes(MIGRATE_JOB),
  );
  const start = calls.find((c) => c.kind === 'job start' && names(c).includes(MIGRATE_JOB));
  const wait = calls.find((c) => c.kind === 'execution show' && names(c).includes(MIGRATE_JOB));
  if (migrateUpdate === undefined) violations.push(`the release does not update ${MIGRATE_JOB}`);
  if (start === undefined) violations.push(`the release does not start ${MIGRATE_JOB}`);
  if (wait === undefined) {
    violations.push(`the release does not wait for the ${MIGRATE_JOB} execution`);
  } else {
    const waitStep = stepsOf(release)[wait.stepIndex];
    const run = runOf(waitStep as YamlNode);
    if (!WAIT_LOOP.test(run) || !/\bSucceeded\b/.test(run) || !/\bexit 1\b/.test(run)) {
      violations.push('the wait does not poll to a terminal state and fail on a non-success');
    }
  }
  const builds = dockerBuilds(release).map((b) => b.position);
  const others = calls.filter((c) => c.kind === 'job update' && !names(c).includes(MIGRATE_JOB));
  const apps = calls.filter((c) => c.kind === 'update');
  const smokes = positionsOf(
    release,
    /\bcurl\b[^\n]*(?:\s--fail(?:-with-body)?\b|\s-[A-Za-z]*f[A-Za-z]*\b)[^\n]*https:\/\//,
  );
  const before = (a: number[], b: number[], what: string): void => {
    if (a.length > 0 && b.length > 0 && Math.max(...a) >= Math.min(...b)) {
      violations.push(what);
    }
  };
  before(
    builds,
    migrateUpdate === undefined ? [] : [migrateUpdate.position],
    'the migration job is updated before the images are built',
  );
  before(
    migrateUpdate === undefined ? [] : [migrateUpdate.position],
    start === undefined ? [] : [start.position],
    'the migration job starts before its image is updated',
  );
  before(
    start === undefined ? [] : [start.position],
    wait === undefined ? [] : [wait.position],
    'the wait comes before the start',
  );
  const updates = [...others, ...apps].map((c) => c.position);
  before(
    wait === undefined ? [] : [wait.position],
    updates,
    'a job or the API is updated before the migrations succeed',
  );
  before(
    others.map((c) => c.position),
    apps.map((c) => c.position),
    'the API is updated before the jobs',
  );
  if (smokes.length === 0) violations.push('the release sends no smoke request');
  before(
    apps.map((c) => c.position),
    smokes,
    'the smoke request comes before the API update',
  );

  const updated = new Set(others.flatMap(names));
  for (const job of JOBS) {
    if (job.name !== MIGRATE_JOB && !updated.has(job.name)) {
      violations.push(`the release does not update the job ${job.name}`);
    }
  }
  if (!apps.some((c) => names(c).includes(API_APP)))
    violations.push(`the release does not update ${API_APP}`);

  if (child(release, 'continue-on-error') !== undefined) {
    violations.push('the release job continues on error');
  }
  for (const step of stepsOf(release)) {
    const condition = child(step, 'if');
    if (child(step, 'continue-on-error') !== undefined) {
      violations.push(`the release step ${child(step, 'name')?.value ?? ''} continues on error`);
    }
    if (condition !== undefined && /always\(|failure\(|cancelled\(|!(?!=)/.test(condition.value)) {
      violations.push(`the release step ${child(step, 'name')?.value ?? ''} runs after a failure`);
    }
  }
  return violations;
}

function digestViolations(text: string): string[] {
  const root = parseYaml(text);
  const release = releaseJob(root);
  if (typeof release === 'string') return [release];
  const violations: string[] = [];
  const all = jobsOf(root).flatMap(azCalls);
  const updates = all.filter((c) => c.kind === 'update' || c.kind === 'job update');
  if (updates.length === 0) violations.push('no az containerapp update');

  for (const job of jobsOf(root)) {
    for (const step of stepsOf(job)) {
      for (const command of joined(runOf(step)).matchAll(/\baz\s+containerapp\b[^\n;|&]*/g)) {
        if (/\s(?:--image|-i)(?:=|\s|$)/.test(command[0])) {
          violations.push(`job ${jobName(job)} updates a container with --image`);
        }
      }
    }
  }

  const settings = imageSettings(root, release);
  // Q116: the repositories and digests are the images job's, not the release's own builds.
  const pushed = imagesReading(root).images;
  for (const setting of settings) {
    const where = `the ${setting.container} image of ${setting.file}`;
    if (setting.ref === undefined) {
      violations.push(`${where} is set from ${setting.variable}, which the step never exports`);
      continue;
    }
    const ref = DIGEST_REF.exec(setting.ref);
    if (ref === null) {
      violations.push(`${where} is ${setting.ref}, not <registry>/<repo>@<digest>`);
      continue;
    }
    const repo = shellNorm(ref[1] ?? '');
    // Q114: the collector's container takes the collector image; the others keep theirs.
    const kind: ImageKindName =
      setting.container === SIDECAR_CONTAINER
        ? 'sidecar'
        : setting.container === COLLECTOR_CONTAINER
          ? 'collector'
          : 'app';
    const image = pushed.get(kind);
    if (repo !== image?.repo)
      violations.push(`${where} is from ${repo}, not ${String(image?.repo)}`);
    // Q116: the digest is the images job's output for that image.
    const output = digestOutput(root, release, setting.stepIndex, ref);
    if (image?.output === undefined || output !== image.output) {
      violations.push(
        `${where} takes its digest from ${output === undefined ? 'no images job output' : `needs.${IMAGES_JOB}.outputs.${output}`}, not from the ${kind} image's output`,
      );
    }
  }

  const releaseUpdates = updates.filter((c) => c.jobKey === jobName(release));
  for (const call of updates) {
    if (call.jobKey !== jobName(release)) {
      violations.push(
        `job ${call.jobKey} updates ${call.names.join(',')}; only the release identity may`,
      );
    }
  }
  const counts = new Map<string, number>();
  for (const call of releaseUpdates) {
    for (const target of call.targets) {
      counts.set(target.name, (counts.get(target.name) ?? 0) + 1);
      if (target.file === undefined) {
        violations.push(`the update of ${target.name} does not use --yaml`);
        continue;
      }
      const generated = settings.filter(
        (s) => s.file === target.file && s.position < call.position,
      );
      if (generated.length === 0) {
        violations.push(`the YAML ${target.file} of ${target.name} is not generated before use`);
      }
    }
  }
  const appRefs = new Set<string>();
  const sidecarRefs = new Set<string>();
  const sidecarTargets: string[] = [];
  const required: [string, string[]][] = [
    [API_APP, [API_CONTAINER, SIDECAR_CONTAINER]],
    ...JOBS.map((j): [string, string[]] => [
      j.name,
      j.sidecar ? [JOB_CONTAINER, SIDECAR_CONTAINER] : [JOB_CONTAINER],
    ]),
  ];
  for (const [name, containers] of required) {
    const count = counts.get(name) ?? 0;
    if (count !== 1) violations.push(`${name} is updated ${String(count)} times, not once`);
    const call = releaseUpdates.find((c) => c.targets.some((t) => t.name === name));
    const file = call?.targets.find((t) => t.name === name)?.file;
    if (call === undefined || file === undefined) continue;
    for (const container of containers) {
      const set = settings.filter(
        (s) => s.file === file && s.container === container && s.position < call.position,
      );
      if (set.length === 0) {
        violations.push(`${name} is not given an image for its ${container} container`);
        continue;
      }
      for (const s of set) {
        const ref = shellNorm(s.ref ?? '');
        if (container === SIDECAR_CONTAINER) sidecarRefs.add(ref);
        else appRefs.add(ref);
      }
      if (container === SIDECAR_CONTAINER) sidecarTargets.push(name);
    }
  }
  if (sidecarRefs.size !== 1) {
    violations.push(`the sidecar is given ${String(sidecarRefs.size)} different images`);
  }
  if (appRefs.size !== 1) {
    violations.push(
      `the application containers are given ${String(appRefs.size)} different images`,
    );
  }
  if ([...sidecarRefs].some((ref) => appRefs.has(ref))) {
    violations.push('the sidecar and the application are given the same image');
  }
  for (const name of [API_APP, ...JOBS.filter((j) => j.sidecar).map((j) => j.name)]) {
    if (!sidecarTargets.includes(name)) {
      violations.push(`${name} is not given the sidecar image digest`);
    }
  }
  return [...new Set(violations)];
}

const API_CONTAINER = 'api';
const JOB_CONTAINER = 'job';

/**
 * `<registry>/<repo>@[sha256:]<digest>`, the digest a shell variable, a step output or (Q116)
 * an output of the images job; no tag.
 */
const DIGEST_REF =
  /^(\S+\/[A-Za-z0-9._/-]+)@(?:sha256:)?(?:\$\{?(\w+)\}?|\$\{\{\s*steps\.([\w-]+)\.outputs\.(\w+)\s*\}\}|\$\{\{\s*needs\.images\.outputs\.(\w+)\s*\}\})$/;

/** One container image set in a generated YAML by `yq ... select(.name == "<c>")).image = strenv(<V>)`. */
interface ImageSetting {
  file: string;
  container: string;
  variable: string;
  ref: string | undefined;
  position: number;
  stepIndex: number;
}

const YQ_IMAGE =
  /\byq\b[^\n]*?select\(\s*\.name\s*==\s*"([\w.-]+)"\s*\)\s*\)?\s*\.image\s*=\s*(?:strenv|env)\(\s*(\w+)\s*\)\s*'\s+("[^"]*"|'[^']*'|[^\s;|&]+)/g;

function imageSettings(root: YamlNode, job: YamlNode): ImageSetting[] {
  const settings: ImageSetting[] = [];
  stepsOf(job).forEach((step, stepIndex) => {
    const text = joined(runOf(step));
    for (const match of text.matchAll(YQ_IMAGE)) {
      const variable = match[2] ?? '';
      const ref = shellValue(text, match.index, variable) ?? envValue(root, job, step, variable);
      for (const file of expandLoop(text, match.index, unquote(match[3] ?? ''))) {
        settings.push({
          file: shellNorm(file),
          container: match[1] ?? '',
          variable,
          ref: ref === undefined ? undefined : unquote(ref),
          position: stepIndex * 1_000_000 + match.index,
          stepIndex,
        });
      }
    }
  });
  return settings;
}

/**
 * The value a command at `index` sees for `name`: an inline `NAME=... cmd` on the
 * same line, or the last `export NAME=...` before it.
 */
function shellValue(text: string, index: number, name: string): string | undefined {
  const pattern = new RegExp(
    `(?:^|[\\s;&|(])(export\\s+)?${name}=("[^"]*"|'[^']*'|[^\\s;&|]*)([^\\n]*)`,
    'gm',
  );
  let value: string | undefined;
  for (const match of text.matchAll(pattern)) {
    if (match.index >= index) break;
    const inline = /^\s+[^\s;&|#]/.test(match[3] ?? '');
    const start = match.index + match[0].indexOf(`${name}=`);
    const sameLine = !text.slice(start, index).includes('\n');
    if (inline ? sameLine : match[1] !== undefined) value = match[2];
  }
  return value;
}

// ---------------------------------------------------------------------------
// Q114 (amends D7, D9): the release deploys the collector image too.
// ---------------------------------------------------------------------------
//
// The release role is assigned on `tayzu-otel-collector`, and the collector app runs
// the image of `config/otel-collector/Dockerfile`. Red phase: the release builds and
// updates the API and sidecar images only. The rule: the push step that builds the
// two other images also builds and pushes `<registry>/tayzu-otel-collector:<commit>`
// and captures its digest through `RepoDigests` (Q116 moved this part to the images
// job, and the release takes the digest from its output); the release generates the collector's
// YAML with `az containerapp show --name tayzu-otel-collector --output yaml > <file>`,
// sets the `otel-collector` container to `<registry>/tayzu-otel-collector@<digest>`
// with `yq`, strips from it every field it strips from the API's YAML (secrets and the
// read-only fields), and updates the app exactly once with `--yaml`, before the API.

const COLLECTOR_APP = 'tayzu-otel-collector';
const COLLECTOR_CONTAINER = 'otel-collector';
const COLLECTOR_DOCKERFILE = /(?:^|\/)config\/otel-collector\/Dockerfile$/;
const SECRETS_PATH = '.properties.configuration.secrets';

/** A shell path with its quotes removed, normalized like `shellNorm`. */
function pathNorm(value: string): string {
  return shellNorm(value.replace(/["']/g, ''));
}

/** Whether the shell glob `pattern` (`*` within one path segment) names `file`. */
function globCovers(pattern: string, file: string): boolean {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
  return new RegExp(`^${source}$`).test(file);
}

interface Strip {
  paths: string[];
  file: string;
  position: number;
}

/** Every `yq -i '... del(<path>) ...' <file>` of the job, the loop variable of `<file>` expanded. */
function strips(job: YamlNode): Strip[] {
  const found: Strip[] = [];
  stepsOf(job).forEach((step, stepIndex) => {
    const text = joined(runOf(step));
    for (const match of text.matchAll(
      /\byq\s+(?:-i|--inplace)\s+'([^']*)'\s+("[^"]*"|'[^']*'|[^\s;|&]+)/g,
    )) {
      const paths = [...(match[1] ?? '').matchAll(/\bdel\(\s*([^)]+?)\s*\)/g)].map(
        (m) => m[1] ?? '',
      );
      if (paths.length === 0) continue;
      for (const file of expandLoop(text, match.index, unquote(match[2] ?? ''))) {
        found.push({ paths, file: pathNorm(file), position: stepIndex * 1_000_000 + match.index });
      }
    }
  });
  return found;
}

/** The paths deleted from `file` after `after` and before `before`. */
function strippedFrom(all: Strip[], file: string, after: number, before: number): Set<string> {
  return new Set(
    all
      .filter((s) => s.position > after && s.position < before && globCovers(s.file, file))
      .flatMap((s) => s.paths),
  );
}

interface Show {
  names: string[];
  output: string | undefined;
  file: string;
  position: number;
}

/** Every `az containerapp show ... > <file>` of the job. */
function shows(job: YamlNode): Show[] {
  const found: Show[] = [];
  stepsOf(job).forEach((step, stepIndex) => {
    const text = joined(runOf(step));
    for (const match of text.matchAll(
      /\baz\s+containerapp\s+show\b([^\n;|&>]*)>\s*("[^"]*"|'[^']*'|[^\s;|&]+)/g,
    )) {
      const args = match[1] ?? '';
      found.push({
        names: resolveNames(text, match.index, argValue(args, ['--name', '-n'])),
        output: argValue(args, ['--output', '-o']),
        file: pathNorm(unquote(match[2] ?? '')),
        position: stepIndex * 1_000_000 + match.index,
      });
    }
  });
  return found;
}

function collectorReleaseViolations(text: string): string[] {
  const root = parseYaml(text);
  const release = releaseJob(root);
  if (typeof release === 'string') return [release];
  const violations: string[] = [];

  // Q116: the image is built, pushed and read from RepoDigests by the images job
  // (imagesBuildViolations, imagesOutputViolations); the release deploys its output.
  const image = imagesReading(root).images.get('collector');
  if (image === undefined) return [`the ${IMAGES_JOB} job pushes no collector image`];
  const repo = image.repo;

  // The YAML: shown, given the image by digest, stripped, then used once before the API.
  const calls = azCalls(release).filter((c) => c.kind === 'update');
  const targets = calls.flatMap((c) =>
    c.targets.filter((t) => t.name === COLLECTOR_APP).map((t) => ({ call: c, file: t.file })),
  );
  if (targets.length !== 1) {
    violations.push(`${COLLECTOR_APP} is updated ${String(targets.length)} times, not once`);
  }
  for (const job of jobsOf(root)) {
    for (const step of stepsOf(job)) {
      for (const command of joined(runOf(step)).matchAll(/\baz\s+containerapp\b[^\n;|&]*/g)) {
        if (command[0].includes(COLLECTOR_APP) && /\s(?:--image|-i)(?:=|\s|$)/.test(command[0])) {
          violations.push(`job ${jobName(job)} updates ${COLLECTOR_APP} with --image`);
        }
      }
    }
  }
  const target = targets[0];
  if (target === undefined) return violations;
  if (target.file === undefined) {
    violations.push(`the update of ${COLLECTOR_APP} does not use --yaml`);
    return violations;
  }
  const file = pathNorm(target.file);
  const update = target.call.position;
  const api = calls.find((c) => c.names.includes(API_APP));
  if (api !== undefined && api.position <= update) {
    violations.push(`${API_APP} is updated before ${COLLECTOR_APP}, which it sends telemetry to`);
  }

  const shown = shows(release).filter((s) => s.file === file && s.position < update);
  const show = shown[shown.length - 1];
  if (show === undefined || !show.names.includes(COLLECTOR_APP) || show.output !== 'yaml') {
    violations.push(
      `${file} is not written by az containerapp show --name ${COLLECTOR_APP} --output yaml`,
    );
  }
  const from = show?.position ?? -1;

  const settings = imageSettings(root, release).filter(
    (s) => pathNorm(s.file) === file && s.position > from && s.position < update,
  );
  const own = settings.filter((s) => s.container === COLLECTOR_CONTAINER);
  if (own.length === 0) {
    violations.push(
      `${COLLECTOR_APP} is not given an image for its ${COLLECTOR_CONTAINER} container`,
    );
  }
  for (const s of settings.filter((x) => x.container !== COLLECTOR_CONTAINER)) {
    violations.push(`${COLLECTOR_APP}'s YAML sets the image of a ${s.container} container`);
  }
  for (const s of own) {
    const ref = DIGEST_REF.exec(s.ref ?? '');
    if (ref === null) {
      violations.push(`the collector image is ${String(s.ref)}, not <registry>/<repo>@<digest>`);
      continue;
    }
    if (shellNorm(ref[1] ?? '') !== repo) {
      violations.push(`the collector image is from ${shellNorm(ref[1] ?? '')}, not ${repo}`);
    }
    const output = digestOutput(root, release, s.stepIndex, ref);
    if (image.output === undefined || output !== image.output) {
      violations.push(
        `the collector digest is ${output === undefined ? 'no images job output' : `needs.${IMAGES_JOB}.outputs.${output}`}, not the images job's collector output`,
      );
    }
  }

  const all = strips(release);
  const apiFile = api?.targets.find((t) => t.name === API_APP)?.file;
  const apiShow =
    apiFile === undefined
      ? undefined
      : shows(release)
          .filter((s) => s.file === pathNorm(apiFile) && s.position < (api?.position ?? 0))
          .pop();
  const required = new Set([SECRETS_PATH]);
  if (api !== undefined && apiFile !== undefined) {
    for (const path of strippedFrom(
      all,
      pathNorm(apiFile),
      apiShow?.position ?? -1,
      api.position,
    )) {
      required.add(path);
    }
  }
  const stripped = strippedFrom(all, file, from, update);
  const missing = [...required].filter((path) => !stripped.has(path)).sort();
  if (missing.length > 0) {
    violations.push(
      `${COLLECTOR_APP}'s YAML keeps ${missing.join(', ')}, which the update must not send`,
    );
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Q116 (amends D5, D9, Q46): the images job, the plan's images, a release that builds nothing.
// ---------------------------------------------------------------------------
//
// The apps and jobs are created by the apply once `workload_secrets_ready` is on, and their
// module preconditions require an image, so the images exist before the plan: a dispatch
// starts with the images job, and the plan creates the workloads with its digests. The
// build, push and RepoDigests assertions of 9.5 and Q114 moved here from the release job.

type ImageKindName = 'app' | 'sidecar' | 'collector';

interface ImageKind {
  kind: ImageKindName;
  label: string;
  dockerfile: RegExp;
  /** The root variable the plan supplies (`infra-root-images.test.ts`). */
  variable: string;
  /** The workloads that run this image, where the plan reads the running one. */
  runners: () => string[];
}

const IMAGE_KINDS: readonly ImageKind[] = [
  {
    kind: 'app',
    label: 'application',
    dockerfile: /^(?:\.\/)?Dockerfile$/,
    variable: 'application_image',
    runners: () => [API_APP, ...JOBS.map((j) => j.name)],
  },
  {
    kind: 'sidecar',
    label: 'sidecar',
    dockerfile: /(?:^|\/)config\/cerbos\/Dockerfile$/,
    variable: 'cerbos_image',
    runners: () => [API_APP, ...JOBS.filter((j) => j.sidecar).map((j) => j.name)],
  },
  {
    kind: 'collector',
    label: 'collector',
    dockerfile: COLLECTOR_DOCKERFILE,
    variable: 'otel_collector_image',
    runners: () => [COLLECTOR_APP],
  },
];

/** One image as the images job builds it. */
interface PushedImage {
  stepIndex: number;
  /** `<registry>/<repo>` of the commit tag, normalized. */
  repo: string;
  /** The registry part of the tag, resolved through `env:` when it is a variable. */
  registry: string;
  /** The repository name: the tag's last path segment, without the tag. */
  name: string;
  /** The images job output that carries the digest read from RepoDigests. */
  output: string | undefined;
}

interface ImagesReading {
  job: YamlNode | undefined;
  images: Map<ImageKindName, PushedImage>;
  build: string[];
  output: string[];
}

const QUOTED_OR_WORD = `("[^"]*"|'[^']*'|[^\\s"';|&]+)`;

/** Every `-t`/`--tag` value of each `docker build` of a step, by the build's offset. */
function buildTags(text: string, index: number): string[] {
  const args = /\bdocker\s+(?:buildx\s+)?build\b([^\n;|&]*)/.exec(text.slice(index))?.[1] ?? '';
  return [
    ...args.matchAll(new RegExp(`(?:^|\\s)(?:-t|--tag)(?:=|\\s+)${QUOTED_OR_WORD}`, 'g')),
  ].map((m) => shellNorm(unquote(m[1] ?? '')));
}

function imagesReading(root: YamlNode): ImagesReading {
  const found = imagesJob(root);
  const reading: ImagesReading = { job: undefined, images: new Map(), build: [], output: [] };
  if (typeof found === 'string') {
    reading.build.push(found);
    reading.output.push(found);
    return reading;
  }
  const job = found;
  reading.job = job;
  const steps = stepsOf(job);
  const builds = dockerBuilds(job);
  const all = steps.map((step) => joined(runOf(step))).join('\n');
  const pushes = [...all.matchAll(new RegExp(`\\bdocker\\s+push\\s+${QUOTED_OR_WORD}`, 'g'))].map(
    (m) => shellNorm(unquote(m[1] ?? '')),
  );
  const retags = [
    ...all.matchAll(
      new RegExp(`\\bdocker\\s+(?:image\\s+)?tag\\s+${QUOTED_OR_WORD}\\s+${QUOTED_OR_WORD}`, 'g'),
    ),
  ].map((m) => ({ from: shellNorm(unquote(m[1] ?? '')), to: shellNorm(unquote(m[2] ?? '')) }));
  const outputs = child(job, 'outputs')?.children ?? [];

  for (const kind of IMAGE_KINDS) {
    const matching = builds.filter((b) => kind.dockerfile.test(b.file));
    if (matching.length !== 1) {
      reading.build.push(
        `the ${IMAGES_JOB} job builds the ${kind.label} image ${String(matching.length)} times, not once`,
      );
      continue;
    }
    const build = matching[0] as DockerBuild;
    const stepIndex = Math.floor(build.position / 1_000_000);
    const step = steps[stepIndex] as YamlNode;
    const text = joined(runOf(step));
    const tag = shellNorm(build.tag);
    if (!COMMIT_SHA.test(build.tag)) {
      reading.build.push(
        `the image ${build.file} is not tagged with the commit SHA (${build.tag})`,
      );
    }
    if (!build.push && !pushes.includes(tag)) {
      reading.build.push(`the image ${build.file} is not pushed`);
    }
    const repoRaw = build.tag.replace(/:[^/:]*$/, '');
    const repo = shellNorm(repoRaw);
    const slash = repoRaw.lastIndexOf('/');
    const name = repoRaw.slice(slash + 1);
    const registryRaw = slash < 0 ? '' : repoRaw.slice(0, slash);
    const registryVariable = /^\$\{?(\w+)\}?$/.exec(registryRaw);
    const registry = squash(
      registryVariable === null
        ? registryRaw
        : (envValue(root, job, step, registryVariable[1] ?? '') ?? registryRaw),
    );

    // Also tagged master, and that tag pushed (Q116).
    const master = `${repo}:master`;
    const tags = buildTags(text, build.position % 1_000_000);
    const masterTagged =
      tags.includes(master) || retags.some((r) => r.from === tag && r.to === master);
    if (!masterTagged) {
      reading.build.push(`the ${kind.label} image is not also tagged ${name}:master`);
    } else if (!(build.push && tags.includes(master)) && !pushes.includes(master)) {
      reading.build.push(`the ${kind.label} image's master tag is not pushed`);
    }

    // The digest: read from RepoDigests of the commit tag, exposed as a job output. Q117 F2
    // moves the push after the login, so the read sits in the build's step or a later one.
    let inspectedAny = false;
    let output: string | undefined;
    for (const later of steps.slice(stepIndex)) {
      const laterText = joined(runOf(later));
      const inspected = [
        ...laterText.matchAll(/(\w+)="?\$\(\s*docker\s+(?:image\s+)?inspect\b([^\n]*)\)/g),
      ]
        .filter((m) => /\bRepoDigests\b/.test(m[2] ?? '') && (m[2] ?? '').includes(build.tag))
        .map((m) => m[1] ?? '');
      if (inspected.length > 0) inspectedAny = true;
      const id = child(later, 'id')?.value;
      for (const variable of inspected) {
        const writes = laterText.matchAll(
          new RegExp(
            `\\b(\\w+)=\\$\\{${variable}##?\\*@\\}["']?\\s*>>\\s*"?\\$\\{?GITHUB_OUTPUT\\}?"?`,
            'g',
          ),
        );
        for (const write of writes) {
          const entry = outputs.find(
            (o) =>
              id !== undefined &&
              squash(o.value) === `\${{ steps.${id}.outputs.${write[1] ?? ''} }}`,
          );
          if (entry !== undefined) output = String(entry.key);
        }
      }
    }
    if (!inspectedAny) {
      reading.output.push(
        `the ${IMAGES_JOB} job does not read the ${kind.label} digest from RepoDigests`,
      );
    }
    if (inspectedAny && output === undefined) {
      reading.output.push(
        `the ${IMAGES_JOB} job exposes no job output with the ${kind.label} digest from RepoDigests`,
      );
    }
    reading.images.set(kind.kind, { stepIndex, repo, registry, name, output });
  }

  // Q114, moved: the collector is built in the step that builds the other images.
  const app = reading.images.get('app');
  const collector = reading.images.get('collector');
  if (app !== undefined && collector !== undefined && app.stepIndex !== collector.stepIndex) {
    reading.build.push('the collector image is not built in the step that builds the other images');
  }
  if (collector !== undefined && collector.name !== COLLECTOR_APP) {
    reading.build.push(
      `the collector image is pushed to ${collector.name}, not <registry>/${COLLECTOR_APP}:<commit>`,
    );
  }
  const names = [...reading.images.values()].map((i) => i.output).filter((o) => o !== undefined);
  if (new Set(names).size !== names.length) {
    reading.output.push('two images share one job output');
  }
  return reading;
}

// ---------------------------------------------------------------------------
// Q117 F2 and F3: build before any credential, and only after CI's image job passed.
// ---------------------------------------------------------------------------

/** A login that puts an Azure or registry credential on the runner, inside `run:`. */
const RUN_LOGIN = /\baz\s+(?:acr\s+)?login\b|\bdocker\s+login\b/;

/**
 * F2: every `docker build` of the images job runs before its `azure/login` and before any
 * `az acr login` (or other login), and every tag, push and RepoDigests read runs after them,
 * with exactly one `azure/login`, as the release identity (Q116).
 */
function imagesLoginOrderViolations(text: string): string[] {
  const root = parseYaml(text);
  const images = imagesJob(root);
  if (typeof images === 'string') return [images];
  const violations: string[] = [];
  const steps = stepsOf(images);
  const azureLogins = steps.flatMap((step, index) =>
    actionOf(step) === 'azure/login' ? [index * 1_000_000] : [],
  );
  if (azureLogins.length !== 1) {
    violations.push(`the ${IMAGES_JOB} job has ${String(azureLogins.length)} azure/login steps`);
  }
  const release = releaseJob(root);
  const releaseLogin =
    typeof release === 'string'
      ? undefined
      : stepsOf(release).find((step) => actionOf(step) === 'azure/login');
  const imagesLogin = steps.find((step) => actionOf(step) === 'azure/login');
  if (
    imagesLogin !== undefined &&
    (releaseLogin === undefined ||
      !VARS_REF.test(withOf(imagesLogin, 'client-id')) ||
      squash(withOf(releaseLogin, 'client-id')) !== squash(withOf(imagesLogin, 'client-id')))
  ) {
    violations.push(`the ${IMAGES_JOB} job does not log in as the release identity`);
  }
  const logins = [...azureLogins, ...positionsOf(images, RUN_LOGIN)];
  if (logins.length === 0) return violations;
  const firstLogin = Math.min(...logins);
  const lastLogin = Math.max(...logins);
  for (const build of dockerBuilds(images)) {
    if (build.position > firstLogin) {
      violations.push(`the ${IMAGES_JOB} job builds ${build.file} after a login`);
    }
    if (build.push) {
      violations.push(`the ${IMAGES_JOB} job pushes ${build.file} from docker build`);
    }
  }
  for (const [pattern, what] of [
    [/\bdocker\s+push\b/, 'docker push'],
    [/\bdocker\s+(?:image\s+)?tag\b/, 'docker tag'],
    [/\bRepoDigests\b/, 'the RepoDigests read'],
  ] as const) {
    if (positionsOf(images, pattern).some((position) => position < lastLogin)) {
      violations.push(`the ${IMAGES_JOB} job runs ${what} before a login`);
    }
  }
  return [...new Set(violations)];
}

const CI_WORKFLOW_PATH = fileURLToPath(new URL('.github/workflows/ci.yml', REPO_ROOT));

/** The `name:` of a CI job, which is its check run name (Q117 F3, 049 D2). */
function ciCheckName(key: string): string {
  const job = jobsOf(parseYaml(readFileSync(CI_WORKFLOW_PATH, 'utf8'))).find(
    (j) => jobName(j) === key,
  );
  return unquote(child(job, 'name')?.value ?? '');
}

const CHECK_RUNS_CALL =
  /\bgh\s+api\b[^\n]*\brepos\/(?:\$\{?GITHUB_REPOSITORY\}?|\$\{\{\s*github\.repository\s*\}\})\/commits\/(?:\$\{?GITHUB_SHA\}?|\$\{\{\s*github\.sha\s*\}\})\/check-runs\b/;
const GITHUB_TOKEN_REF = /^\$\{\{ (?:github\.token|secrets\.GITHUB_TOKEN) \}\}$/;
const SECRET_IN_RUN = /\btoken\b|\bsecrets\b|\bgithub\s*\.\s*event\b|\binputs\b/i;
const SUCCESS_COMPARED = /(?:==?|!=)\s*["']?success["']?(?![\w-])|["']success["']\s*(?:==?|!=)/;

/**
 * An inline step of `job` reads the check runs of `$GITHUB_SHA` through `gh api` and fails
 * unless the one named exactly as CI's `ciJob` concluded `success`; `GH_TOKEN` comes through
 * `env:`, the job has `checks: read`, and nothing swallows the failure. `index` is the step's,
 * or -1. The caller checks the step's place and its `if:`.
 */
function ciCheckReading(
  root: YamlNode,
  job: YamlNode,
  ciJob: string,
): { violations: string[]; index: number } {
  const violations: string[] = [];
  const permissions = child(job, 'permissions');
  for (const [scope, value] of [
    ['contents', 'read'],
    ['checks', 'read'],
    ['id-token', 'write'],
  ] as const) {
    if (child(permissions, scope)?.value !== value) {
      violations.push(`the ${jobName(job)} job has no ${scope}: ${value}`);
    }
  }
  const steps = stepsOf(job);
  const index = steps.findIndex((step) => CHECK_RUNS_CALL.test(joined(runOf(step))));
  const step = steps[index];
  if (step === undefined) {
    violations.push(`the ${jobName(job)} job reads no check runs of $GITHUB_SHA through gh api`);
    return { violations, index: -1 };
  }
  const run = joined(runOf(step));
  if (usesOf(step) !== '') violations.push('the CI check step is not an inline run: step');
  if (REPOSITORY_CODE.some((pattern) => pattern.test(run))) {
    violations.push('the CI check step runs repository code');
  }
  const expected = ciCheckName(ciJob);
  const names = [
    ...run.matchAll(/\.name\s*==\s*(?:"([^"]*)"|'([^']*)'|(?:\$ENV\.|env\.)(\w+))/g),
  ].map((m) => m[1] ?? m[2] ?? unquote(envValue(root, job, step, m[3] ?? '') ?? ''));
  if (names.length === 0) {
    violations.push('the CI check step selects no check run by exact name');
  } else if (expected === '' || names.some((name) => name !== expected)) {
    violations.push(
      `the CI check step checks ${names.map((n) => `"${n}"`).join(', ')}, not CI's ${ciJob} job "${expected}"`,
    );
  }
  if (!SUCCESS_COMPARED.test(run)) {
    violations.push('the CI check step does not require the conclusion success');
  }
  if (!/\bexit\s+[1-9]/.test(run) && !/^\s*(?:test|\[\[?)\s[^\n]*\bsuccess\b/m.test(run)) {
    violations.push('the CI check step has no failing exit');
  }
  if (/\|\|\s*(?:true|:)(?=\s|;|$)/m.test(run)) {
    violations.push('the CI check step swallows a failure');
  }
  if (child(step, 'continue-on-error') !== undefined) {
    violations.push('the CI check step has continue-on-error');
  }
  const token = envValue(root, job, step, 'GH_TOKEN');
  if (token === undefined || !GITHUB_TOKEN_REF.test(squash(token))) {
    violations.push('the CI check step takes no GH_TOKEN from github.token through env:');
  }
  for (const expression of runOf(step).match(/\$\{\{[\s\S]*?\}\}/g) ?? []) {
    if (SECRET_IN_RUN.test(expression)) {
      violations.push(`the CI check step interpolates ${expression} inside run:`);
    }
  }
  return { violations, index };
}

/** F3: the images job requires CI's `image` job, in a step with no `if:`, before it builds. */
function imagesCiCheckViolations(text: string): string[] {
  const root = parseYaml(text);
  const images = imagesJob(root);
  if (typeof images === 'string') return [images];
  const { violations, index } = ciCheckReading(root, images, 'image');
  const step = stepsOf(images)[index];
  if (step === undefined) return violations;
  const builds = dockerBuilds(images).map((b) => Math.floor(b.position / 1_000_000));
  if (builds.length > 0 && index >= Math.min(...builds)) {
    violations.push('the CI check step does not run before the first docker build');
  }
  if (child(step, 'if') !== undefined) violations.push('the CI check step has an if:');
  return violations;
}

const NEEDS_IMAGES_OUTPUT = /^\$\{\{ needs\.images\.outputs\.(\w+) \}\}$/;

/**
 * The images job output a shell value resolves to: a direct
 * `${{ needs.images.outputs.<o> }}`, or a variable set to that by an `env:` entry the step sees
 * or by an earlier step's write to `$GITHUB_ENV`.
 */
function needsOutput(
  root: YamlNode,
  job: YamlNode,
  stepIndex: number,
  token: string,
): string | undefined {
  const direct = NEEDS_IMAGES_OUTPUT.exec(squash(token));
  if (direct !== null) return direct[1];
  const variable = /^\$\{?(\w+)\}?$/.exec(token.trim())?.[1];
  if (variable === undefined) return undefined;
  const steps = stepsOf(job);
  const fromEnv = envValue(root, job, steps[stepIndex], variable);
  if (fromEnv !== undefined) return NEEDS_IMAGES_OUTPUT.exec(squash(fromEnv))?.[1];
  for (const step of steps.slice(0, stepIndex)) {
    const write = new RegExp(
      `\\b${variable}=([^\\n]*?)["']?\\s*>>\\s*"?\\$\\{?GITHUB_ENV\\}?"?`,
    ).exec(joined(runOf(step)));
    if (write !== null) return NEEDS_IMAGES_OUTPUT.exec(squash(write[1] ?? ''))?.[1];
  }
  return undefined;
}

/** The images job output a `DIGEST_REF` match takes its digest from, if any. */
function digestOutput(
  root: YamlNode,
  job: YamlNode,
  stepIndex: number,
  ref: RegExpExecArray,
): string | undefined {
  if (ref[5] !== undefined) return ref[5];
  if (ref[2] !== undefined) return needsOutput(root, job, stepIndex, `$${ref[2]}`);
  return undefined;
}

function imagesJobViolations(text: string): string[] {
  const root = parseYaml(text);
  const images = imagesJob(root);
  if (typeof images === 'string') return [images];
  const violations: string[] = [];
  if (!environmentName(images).startsWith('release-')) {
    violations.push(
      `the ${IMAGES_JOB} job runs in ${environmentName(images) || 'no environment'}, not release-<env>`,
    );
  }
  const release = releaseJob(root);
  if (typeof release === 'string') violations.push(release);
  else if (suffixOf(images, 'release-') !== suffixOf(release, 'release-')) {
    violations.push(`the ${IMAGES_JOB} job's environment is not the release job's`);
  }
  const condition = jobCondition(images);
  for (const [term, what] of [
    [DISPATCH, 'a dispatch'],
    [MASTER, 'refs/heads/master'],
    [ENABLED, "vars.TAYZU_DEPLOY_ENABLED == 'true'"],
  ] as const) {
    if (!requiresTerm(condition, term)) {
      violations.push(`the ${IMAGES_JOB} job does not run only on ${what}`);
    }
  }
  if (child(child(images, 'permissions'), 'id-token')?.value !== 'write') {
    violations.push(`the ${IMAGES_JOB} job has no id-token: write`);
  }
  const logins = stepsOf(images).filter((step) => actionOf(step) === 'azure/login');
  if (logins.length !== 1) {
    violations.push(`the ${IMAGES_JOB} job has ${String(logins.length)} azure/login steps`);
  } else {
    const clientId = withOf(logins[0] as YamlNode, 'client-id');
    const releaseLogin =
      typeof release === 'string'
        ? undefined
        : stepsOf(release).find((step) => actionOf(step) === 'azure/login');
    if (!VARS_REF.test(clientId)) {
      violations.push(`the ${IMAGES_JOB} job's client id is \`${clientId}\``);
    } else if (
      releaseLogin === undefined ||
      squash(withOf(releaseLogin, 'client-id')) !== squash(clientId)
    ) {
      violations.push(`the ${IMAGES_JOB} job does not log in as the release identity`);
    }
  }
  return violations;
}

function imagesBuildViolations(text: string): string[] {
  return imagesReading(parseYaml(text)).build;
}

function imagesOutputViolations(text: string): string[] {
  const reading = imagesReading(parseYaml(text));
  const violations = [...reading.output];
  const outputs = reading.job === undefined ? [] : (child(reading.job, 'outputs')?.children ?? []);
  if (reading.job !== undefined && outputs.length !== IMAGE_KINDS.length) {
    violations.push(
      `the ${IMAGES_JOB} job exposes ${String(outputs.length)} outputs, not ${String(IMAGE_KINDS.length)}`,
    );
  }
  return violations;
}

/** A write of `TF_VAR_<variable>=<value>` to `$GITHUB_ENV`, with its offset in the step. */
function tfVarWrites(text: string, variable: string): { value: string; index: number }[] {
  return [
    ...text.matchAll(
      new RegExp(`\\bTF_VAR_${variable}=([^\\n]*?)["']?\\s*>>\\s*"?\\$\\{?GITHUB_ENV\\}?"?`, 'g'),
    ),
  ].map((m) => ({ value: unquote(m[1] ?? ''), index: m.index }));
}

/** True when the shell text at `index` runs only under a condition (`if ... fi` or `&&`). */
function guarded(text: string, index: number): boolean {
  const before = text.slice(0, index);
  const lineStart = before.lastIndexOf('\n') + 1;
  if (/&&/.test(before.slice(lineStart))) return true;
  const opened = (before.match(/(?:^|[\s;])if\s/g) ?? []).length;
  const closed = (before.match(/(?:^|[\s;])fi\b/g) ?? []).length;
  return opened > closed;
}

function stepOnDispatch(step: YamlNode): boolean {
  const condition = child(step, 'if');
  return condition !== undefined && requiresTerm(normalizeExpression(condition.value), DISPATCH);
}

const PULL_REQUEST =
  /(?:github\.event_name == 'pull_request'|'pull_request' == github\.event_name)/;

function stepOnPullRequest(step: YamlNode): boolean {
  const condition = child(step, 'if');
  if (condition === undefined) return true;
  const value = normalizeExpression(condition.value);
  return !requiresTerm(value, DISPATCH) && (PULL_REQUEST.test(value) || !DISPATCH.test(value));
}

/** The resolved registry of a `$VAR`, `${VAR}` or `${{ vars.X }}` registry part. */
function registryOf(root: YamlNode, job: YamlNode, step: YamlNode, raw: string): string {
  const variable = /^\$\{?(\w+)\}?$/.exec(raw);
  return squash(variable === null ? raw : (envValue(root, job, step, variable[1] ?? '') ?? raw));
}

function planDispatchImagesViolations(text: string): string[] {
  const root = parseYaml(text);
  const plan = single(root, 'plan-');
  if (typeof plan === 'string') return [plan];
  const violations: string[] = [];
  if (!listOf(child(plan, 'needs')).includes(IMAGES_JOB)) {
    violations.push(`the plan job does not need the ${IMAGES_JOB} job`);
  }
  const condition = jobCondition(plan);
  if (
    !/\b(?:always|cancelled)\(\)/.test(condition) ||
    !/\bneeds\.images\.result\b/.test(condition)
  ) {
    violations.push(
      `the plan job is skipped when the ${IMAGES_JOB} job is (a pull request): its if: has no status function over needs.images.result`,
    );
  }
  const reading = imagesReading(root);
  const steps = stepsOf(plan);
  const { step: planStep } = readPlan(plan);
  const planIndex = planStep === undefined ? steps.length : steps.indexOf(planStep);
  for (const entry of [root, plan, ...steps].flatMap(
    (scope) => child(scope, 'env')?.children ?? [],
  )) {
    const variable = IMAGE_KINDS.find((k) => String(entry.key) === `TF_VAR_${k.variable}`);
    if (variable !== undefined) {
      violations.push(
        `TF_VAR_${variable.variable} is an env: entry, set (empty or broken) even when no image resolves`,
      );
    }
  }
  for (const kind of IMAGE_KINDS) {
    const image = reading.images.get(kind.kind);
    if (image?.output === undefined) {
      violations.push(`the ${IMAGES_JOB} job exposes no ${kind.label} digest to plan with`);
      continue;
    }
    let found = false;
    for (const [index, step] of steps.entries()) {
      const run = joined(runOf(step));
      for (const write of tfVarWrites(run, kind.variable)) {
        const parts = /^(.+)\/([a-z0-9-]+)@(?:sha256:)?(.+)$/.exec(write.value);
        if (parts === null) continue;
        if (needsOutput(root, plan, index, parts[3] ?? '') !== image.output) continue;
        if (index >= planIndex) {
          violations.push(`TF_VAR_${kind.variable} is written after tofu plan`);
        }
        if (registryOf(root, plan, step, parts[1] ?? '') !== image.registry) {
          violations.push(`TF_VAR_${kind.variable} names another registry than the pushed image`);
        }
        if (parts[2] !== image.name) {
          violations.push(`TF_VAR_${kind.variable} names ${parts[2] ?? ''}, not ${image.name}`);
        }
        if (!stepOnDispatch(step) && !guarded(run, write.index)) {
          violations.push(
            `TF_VAR_${kind.variable} is written from needs.${IMAGES_JOB}.outputs on a pull request too`,
          );
        }
        found = true;
      }
    }
    if (!found) {
      violations.push(
        `the plan does not write TF_VAR_${kind.variable} as <registry>/${image.name}@<needs.${IMAGES_JOB}.outputs.${image.output}>`,
      );
    }
  }
  return [...new Set(violations)];
}

function planPullRequestImagesViolations(text: string): string[] {
  const root = parseYaml(text);
  const plan = single(root, 'plan-');
  if (typeof plan === 'string') return [plan];
  const violations: string[] = [];
  const reading = imagesReading(root);
  const steps = stepsOf(plan);
  const { step: planStep } = readPlan(plan);
  const planIndex = planStep === undefined ? steps.length : steps.indexOf(planStep);
  const before = steps
    .map((step, index) => ({ step, index, run: joined(runOf(step)) }))
    .filter(({ step, index }) => index < planIndex && stepOnPullRequest(step));

  const shown = before.flatMap(({ run }) =>
    [...run.matchAll(/\baz\s+containerapp\s+(?:job\s+)?show\b([^\n;]*)/g)]
      .filter((m) => /\bimage\b/.test(m[1] ?? ''))
      .flatMap((m) => resolveNames(run, m.index, argValue(m[1] ?? '', ['--name', '-n']))),
  );
  const masters = before.flatMap(({ run }) =>
    [
      ...run.matchAll(/\baz\s+acr\s+(?:manifest\s+show-metadata|repository\s+show)\b[^\n;]*/g),
    ].flatMap((m) => expandLoop(run, m.index, m[0])),
  );

  for (const kind of IMAGE_KINDS) {
    const image = reading.images.get(kind.kind);
    if (image === undefined) {
      violations.push(`the ${IMAGES_JOB} job pushes no ${kind.label} image`);
      continue;
    }
    const runners = kind.runners();
    if (!shown.some((name) => runners.includes(name))) {
      violations.push(
        `the plan does not read the running ${kind.label} image with az containerapp [job] show (${runners.join(', ')})`,
      );
    }
    const tag = new RegExp(`(?:^|[\\s"'/=])${image.name}:master(?=$|[\\s"'])`);
    if (!masters.some((command) => tag.test(command))) {
      violations.push(
        `the plan does not fall back to the digest of ${image.name}:master in the registry`,
      );
    }
    const writes = before.flatMap(({ step, index, run }) =>
      tfVarWrites(run, kind.variable)
        .filter((w) => {
          const parts = /^(.+)\/([a-z0-9-]+)@(?:sha256:)?(.+)$/.exec(w.value);
          return parts === null || needsOutput(root, plan, index, parts[3] ?? '') === undefined;
        })
        .map((w) => ({ step, run, write: w })),
    );
    if (writes.length === 0) {
      violations.push(`a pull request never writes TF_VAR_${kind.variable} before tofu plan`);
    }
    for (const { run, write } of writes) {
      if (!guarded(run, write.index)) {
        violations.push(
          `TF_VAR_${kind.variable} is written unconditionally, so an unresolved image is not left unset`,
        );
      }
    }
  }
  return [...new Set(violations)];
}

const BUILD_OR_PUSH = /\bdocker\s+(?:buildx\s+)?(?:build|push)\b/;

function releaseFromImagesViolations(text: string): string[] {
  const root = parseYaml(text);
  const release = releaseJob(root);
  if (typeof release === 'string') return [release];
  const violations: string[] = [];
  if (!listOf(child(release, 'needs')).includes(IMAGES_JOB)) {
    violations.push(`the release job does not need the ${IMAGES_JOB} job`);
  }
  for (const step of stepsOf(release)) {
    if (BUILD_OR_PUSH.test(joined(runOf(step)))) {
      violations.push('the release job builds or pushes an image');
    }
    if (/^docker\/build-push-action$/i.test(actionOf(step))) {
      violations.push(`the release job builds an image with ${usesOf(step)}`);
    }
  }
  return [...new Set(violations)];
}

// ---------------------------------------------------------------------------
// Q118 (security review of Q109, Q116): the plan runs from master only on a dispatch.
// ---------------------------------------------------------------------------

interface RunContext {
  event: string;
  ref: string;
}

const EVENT_OR_REF =
  /^(?:github\.(event_name|ref) == '([^']*)'|'([^']*)' == github\.(event_name|ref))$/;

/**
 * The value of a disjunction of `github.event_name` and `github.ref` equality tests in
 * `context`, or undefined when a disjunct is anything else.
 */
function evaluateEventOrRef(expression: string, context: RunContext): boolean | undefined {
  let result = false;
  for (const disjunct of splitTopLevel(unwrap(expression), '||')) {
    const match = EVENT_OR_REF.exec(unwrap(disjunct));
    if (match === null) return undefined;
    const field = match[1] ?? match[4];
    const value = match[2] ?? match[3];
    result ||= (field === 'event_name' ? context.event : context.ref) === value;
  }
  return result;
}

const DISPATCH_FROM_BRANCH: RunContext = { event: 'workflow_dispatch', ref: 'refs/heads/feature' };
const DISPATCH_FROM_MASTER: RunContext = { event: 'workflow_dispatch', ref: 'refs/heads/master' };
const PULL_REQUEST_RUN: RunContext = { event: 'pull_request', ref: 'refs/pull/1/merge' };

const STAYING_TERMS: [label: string, term: RegExp][] = [
  ['always()', /^always\(\)$/],
  ["vars.TAYZU_DEPLOY_ENABLED == 'true'", new RegExp(`^${ENABLED.source}$`)],
  ["needs.images.result != 'failure'", /^needs\.images\.result != 'failure'$/],
  ["needs.images.result != 'cancelled'", /^needs\.images\.result != 'cancelled'$/],
];

function planRefGuardViolations(text: string): string[] {
  const plan = single(parseYaml(text), 'plan-');
  if (typeof plan === 'string') return [plan];
  const condition = jobCondition(plan);
  if (/!(?!=)/.test(condition) || splitTopLevel(condition, '||').length > 1) {
    return [`the plan job's if: is not a conjunction (${condition})`];
  }
  const violations: string[] = [];
  const conjuncts = splitTopLevel(condition, '&&');
  for (const [label, term] of STAYING_TERMS) {
    if (!conjuncts.some((part) => term.test(unwrap(part)))) {
      violations.push(`the plan job's if: no longer requires ${label}`);
    }
  }
  const guard = conjuncts.find(
    (part) =>
      PULL_REQUEST.test(part) &&
      MASTER.test(part) &&
      evaluateEventOrRef(part, DISPATCH_FROM_BRANCH) === false &&
      evaluateEventOrRef(part, DISPATCH_FROM_MASTER) === true &&
      evaluateEventOrRef(part, PULL_REQUEST_RUN) === true,
  );
  if (guard === undefined) {
    violations.push(
      "the plan job's if: has no conjunct (github.event_name == 'pull_request' || github.ref == 'refs/heads/master'): a dispatch from an unmerged branch decrypts its environment's state (Q118)",
    );
  }
  return violations;
}

// ---------------------------------------------------------------------------
// 049 tasks 2.1, 2.2 and 2.4: the scope of a dispatch, the jobs' conditions over
// every result, and the public logs (D2, D3, D7; Q17, Q19).
// ---------------------------------------------------------------------------

type Result = 'success' | 'failure' | 'cancelled' | 'skipped';
type Results = Readonly<Record<string, Result>>;

const RESULTS: readonly Result[] = ['success', 'failure', 'cancelled', 'skipped'];
const SCOPES = ['full', 'infrastructure', 'images'] as const;

interface Run extends RunContext {
  /** `inputs.scope`; empty on a pull request, which has no inputs. */
  scope: string;
  enabled: string;
  cancelled: boolean;
}

function dispatchRun(scope: string): Run {
  return { ...DISPATCH_FROM_MASTER, scope, enabled: 'true', cancelled: false };
}

const PULL_REQUEST_PLAN: Run = {
  ...PULL_REQUEST_RUN,
  scope: '',
  enabled: 'true',
  cancelled: false,
};

interface Scope {
  values: Readonly<Record<string, string>>;
  /** What `success()`, `failure()`, `cancelled()` and `always()` return here. */
  status: Readonly<Record<string, boolean>>;
}

const EXPRESSION_TOKEN = /\s*(?:('(?:[^']|'')*')|(&&|\|\||==|!=|!|\(|\))|([A-Za-z_][\w.-]*))/y;

/**
 * The value of a GitHub `if:` expression made of literals, contexts, status functions, `!`,
 * `==`, `!=`, `&&`, `||` and parentheses; it throws on anything else. As on GitHub, strings
 * compare case-insensitively, and a condition with no status function gets `success() &&`.
 */
function evaluateCondition(expression: string, scope: Scope): boolean {
  const tokens: string[] = [];
  EXPRESSION_TOKEN.lastIndex = 0;
  while (EXPRESSION_TOKEN.lastIndex < expression.length) {
    const at = EXPRESSION_TOKEN.lastIndex;
    const match = EXPRESSION_TOKEN.exec(expression);
    if (match === null) throw new Error(`unsupported expression at: ${expression.slice(at)}`);
    tokens.push(match[0].trim());
  }
  let position = 0;
  const usesStatus = tokens.some((t, i) => /^[a-z]/i.test(t) && tokens[i + 1] === '(');
  const take = (token: string): boolean => {
    if (tokens[position] !== token) return false;
    position += 1;
    return true;
  };
  const expectToken = (token: string): void => {
    if (!take(token)) throw new Error(`expected ${token} in: ${expression}`);
  };
  const primary = (): string | boolean => {
    if (take('!')) return !primary();
    if (take('(')) {
      const value = or();
      expectToken(')');
      return value;
    }
    const token = tokens[position] ?? '';
    position += 1;
    if (token.startsWith("'")) return token.slice(1, -1).replace(/''/g, "'");
    if (token === 'true' || token === 'false') return token === 'true';
    if (take('(')) {
      expectToken(')');
      const value = scope.status[token];
      if (value === undefined) throw new Error(`unsupported function ${token}()`);
      return value;
    }
    const value = scope.values[token];
    if (value === undefined) throw new Error(`unsupported context ${token || '(end)'}`);
    return value;
  };
  const comparison = (): string | boolean => {
    const left = primary();
    const operator = tokens[position];
    if (operator !== '==' && operator !== '!=') return left;
    position += 1;
    const right = primary();
    if (typeof left !== typeof right) throw new Error(`mixed comparison in: ${expression}`);
    const equal = String(left).toLowerCase() === String(right).toLowerCase();
    return operator === '==' ? equal : !equal;
  };
  // Both operands are always parsed, so an unsupported term is never hidden.
  const and = (): string | boolean => {
    let left = comparison();
    while (take('&&')) {
      const right = comparison();
      left = left === false || left === '' ? left : right;
    }
    return left;
  };
  const or = (): string | boolean => {
    let left = and();
    while (take('||')) {
      const right = and();
      left = left === false || left === '' ? right : left;
    }
    return left;
  };
  const value = expression === '' ? true : or();
  if (position !== tokens.length) throw new Error(`trailing text in: ${expression}`);
  const holds = value !== false && value !== '';
  return usesStatus ? holds : holds && scope.status.success === true;
}

function contextValues(job: YamlNode, run: Run, results: Results): Record<string, string> {
  const values: Record<string, string> = {
    'github.event_name': run.event,
    'github.ref': run.ref,
    'vars.TAYZU_DEPLOY_ENABLED': run.enabled,
    'inputs.scope': run.scope,
    'github.event.inputs.scope': run.scope,
  };
  // Only a direct need is in the `needs` context.
  for (const need of listOf(child(job, 'needs'))) {
    values[`needs.${need}.result`] = results[need] ?? '';
  }
  return values;
}

/** Every job before `job` in its `needs` chain, not only the direct ones. */
function ancestorsOf(root: YamlNode, job: YamlNode): Set<string> {
  const found = new Set<string>();
  const pending = [...listOf(child(job, 'needs'))];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    if (found.has(name)) continue;
    found.add(name);
    const next = jobsOf(root).find((j) => jobName(j) === name);
    pending.push(...listOf(child(next, 'needs')));
  }
  return found;
}

/** Whether GitHub starts `job`: a skipped ancestor makes `success()` false. */
function jobRuns(root: YamlNode, job: YamlNode, run: Run, results: Results): boolean {
  const earlier = [...ancestorsOf(root, job)].map((name) => results[name]);
  return evaluateCondition(jobCondition(job), {
    values: contextValues(job, run, results),
    status: {
      always: true,
      cancelled: run.cancelled,
      failure: !run.cancelled && earlier.includes('failure'),
      success: !run.cancelled && earlier.every((result) => result === 'success'),
    },
  });
}

/** Whether a step of a started job runs, given whether every earlier step succeeded. */
function stepRuns(
  job: YamlNode,
  step: YamlNode,
  run: Run,
  results: Results,
  earlierPassed = true,
): boolean {
  return evaluateCondition(normalizeExpression(textOf(child(step, 'if'))), {
    values: contextValues(job, run, results),
    status: { always: true, cancelled: false, failure: !earlierPassed, success: earlierPassed },
  });
}

interface Pipeline {
  root: YamlNode;
  images: YamlNode;
  plan: YamlNode;
  apply: YamlNode;
  release: YamlNode;
}

/** `rule` over the four jobs; a missing job or an unreadable condition is a violation. */
function onPipeline(text: string, rule: (pipeline: Pipeline) => string[]): string[] {
  const root = parseYaml(text);
  const images = imagesJob(root);
  const plan = single(root, 'plan-');
  const apply = single(root, 'deploy-');
  const release = releaseJob(root);
  if (
    typeof images === 'string' ||
    typeof plan === 'string' ||
    typeof apply === 'string' ||
    typeof release === 'string'
  ) {
    return [images, plan, apply, release].filter((v): v is string => typeof v === 'string');
  }
  try {
    return [...new Set(rule({ root, images, plan, apply, release }))];
  } catch (error) {
    return [`a condition cannot be evaluated: ${String(error)}`];
  }
}

/** The jobs that run when every started job succeeds, or ends as `outcomes` says. */
function runPipeline(
  root: YamlNode,
  run: Run,
  outcomes: Results = {},
): { started: string[]; results: Results } {
  const results: Record<string, Result> = {};
  const started: string[] = [];
  const pending = [...jobsOf(root)];
  while (pending.length > 0) {
    const index = pending.findIndex((job) =>
      listOf(child(job, 'needs')).every((need) => results[need] !== undefined),
    );
    const job = pending[index];
    if (job === undefined) throw new Error('a job needs an unknown job, or itself');
    pending.splice(index, 1);
    const runs = jobRuns(root, job, run, results);
    if (runs) started.push(jobName(job));
    results[jobName(job)] = runs ? (outcomes[jobName(job)] ?? 'success') : 'skipped';
  }
  return { started: started.sort(), results };
}

function startedViolations(root: YamlNode, run: Run, expected: YamlNode[], what: string): string[] {
  const { started } = runPipeline(root, run);
  const names = expected.map(jobName).sort();
  return JSON.stringify(started) === JSON.stringify(names)
    ? []
    : [`${what} runs [${started.join(', ')}], not [${names.join(', ')}]`];
}

/** D2: the `scope` choice exists with its default, and only an `if:` reads it. */
function scopeInputViolations(text: string): string[] {
  const root = parseYaml(text);
  const violations: string[] = [];
  const dispatch = child(triggerNode(root), 'workflow_dispatch');
  const scope = child(child(dispatch, 'inputs'), 'scope');
  if (scope === undefined) return ['workflow_dispatch has no scope input'];
  if (child(scope, 'type')?.value !== 'choice') violations.push('scope is not a choice');
  if (child(scope, 'default')?.value !== 'full') violations.push('scope does not default to full');
  const options = listOf(child(scope, 'options'));
  if (JSON.stringify([...options].sort()) !== JSON.stringify([...SCOPES].sort())) {
    violations.push(`scope offers [${options.join(', ')}], not [${SCOPES.join(', ')}]`);
  }
  const reads =
    /\binputs\s*\.\s*scope\b|\binputs\s*\[|\btoJSON\(\s*(?:inputs|github(?:\.event(?:\.inputs)?)?)\s*\)/i;
  const visit = (node: YamlNode): void => {
    if (node.key !== 'if') {
      for (const expression of textOf(node).match(/\$\{\{[\s\S]*?\}\}/g) ?? []) {
        if (reads.test(expression)) {
          violations.push(`${node.key ?? 'a list item'}: reads the scope outside an if:`);
        }
      }
    }
    node.children.forEach(visit);
  };
  visit(root);
  return violations;
}

/** D2: `infrastructure` plans with no image and applies that plan file; `full` sets all three. */
function firstApplyViolations(text: string): string[] {
  return onPipeline(text, ({ root, plan, apply, images, release }) => {
    const infrastructure = dispatchRun('infrastructure');
    const violations = [
      ...startedViolations(root, infrastructure, [plan, apply], 'the infrastructure scope'),
      ...startedViolations(
        root,
        dispatchRun('full'),
        [images, plan, apply, release],
        'the full scope',
      ),
    ];
    const { results } = runPipeline(root, infrastructure);
    const full = runPipeline(root, dispatchRun('full')).results;
    for (const kind of IMAGE_KINDS) {
      const setters = stepsOf(plan).filter((step) => runOf(step).includes(kind.variable));
      if (setters.some((step) => stepRuns(plan, step, infrastructure, results))) {
        violations.push(`the infrastructure scope sets ${kind.variable}`);
      }
      if (!setters.some((step) => stepRuns(plan, step, dispatchRun('full'), full))) {
        violations.push(`the full scope sets no ${kind.variable}`);
      }
    }
    const { step: planStep } = readPlan(plan);
    const required = [
      ...[planStep, ...uploadSteps(plan)].map((step) => ({ job: plan, step })),
      ...stepsOf(apply).map((step) => ({ job: apply, step })),
    ];
    for (const { job, step } of required) {
      if (step === undefined || !stepRuns(job, step, infrastructure, results)) {
        violations.push(
          `the infrastructure scope skips a step of ${jobName(job)}: ${child(step, 'name')?.value ?? 'unnamed'}`,
        );
      }
    }
    return violations;
  });
}

/** D2: `images` runs the images job, whole, and nothing else, however that job ends. */
function firstImagesViolations(text: string): string[] {
  return onPipeline(text, ({ root, images }) => {
    const run = dispatchRun('images');
    const violations: string[] = [];
    for (const result of RESULTS.filter((r) => r !== 'skipped')) {
      const { started } = runPipeline(root, run, { [IMAGES_JOB]: result });
      if (started.join() !== IMAGES_JOB) {
        violations.push(
          `the images scope runs [${started.join(', ')}] when the ${IMAGES_JOB} job ends as ${result}`,
        );
      }
    }
    for (const step of stepsOf(images)) {
      if (!stepRuns(images, step, run, {})) {
        violations.push(`the images scope skips the step ${child(step, 'name')?.value ?? ''}`);
      }
    }
    return violations;
  });
}

/**
 * Whether each job must run for `run` and `results`; undefined where the design leaves it open
 * or no run can reach that state (for example images `success` in the infrastructure scope).
 */
function expectedRuns(
  run: Run,
  results: { images: Result; plan: Result; apply: Result },
): Record<keyof Omit<Pipeline, 'root'>, boolean | undefined> {
  const { images, plan, apply } = results;
  const enabled = run.enabled === 'true';
  const pullRequest = run.event === 'pull_request';
  const dispatched = enabled && !pullRequest && run.ref === 'refs/heads/master';
  const imagesAsScoped =
    (run.scope === 'full' && images === 'success') ||
    (run.scope === 'infrastructure' && images === 'skipped');

  const planForbidden =
    !(dispatched || (enabled && pullRequest)) ||
    images === 'failure' ||
    images === 'cancelled' ||
    run.scope === 'images' ||
    (run.scope === 'full' && images !== 'success');
  const planRequired = !run.cancelled && (pullRequest ? images === 'skipped' : imagesAsScoped);

  const applyForbidden = !dispatched || run.cancelled || plan !== 'success';
  const releaseForbidden =
    !dispatched || run.cancelled || apply !== 'success' || images !== 'success';
  return {
    images: dispatched && !run.cancelled && run.scope !== 'infrastructure',
    plan: planForbidden ? false : planRequired ? true : undefined,
    apply: applyForbidden ? false : imagesAsScoped ? true : undefined,
    release: releaseForbidden
      ? false
      : run.scope === 'full' && plan === 'success'
        ? true
        : undefined,
  };
}

/** D2: every job's real `if:` over every trigger, scope and result of the earlier jobs. */
function resultTableViolations(text: string): string[] {
  return onPipeline(text, (pipeline) => {
    const { root } = pipeline;
    const runs: Run[] = [false, true].flatMap((cancelled) =>
      ['true', 'false', ''].flatMap((enabled) => [
        { ...PULL_REQUEST_RUN, scope: '', enabled, cancelled },
        ...SCOPES.flatMap((scope) =>
          [DISPATCH_FROM_MASTER, DISPATCH_FROM_BRANCH].map((context) => ({
            ...context,
            scope,
            enabled,
            cancelled,
          })),
        ),
      ]),
    );
    // One counterexample per job and direction keeps the report readable.
    const found = new Map<string, string>();
    for (const run of runs) {
      for (const images of RESULTS) {
        for (const plan of RESULTS) {
          for (const apply of RESULTS) {
            const expected = expectedRuns(run, { images, plan, apply });
            const results: Results = {
              [IMAGES_JOB]: images,
              [jobName(pipeline.plan)]: plan,
              [jobName(pipeline.apply)]: apply,
            };
            for (const role of ['images', 'plan', 'apply', 'release'] as const) {
              const wanted = expected[role];
              const actual = jobRuns(root, pipeline[role], run, results);
              const key = `${role} ${String(actual)}`;
              if (wanted === undefined || actual === wanted || found.has(key)) continue;
              found.set(
                key,
                `the ${role} job ${actual ? 'runs' : 'does not run'} on ${run.event} from ${run.ref} (scope '${run.scope}', enabled '${run.enabled}', cancelled ${String(run.cancelled)}) with images ${images}, plan ${plan}, apply ${apply}`,
              );
            }
          }
        }
      }
    }
    return [...found.values()];
  });
}

/** An unquoted `if: !...` is a YAML tag, so GitHub rejects the workflow. */
function conditionSyntaxViolations(text: string): string[] {
  return (text.match(/^\s*(?:-\s+)?if:\s*!.*$/gm) ?? []).map(
    (line) => `an unquoted condition starts with !: ${line.trim()}`,
  );
}

/** D2: on a dispatch the plan requires CI's IaC job before its Azure login. */
function planCiCheckViolations(text: string): string[] {
  return onPipeline(text, ({ root, plan }) => {
    const { violations, index } = ciCheckReading(root, plan, 'infra');
    const steps = stepsOf(plan);
    const step = steps[index];
    if (step === undefined) return violations;
    const login = steps.findIndex((s) => actionOf(s) === 'azure/login');
    if (index >= login) violations.push('the CI check step does not run before the Azure login');
    for (const scope of ['full', 'infrastructure']) {
      const run = dispatchRun(scope);
      const { results } = runPipeline(root, run);
      if (!stepRuns(plan, step, run, results)) {
        violations.push(`the CI check step does not run in the ${scope} scope`);
      }
      const { step: planStep } = readPlan(plan);
      for (const later of [steps[login], planStep, ...uploadSteps(plan)]) {
        if (later !== undefined && stepRuns(plan, later, run, results, false)) {
          violations.push('a step of the plan job runs after the CI check failed');
        }
      }
    }
    // A pull request's $GITHUB_SHA is its merge commit, which has no such check run.
    if (stepRuns(plan, step, PULL_REQUEST_PLAN, { [IMAGES_JOB]: 'skipped' })) {
      violations.push('the CI check step runs on a pull request');
    }
    return violations;
  });
}

/** D3, D7: the three inputs are secrets of the plan job only, and no update prints. */
function publicLogsViolations(text: string): string[] {
  const root = parseYaml(text);
  const plan = single(root, 'plan-');
  if (typeof plan === 'string') return [plan];
  const violations: string[] = [];
  for (const name of SECRET_PLAN_VARIABLES) {
    const key = `TF_VAR_${name}`;
    const expected = `\${{ secrets.${key.toUpperCase()} }}`;
    const inPlan = [plan, ...stepsOf(plan)].flatMap((s) => child(s, 'env')?.children ?? []);
    const values = inPlan.filter((e) => e.key === key).map((e) => squash(e.value));
    if (values.length === 0 || values.some((value) => value !== expected)) {
      violations.push(`the plan job reads ${key} from [${values.join(', ')}], not ${expected}`);
    }
    if (new RegExp(`\\bvars\\s*\\.\\s*${key}\\b`, 'i').test(text)) {
      violations.push(`${key} is read from a variable, which the public logs show`);
    }
    const elsewhere = [root, ...jobsOf(root).filter((job) => job !== plan)].flatMap((scope) => [
      ...(child(scope, 'env')?.children ?? []),
      ...stepsOf(scope).flatMap((step) => child(step, 'env')?.children ?? []),
    ]);
    if (elsewhere.some((e) => e.key === key || e.value.toUpperCase().includes(key.toUpperCase()))) {
      violations.push(`${key} reaches more than the plan job`);
    }
  }
  const updates = jobsOf(root)
    .flatMap(azCalls)
    .filter((call) => call.kind === 'update' || call.kind === 'job update');
  if (updates.length === 0) violations.push('no az containerapp update');
  for (const call of updates) {
    const outputs = [...call.args.matchAll(/(?:^|\s)(?:--output|-o)(?:=|\s+)(\S+)/g)];
    if (outputs.length === 0 || outputs.some((m) => unquote(m[1] ?? '') !== 'none')) {
      violations.push(`az containerapp ${call.kind} of ${call.names.join(', ')} prints its result`);
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// The cases.
// ---------------------------------------------------------------------------

type Mutation = [label: string, rule: Rule, mutated: () => string];

function selfTest(rules: Record<string, Rule>, mutations: Mutation[]): void {
  describe('rules (the compliant fixture and mutated copies)', () => {
    it.each(Object.entries(rules))('%s accepts the compliant fixture', (_name, rule) => {
      expect(rule(FIXTURE)).toEqual([]);
    });
    it.each(mutations)('reject: %s', (_label, rule, mutated) => {
      expect(rule(mutated())).not.toEqual([]);
    });
  });
}

describe('task 9.1 triggers, permissions and pins', () => {
  it('triggers on a pull_request touching infra/** and on workflow_dispatch with an environment choice, and nothing else', () => {
    expect(onRealFile(triggerViolations)).toEqual([]);
  });
  it('has top-level permissions contents: read and id-token: write only on the jobs that log in', () => {
    expect(onRealFile(permissionViolations)).toEqual([]);
  });
  it('pins every uses: by a 40-character commit SHA', () => {
    expect(onRealFile(pinViolations)).toEqual([]);
  });
  it('checks out with persist-credentials: false every time', () => {
    expect(onRealFile(checkoutViolations)).toEqual([]);
  });
  it('runs no ./.github/actions/setup and no repository script on a job that holds an OIDC token', () => {
    expect(onRealFile(oidcJobCodeViolations)).toEqual([]);
  });
  it('builds images only inside docker build', () => {
    expect(onRealFile(imageBuildViolations)).toEqual([]);
  });
  it('reads the identity client ids from environment-scoped vars.*, never from secrets', () => {
    expect(onRealFile(clientIdViolations)).toEqual([]);
  });
  it('has a concurrency group per environment', () => {
    expect(onRealFile(concurrencyViolations)).toEqual([]);
  });
  it('has no ${{ inputs.* }}, github.event.* or github.head_ref inside run:', () => {
    expect(onRealFile(runInterpolationViolations)).toEqual([]);
  });

  selfTest(
    {
      trigger: triggerViolations,
      permission: permissionViolations,
      pin: pinViolations,
      checkout: checkoutViolations,
      oidcJobCode: oidcJobCodeViolations,
      imageBuild: imageBuildViolations,
      clientId: clientIdViolations,
      concurrency: concurrencyViolations,
      runInterpolation: runInterpolationViolations,
    },
    [
      [
        'a pull_request on other paths',
        triggerViolations,
        () => mutate(["'infra/**'", "'docs/**'"]),
      ],
      [
        'a pull_request_target trigger',
        triggerViolations,
        () => mutate(['  workflow_dispatch:\n', '  pull_request_target:\n  workflow_dispatch:\n']),
      ],
      [
        'an environment choice without production',
        triggerViolations,
        () => mutate(['- production', '- staging']),
      ],
      [
        'top-level contents: write',
        permissionViolations,
        () => mutate(['permissions:\n  contents: read\n\n', 'permissions:\n  contents: write\n\n']),
      ],
      [
        'top-level id-token: write',
        permissionViolations,
        () =>
          mutate([
            'permissions:\n  contents: read\n\n',
            'permissions:\n  contents: read\n  id-token: write\n\n',
          ]),
      ],
      [
        'a login job without id-token: write',
        permissionViolations,
        () =>
          mutate([
            '      id-token: write\n    env:\n      ARM_USE_AZUREAD',
            '    env:\n      ARM_USE_AZUREAD',
          ]),
      ],
      [
        'a job with pull-requests: write',
        permissionViolations,
        () =>
          mutate([
            '      id-token: write\n',
            '      id-token: write\n      pull-requests: write\n',
          ]),
      ],
      [
        'an action pinned by tag',
        pinViolations,
        () => mutate(['azure/login@a641126d1b8aa4d1fa005f4f92df94a3a4c4c906', 'azure/login@v3']),
      ],
      [
        'a local action',
        pinViolations,
        () =>
          mutate([
            '      - name: Install OpenTofu',
            '      - uses: ./.github/actions/setup\n      - name: Install OpenTofu',
          ]),
      ],
      [
        'persist-credentials: true',
        checkoutViolations,
        () => mutate(['persist-credentials: false', 'persist-credentials: true']),
      ],
      [
        'the setup action on an OIDC job',
        oidcJobCodeViolations,
        () =>
          mutate([
            '      - name: Install OpenTofu',
            '      - uses: ./.github/actions/setup\n      - name: Install OpenTofu',
          ]),
      ],
      [
        'pnpm on an OIDC job',
        oidcJobCodeViolations,
        () =>
          mutate([
            '          tofu -chdir=infra plan',
            '          pnpm install --frozen-lockfile\n          tofu -chdir=infra plan',
          ]),
      ],
      [
        'a repository script on an OIDC job',
        oidcJobCodeViolations,
        () =>
          mutate([
            '          tofu -chdir=infra plan',
            '          bash scripts/ci/infra-check.sh\n          tofu -chdir=infra plan',
          ]),
      ],
      [
        'a docker run on an OIDC job',
        oidcJobCodeViolations,
        () =>
          mutate([
            '          docker push "$REGISTRY/tayzu-api',
            '          docker run --rm "$REGISTRY/tayzu-api:$GITHUB_SHA"\n          docker push "$REGISTRY/tayzu-api',
          ]),
      ],
      [
        'an image built by az acr build',
        imageBuildViolations,
        () => mutate(['docker build -f Dockerfile', 'az acr build -f Dockerfile']),
      ],
      [
        'a client id from secrets',
        clientIdViolations,
        () =>
          mutate([
            'client-id: ${{ vars.AZURE_CLIENT_ID }}',
            'client-id: ${{ secrets.AZURE_CLIENT_ID }}',
          ]),
      ],
      [
        'a tenant id from secrets',
        clientIdViolations,
        () =>
          mutate([
            'tenant-id: ${{ vars.AZURE_TENANT_ID }}',
            'tenant-id: ${{ secrets.AZURE_TENANT_ID }}',
          ]),
      ],
      [
        'a client secret',
        clientIdViolations,
        () =>
          mutate([
            '          client-id: ${{ vars.AZURE_CLIENT_ID }}\n',
            '          client-id: ${{ vars.AZURE_CLIENT_ID }}\n          client-secret: x\n',
          ]),
      ],
      [
        'one concurrency group for every environment',
        concurrencyViolations,
        () => mutate(["  group: deploy-${{ inputs.environment || 'sandbox' }}", '  group: deploy']),
      ],
      [
        'inputs inside run:',
        runInterpolationViolations,
        () =>
          mutate([
            '-backend-config="key=${TARGET_ENVIRONMENT}.tfstate"',
            '-backend-config="key=${{ inputs.environment }}.tfstate"',
          ]),
      ],
      [
        'github.event inside run:',
        runInterpolationViolations,
        () =>
          mutate([
            '      - name: Plan summary',
            '      - name: Title\n        run: echo "${{ github.event.pull_request.title }}"\n      - name: Plan summary',
          ]),
      ],
      [
        'github.head_ref inside run:',
        runInterpolationViolations,
        () =>
          mutate([
            '      - name: Plan summary',
            '      - name: Branch\n        run: echo "${{ github.head_ref }}"\n      - name: Plan summary',
          ]),
      ],
    ],
  );
});

describe('task 9.2 the workflow is inert until enabled', () => {
  it("The workflow is inert until enabled: every job that logs in to Azure has if: requiring vars.TAYZU_DEPLOY_ENABLED == 'true'", () => {
    expect(onRealFile(enablementViolations)).toEqual([]);
  });

  selfTest({ enablement: enablementViolations }, [
    [
      'a login job without the condition',
      enablementViolations,
      () =>
        mutate([
          "    if: always() && vars.TAYZU_DEPLOY_ENABLED == 'true' && needs.images.result",
          "    if: always() && github.event_name != 'schedule' && needs.images.result",
        ]),
    ],
    [
      'a condition weakened by ||',
      enablementViolations,
      () =>
        mutate([
          "&& vars.TAYZU_DEPLOY_ENABLED == 'true'",
          "|| vars.TAYZU_DEPLOY_ENABLED == 'true'",
        ]),
    ],
    [
      'a condition on another value',
      enablementViolations,
      () =>
        mutate([
          "    if: always() && vars.TAYZU_DEPLOY_ENABLED == 'true' && needs.images.result",
          "    if: always() && vars.TAYZU_DEPLOY_ENABLED != 'false' && needs.images.result",
        ]),
    ],
  ]);
});

describe('task 9.3 plans in a reviewed environment', () => {
  it("runs the plan in environment plan-<env> with the plan identity's client id from that environment", () => {
    expect(onRealFile(planEnvironmentViolations)).toEqual([]);
  });
  it("runs tofu plan -out with the environment's variables file", () => {
    expect(onRealFile(planCommandViolations)).toEqual([]);
  });
  it("plans the sandbox only on a pull request, with the sandbox's state key (Q109)", () => {
    expect(onRealFile(planPullRequestViolations)).toEqual([]);
  });
  it("supplies every uncommitted root variable as TF_VAR_* from the environment's vars, or from its secrets for the notification addresses and the budget (049 Q17), and never the administrator password", () => {
    expect(REQUIRED_ROOT_VARIABLES).toEqual(
      expect.arrayContaining(['alert_gsoc_email', 'alert_owner_email', 'monthly_budget_amount']),
    );
    // 049 D3: the relay's values left the variables files.
    expect(REQUIRED_ROOT_VARIABLES).toEqual(expect.arrayContaining(RELAY_PLAN_VARIABLES));
    expect(REQUIRED_ROOT_VARIABLES).not.toContain(PASSWORD_VARIABLE);
    expect(onRealFile(planVariablesViolations)).toEqual([]);
  });
  it('takes the job summary only from the masked tofu plan output, never tofu show -json', () => {
    expect(onRealFile(planSummaryViolations)).toEqual([]);
  });
  it('uploads the encrypted plan file as a short-lived artifact on a dispatch and not on a pull request', () => {
    expect(onRealFile(planArtifactViolations)).toEqual([]);
  });
  it('runs no apply in the plan job', () => {
    expect(onRealFile(planNoApplyViolations)).toEqual([]);
  });

  selfTest(
    {
      planEnvironment: planEnvironmentViolations,
      planCommand: planCommandViolations,
      planPullRequest: planPullRequestViolations,
      planVariables: planVariablesViolations,
      planSummary: planSummaryViolations,
      planArtifact: planArtifactViolations,
      planNoApply: planNoApplyViolations,
    },
    [
      [
        'no plan-<env> environment',
        planEnvironmentViolations,
        () => mutate(['environment: plan-${{', 'environment: review-${{']),
      ],
      [
        'a plan client id from secrets',
        planEnvironmentViolations,
        () =>
          mutate([
            '(OIDC, the plan identity)\n        uses: azure/login@a641126d1b8aa4d1fa005f4f92df94a3a4c4c906 # v3.1.0\n        with:\n          client-id: ${{ vars.AZURE_CLIENT_ID }}',
            '(OIDC, the plan identity)\n        uses: azure/login@a641126d1b8aa4d1fa005f4f92df94a3a4c4c906 # v3.1.0\n        with:\n          client-id: ${{ secrets.AZURE_CLIENT_ID }}',
          ]),
      ],
      ['a plan without -out', planCommandViolations, () => mutate(['-out=tfplan | tee', '| tee'])],
      [
        "another environment's variables file",
        planCommandViolations,
        () =>
          mutate([
            'environments/${TARGET_ENVIRONMENT}.tfvars.json',
            'environments/sandbox.tfvars.json',
          ]),
      ],
      [
        'a pull request that plans production',
        planPullRequestViolations,
        () =>
          mutate([
            "environment: plan-${{ inputs.environment || 'sandbox' }}",
            "environment: plan-${{ inputs.environment || 'production' }}",
          ]),
      ],
      [
        'a pull request that plans any environment',
        planPullRequestViolations,
        () =>
          mutate([
            "environment: plan-${{ inputs.environment || 'sandbox' }}",
            'environment: plan-${{ vars.PLAN_ENVIRONMENT }}',
          ]),
      ],
      [
        "the production state read by the sandbox's plan",
        planPullRequestViolations,
        () =>
          mutate([
            '-backend-config="key=${TARGET_ENVIRONMENT}.tfstate"',
            '-backend-config="key=production.tfstate"',
          ]),
      ],
      [
        'a missing TF_VAR_alert_owner_email',
        planVariablesViolations,
        () =>
          mutate(['      TF_VAR_alert_owner_email: ${{ secrets.TF_VAR_ALERT_OWNER_EMAIL }}\n', '']),
      ],
      [
        'an identifier TF_VAR from secrets',
        planVariablesViolations,
        () =>
          mutate(['${{ vars.TF_VAR_PUBLIC_HOST_NAME }}', '${{ secrets.TF_VAR_PUBLIC_HOST_NAME }}']),
      ],
      [
        'the budget from vars',
        planVariablesViolations,
        () =>
          mutate([
            '${{ secrets.TF_VAR_MONTHLY_BUDGET_AMOUNT }}',
            '${{ vars.TF_VAR_MONTHLY_BUDGET_AMOUNT }}',
          ]),
      ],
      [
        'the password in the plan job',
        planVariablesViolations,
        () =>
          mutate([
            '      TF_VAR_alert_owner_email:',
            '      TF_VAR_database_administrator_password: ${{ vars.X }}\n      TF_VAR_alert_owner_email:',
          ]),
      ],
      [
        'a summary from tofu show -json',
        planSummaryViolations,
        () => mutate(['cat "$RUNNER_TEMP/plan.txt"', 'tofu -chdir=infra show -json tfplan']),
      ],
      [
        'an unmasked plan',
        planSummaryViolations,
        () => mutate(['-no-color \\', '-no-color -show-sensitive \\']),
      ],
      [
        'an encryption override',
        planSummaryViolations,
        () =>
          mutate([
            "      ARM_USE_AZUREAD: 'true'\n",
            "      ARM_USE_AZUREAD: 'true'\n      TF_ENCRYPTION: ''\n",
          ]),
      ],
      [
        'no job summary',
        planSummaryViolations,
        () => mutate(['} >> "$GITHUB_STEP_SUMMARY"', '} >> "$RUNNER_TEMP/summary.md"']),
      ],
      [
        'an upload on a pull request',
        planArtifactViolations,
        () =>
          mutate([
            "        if: github.event_name == 'workflow_dispatch'\n        uses: actions/upload-artifact",
            '        uses: actions/upload-artifact',
          ]),
      ],
      [
        'a long-lived artifact',
        planArtifactViolations,
        () => mutate(['retention-days: 1', 'retention-days: 30']),
      ],
      [
        'an upload of another file',
        planArtifactViolations,
        () => mutate(['path: infra/tfplan', 'path: infra/other']),
      ],
      [
        'an apply in the plan job',
        planNoApplyViolations,
        () =>
          mutate([
            '-out=tfplan | tee "$RUNNER_TEMP/plan.txt"\n',
            '-out=tfplan | tee "$RUNNER_TEMP/plan.txt"\n          tofu -chdir=infra apply -input=false tfplan\n',
          ]),
      ],
    ],
  );
});

describe('task 9.4 an apply waits for a human and applies the approved file', () => {
  it('An apply waits for a human: the apply and release jobs run only on the default branch, in their target environment, with id-token: write', () => {
    expect(onRealFile(gatedJobViolations)).toEqual([]);
  });
  it('An apply waits for a human: no job holds a stored cloud secret', () => {
    expect(onRealFile(storedSecretViolations)).toEqual([]);
  });
  it('The approved plan is what is applied: the apply job in deploy-<env> needs the plan job, downloads its artifact and runs tofu apply on that file with no tofu plan of its own', () => {
    expect(onRealFile(appliedPlanViolations)).toEqual([]);
  });

  selfTest(
    {
      gatedJob: gatedJobViolations,
      storedSecret: storedSecretViolations,
      appliedPlan: appliedPlanViolations,
    },
    [
      [
        'an apply off the default branch',
        gatedJobViolations,
        () =>
          mutate([
            "needs: plan\n    if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/master' &&",
            "needs: plan\n    if: github.event_name == 'workflow_dispatch' &&",
          ]),
      ],
      [
        'a release off the default branch',
        gatedJobViolations,
        () =>
          mutate([
            "needs: [apply, images, plan]\n    if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/master' &&",
            "needs: [apply, images, plan]\n    if: github.event_name == 'workflow_dispatch' &&",
          ]),
      ],
      [
        'a branch condition weakened by ||',
        gatedJobViolations,
        () =>
          mutate([
            "needs: plan\n    if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/master' &&",
            "needs: plan\n    if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/master' ||",
          ]),
      ],
      [
        'no deploy-<env> environment',
        gatedJobViolations,
        () => mutate(['environment: deploy-${{', 'environment: apply-${{']),
      ],
      [
        'a release without id-token: write',
        gatedJobViolations,
        () =>
          mutate([
            "environment: release-${{ inputs.environment || 'sandbox' }}\n    permissions:\n      contents: read\n      id-token: write\n",
            "environment: release-${{ inputs.environment || 'sandbox' }}\n    permissions:\n      contents: read\n",
          ]),
      ],
      [
        'a client secret variable',
        storedSecretViolations,
        () =>
          mutate([
            '      REGISTRY: ${{ vars.REGISTRY_LOGIN_SERVER }}\n',
            '      REGISTRY: ${{ vars.REGISTRY_LOGIN_SERVER }}\n      AZURE_CLIENT_SECRET: ${{ secrets.AZURE_CLIENT_SECRET }}\n',
          ]),
      ],
      [
        'creds on the login',
        storedSecretViolations,
        () =>
          mutate([
            '          client-id: ${{ vars.AZURE_CLIENT_ID }}\n',
            '          creds: ${{ vars.X }}\n          client-id: ${{ vars.AZURE_CLIENT_ID }}\n',
          ]),
      ],
      [
        'another secret in the release',
        storedSecretViolations,
        () =>
          mutate([
            '      PUBLIC_HOST: ${{ vars.PUBLIC_HOST }}',
            '      PUBLIC_HOST: ${{ secrets.PUBLIC_HOST }}',
          ]),
      ],
      [
        'the password secret outside the apply',
        storedSecretViolations,
        () =>
          mutate([
            '      PUBLIC_HOST: ${{ vars.PUBLIC_HOST }}',
            '      TF_VAR_database_administrator_password: ${{ secrets.TF_VAR_DATABASE_ADMINISTRATOR_PASSWORD }}',
          ]),
      ],
      [
        'a plan input secret in the release',
        storedSecretViolations,
        () =>
          mutate([
            '      PUBLIC_HOST: ${{ vars.PUBLIC_HOST }}',
            '      TF_VAR_alert_owner_email: ${{ secrets.TF_VAR_ALERT_OWNER_EMAIL }}',
          ]),
      ],
      [
        'another secret in the plan',
        storedSecretViolations,
        () =>
          mutate(['${{ vars.TF_VAR_PUBLIC_HOST_NAME }}', '${{ secrets.TF_VAR_PUBLIC_HOST_NAME }}']),
      ],
      [
        'wholesale secrets',
        storedSecretViolations,
        () =>
          mutate([
            '      PUBLIC_HOST: ${{ vars.PUBLIC_HOST }}',
            '      ALL: ${{ toJSON(secrets) }}',
          ]),
      ],
      [
        'an apply that does not need the plan',
        appliedPlanViolations,
        () => mutate(['    needs: plan\n', '']),
      ],
      [
        'a download of another artifact',
        appliedPlanViolations,
        () =>
          mutate([
            '          name: tfplan\n          path: infra\n',
            '          name: other\n          path: infra\n',
          ]),
      ],
      [
        'an apply without the plan file',
        appliedPlanViolations,
        () => mutate(['apply -input=false tfplan', 'apply -input=false -auto-approve']),
      ],
      [
        'a plan in the apply job',
        appliedPlanViolations,
        () =>
          mutate([
            '          tofu -chdir=infra apply -input=false tfplan',
            '          tofu -chdir=infra plan -out=tfplan\n          tofu -chdir=infra apply -input=false tfplan',
          ]),
      ],
    ],
  );
});

describe('task 9.5 migrations first, then the release, by digest', () => {
  it('runs the release in environment release-<env> with the release identity', () => {
    expect(onRealFile(releaseIdentityViolations)).toEqual([]);
  });
  it('builds and pushes nothing: it needs the images job and has no docker build or docker push (Q116; the build and push assertions moved to the images job)', () => {
    expect(onRealFile(releaseFromImagesViolations)).toEqual([]);
  });
  it('Migrations run before the release and stop it on failure: the migration job is updated, started and awaited to a terminal state, then the jobs, then the API, then a smoke request', () => {
    expect(onRealFile(migrationOrderViolations)).toEqual([]);
  });
  it("The approved plan is what is applied: the release updates every app and job once with --yaml from a generated YAML that names both images by digest from the images job's outputs (Q116), never --image, and gives the API and both sidecar jobs the same sidecar digest (Q109)", () => {
    expect(onRealFile(digestViolations)).toEqual([]);
  });

  const MIGRATE_EXECUTION = '          execution="$(az containerapp job start --name tayzu-migrate';
  selfTest(
    {
      releaseIdentity: releaseIdentityViolations,
      releaseFromImages: releaseFromImagesViolations,
      migrationOrder: migrationOrderViolations,
      digest: digestViolations,
    },
    [
      [
        'no release-<env> environment',
        releaseIdentityViolations,
        () =>
          mutate([
            'timeout-minutes: 60\n    environment: release-${{',
            'timeout-minutes: 60\n    environment: ship-${{',
          ]),
      ],
      [
        'a release client id from secrets',
        releaseIdentityViolations,
        () =>
          mutate([
            'client-id: ${{ vars.AZURE_CLIENT_ID }}\n          tenant-id: ${{ vars.AZURE_TENANT_ID }}\n          subscription-id: ${{ vars.AZURE_SUBSCRIPTION_ID }}\n\n      # Q109',
            'client-id: ${{ secrets.AZURE_CLIENT_ID }}\n          tenant-id: ${{ vars.AZURE_TENANT_ID }}\n          subscription-id: ${{ vars.AZURE_SUBSCRIPTION_ID }}\n\n      # Q109',
          ]),
      ],
      [
        'a release that builds and pushes an image again',
        releaseFromImagesViolations,
        () =>
          mutate([
            '      # Q109: one YAML per app and job',
            '      - name: Build\n        shell: bash\n        run: |\n          docker build -f Dockerfile -t "$REGISTRY/tayzu-api:$GITHUB_SHA" .\n          docker push "$REGISTRY/tayzu-api:$GITHUB_SHA"\n\n      # Q109: one YAML per app and job',
          ]),
      ],
      [
        'a release that does not need the images job',
        releaseFromImagesViolations,
        () => mutate(['needs: [apply, images, plan]', 'needs: [apply, plan]']),
      ],
      [
        'no wait for the migration',
        migrationOrderViolations,
        () =>
          mutate([
            'az containerapp job execution show --name tayzu-migrate',
            'az containerapp job show --name tayzu-migrate',
          ]),
      ],
      [
        'a wait that accepts any terminal state',
        migrationOrderViolations,
        () =>
          mutate([
            '              Succeeded) exit 0 ;;\n',
            '              Failed | Stopped) exit 0 ;;\n',
          ]),
      ],
      [
        'no migration start',
        migrationOrderViolations,
        () =>
          mutate([
            MIGRATE_EXECUTION,
            '          execution="$(az containerapp job show --name tayzu-migrate',
          ]),
      ],
      [
        'the API updated before the migrations succeed',
        migrationOrderViolations,
        () =>
          mutate([
            MIGRATE_EXECUTION,
            `          az containerapp update --name tayzu-api --yaml "$RUNNER_TEMP/revisions/tayzu-api.yaml"\n${MIGRATE_EXECUTION}`,
          ]),
      ],
      [
        'a migration step that continues on error',
        migrationOrderViolations,
        () =>
          mutate([
            '      - name: Run the migrations and wait for them\n',
            '      - name: Run the migrations and wait for them\n        continue-on-error: true\n',
          ]),
      ],
      [
        'a step that runs after a failure',
        migrationOrderViolations,
        () =>
          mutate([
            '      - name: Update the API revision\n',
            '      - name: Update the API revision\n        if: always()\n',
          ]),
      ],
      [
        'a manifest job never updated',
        migrationOrderViolations,
        () =>
          mutate([
            'tayzu-orphan-marker-check tayzu-purge tayzu-purge-warning \\',
            'tayzu-orphan-marker-check tayzu-purge-warning \\',
          ]),
      ],
      [
        'no smoke request',
        migrationOrderViolations,
        () =>
          mutate([
            'run: curl --fail --silent --show-error --max-time 30 "https://${PUBLIC_HOST}/healthz"',
            'run: echo done',
          ]),
      ],
      [
        'an --image update',
        digestViolations,
        () =>
          mutate([
            '--yaml "$RUNNER_TEMP/revisions/tayzu-api.yaml"',
            '--container-name api --image "$REGISTRY/tayzu-api@${APP_DIGEST}"',
          ]),
      ],
      [
        'an --image update beside the --yaml update',
        digestViolations,
        () =>
          mutate([
            '--yaml "$RUNNER_TEMP/revisions/tayzu-api.yaml"',
            '--yaml "$RUNNER_TEMP/revisions/tayzu-api.yaml"\n          az containerapp update --name tayzu-api --resource-group "$RESOURCE_GROUP" \\\n            --container-name cerbos --image "$REGISTRY/tayzu-cerbos@${SIDECAR_DIGEST}"',
          ]),
      ],
      [
        'a tag instead of a digest in the generated YAML',
        digestViolations,
        () =>
          mutate([
            'export APP_IMAGE="$REGISTRY/tayzu-api@${APP_DIGEST}"',
            'export APP_IMAGE="$REGISTRY/tayzu-api:${GITHUB_SHA}"',
          ]),
      ],
      [
        "the API's sidecar digest differs from the jobs'",
        digestViolations,
        () =>
          mutate(
            [
              '\n      SIDECAR_DIGEST: ${{ needs.images.outputs.sidecar_digest }}\n',
              '\n      SIDECAR_DIGEST: ${{ needs.images.outputs.sidecar_digest }}\n      OTHER_DIGEST: ${{ needs.images.outputs.sidecar_digest }}\n',
            ],
            [
              '          yq -i \'(.properties.template.containers[] | select(.name == "cerbos")).image = strenv(SIDECAR_IMAGE)\' \\\n            "$RUNNER_TEMP/revisions/tayzu-api.yaml"',
              '          SIDECAR_IMAGE="$REGISTRY/tayzu-cerbos@${OTHER_DIGEST}" yq -i \'(.properties.template.containers[] | select(.name == "cerbos")).image = strenv(SIDECAR_IMAGE)\' \\\n            "$RUNNER_TEMP/revisions/tayzu-api.yaml"',
            ],
          ),
      ],
      [
        'a digest that is not from the images job',
        digestViolations,
        () =>
          mutate([
            '\n      APP_DIGEST: ${{ needs.images.outputs.app_digest }}',
            '\n      APP_DIGEST: ${{ github.sha }}',
          ]),
      ],
      [
        "the sidecar's output given to the application container",
        digestViolations,
        () =>
          mutate([
            '\n      APP_DIGEST: ${{ needs.images.outputs.app_digest }}',
            '\n      APP_DIGEST: ${{ needs.images.outputs.sidecar_digest }}',
          ]),
      ],
      [
        'an image variable the step never exports',
        digestViolations,
        () =>
          mutate([
            'export APP_IMAGE="$REGISTRY/tayzu-api@${APP_DIGEST}"',
            'APP_IMAGE="$REGISTRY/tayzu-api@${APP_DIGEST}"',
          ]),
      ],
      [
        'an update from a YAML that is never generated',
        digestViolations,
        () =>
          mutate([
            '--yaml "$RUNNER_TEMP/revisions/tayzu-api.yaml"',
            '--yaml "$RUNNER_TEMP/revisions/api.yaml"',
          ]),
      ],
      [
        'the API updated twice',
        digestViolations,
        () =>
          mutate([
            '--yaml "$RUNNER_TEMP/revisions/tayzu-api.yaml"',
            '--yaml "$RUNNER_TEMP/revisions/tayzu-api.yaml"\n          az containerapp update --name tayzu-api --resource-group "$RESOURCE_GROUP" \\\n            --yaml "$RUNNER_TEMP/revisions/tayzu-api.yaml"',
          ]),
      ],
      [
        'a sidecar job without the sidecar digest',
        digestViolations,
        () =>
          mutate(
            [
              'tayzu-purge-warning tayzu-rate-limit-prune; do',
              'tayzu-purge-warning tayzu-rate-limit-prune tayzu-reconcile-users; do',
            ],
            [
              'for job in tayzu-backfill-user-blueprint tayzu-reconcile-users; do',
              'for job in tayzu-backfill-user-blueprint; do',
            ],
          ),
      ],
    ],
  );
});

describe('Q114 the release deploys the collector image (amends D7, D9)', () => {
  it("updates tayzu-otel-collector once, before the API, with --yaml from a shown YAML that names it by the images job's collector digest and is stripped like the API's, never --image (the build, push and RepoDigests assertions moved to the images job by Q116)", () => {
    expect(onRealFile(collectorReleaseViolations)).toEqual([]);
  });

  selfTest({ collectorRelease: collectorReleaseViolations }, [
    [
      "the collector given the application's output",
      collectorReleaseViolations,
      () =>
        mutate([
          '\n      COLLECTOR_DIGEST: ${{ needs.images.outputs.collector_digest }}',
          '\n      COLLECTOR_DIGEST: ${{ needs.images.outputs.app_digest }}',
        ]),
    ],
    [
      'a collector image by tag',
      collectorReleaseViolations,
      () =>
        mutate([
          'export COLLECTOR_IMAGE="$REGISTRY/tayzu-otel-collector@${COLLECTOR_DIGEST}"',
          'export COLLECTOR_IMAGE="$REGISTRY/tayzu-otel-collector:${GITHUB_SHA}"',
        ]),
    ],
    [
      'a collector YAML not shown from the collector app',
      collectorReleaseViolations,
      () =>
        mutate([
          'az containerapp show --name tayzu-otel-collector --resource-group "$RESOURCE_GROUP" \\\n            --output yaml',
          'az containerapp show --name tayzu-api --resource-group "$RESOURCE_GROUP" \\\n            --output yaml',
        ]),
    ],
    [
      'a collector YAML that keeps the secrets and read-only fields',
      collectorReleaseViolations,
      () =>
        mutate([
          'for file in "$RUNNER_TEMP"/revisions/*.yaml; do',
          'for file in "$RUNNER_TEMP"/revisions/tayzu-api.yaml; do',
        ]),
    ],
    [
      'a collector YAML stripped of fewer fields than the API',
      collectorReleaseViolations,
      () =>
        mutate([
          '            "$RUNNER_TEMP/revisions/tayzu-api.yaml"\n          az containerapp show --name tayzu-otel-collector',
          '            "$RUNNER_TEMP/revisions/tayzu-api.yaml"\n          yq -i \'del(.properties.template.revisionSuffix)\' "$RUNNER_TEMP/revisions/tayzu-api.yaml"\n          az containerapp show --name tayzu-otel-collector',
        ]),
    ],
    [
      'the collector updated with --image',
      collectorReleaseViolations,
      () =>
        mutate([
          '--yaml "$RUNNER_TEMP/revisions/tayzu-otel-collector.yaml"',
          '--container-name otel-collector --image "$REGISTRY/tayzu-otel-collector@${COLLECTOR_DIGEST}"',
        ]),
    ],
    [
      'the collector updated twice',
      collectorReleaseViolations,
      () =>
        mutate([
          '--yaml "$RUNNER_TEMP/revisions/tayzu-otel-collector.yaml"',
          '--yaml "$RUNNER_TEMP/revisions/tayzu-otel-collector.yaml"\n          az containerapp update --name tayzu-otel-collector --resource-group "$RESOURCE_GROUP" \\\n            --yaml "$RUNNER_TEMP/revisions/tayzu-otel-collector.yaml"',
        ]),
    ],
    [
      'the collector updated after the API',
      collectorReleaseViolations,
      () =>
        mutate(
          [
            '          az containerapp update --name tayzu-otel-collector --resource-group "$RESOURCE_GROUP" --output none \\\n            --yaml "$RUNNER_TEMP/revisions/tayzu-otel-collector.yaml"\n',
            '          true\n',
          ],
          [
            '            --yaml "$RUNNER_TEMP/revisions/tayzu-api.yaml"\n\n      - name: Smoke',
            '            --yaml "$RUNNER_TEMP/revisions/tayzu-api.yaml"\n          az containerapp update --name tayzu-otel-collector --resource-group "$RESOURCE_GROUP" \\\n            --yaml "$RUNNER_TEMP/revisions/tayzu-otel-collector.yaml"\n\n      - name: Smoke',
          ],
        ),
    ],
  ]);
});

describe('Q116 the images job pushes the three images first, and the plan and the release use its digests (amends D5, D9, Q46)', () => {
  it("a dispatch starts with a job keyed images, only from refs/heads/master and gated by vars.TAYZU_DEPLOY_ENABLED, in the release job's release-<env> environment with id-token: write, logged in as the release identity", () => {
    expect(onRealFile(imagesJobViolations)).toEqual([]);
  });
  it('the images job builds and pushes the application, sidecar and collector images tagged by commit (moved from the release: 9.5 and Q114), the collector in the same step, each also tagged and pushed as master', () => {
    expect(onRealFile(imagesBuildViolations)).toEqual([]);
  });
  it('the images job reads each digest from RepoDigests (moved from the release: Q114, now for all three) and exposes three job outputs', () => {
    expect(onRealFile(imagesOutputViolations)).toEqual([]);
  });
  it('on a dispatch the plan needs the images job, still runs when it is skipped, and writes the three TF_VAR_*_image values as <registry>/<repo>@<digest> from its outputs before tofu plan, never as env: entries', () => {
    expect(onRealFile(planDispatchImagesViolations)).toEqual([]);
  });
  it("on a pull request the plan resolves each image before tofu plan from the running app or job, else from the master tag's digest in the registry, else leaves it unset", () => {
    expect(onRealFile(planPullRequestImagesViolations)).toEqual([]);
  });

  selfTest(
    {
      imagesJob: imagesJobViolations,
      imagesBuild: imagesBuildViolations,
      imagesOutput: imagesOutputViolations,
      planDispatchImages: planDispatchImagesViolations,
      planPullRequestImages: planPullRequestImagesViolations,
    },
    [
      ['no images job', imagesJobViolations, () => mutate(['\n  images:\n', '\n  build:\n'])],
      [
        'an images job on a pull request too',
        imagesJobViolations,
        () =>
          mutate([
            "    name: Build and push the images\n    if: github.event_name == 'workflow_dispatch' && ",
            '    name: Build and push the images\n    if: ',
          ]),
      ],
      [
        'an images job off the default branch',
        imagesJobViolations,
        () =>
          mutate([
            "    name: Build and push the images\n    if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/master' && ",
            "    name: Build and push the images\n    if: github.event_name == 'workflow_dispatch' && ",
          ]),
      ],
      [
        'an images job not gated by the enablement variable',
        imagesJobViolations,
        () =>
          mutate([
            "github.ref == 'refs/heads/master' && vars.TAYZU_DEPLOY_ENABLED == 'true' && inputs.scope != 'infrastructure'\n    runs-on: ubuntu-latest\n    timeout-minutes: 30\n    permissions:",
            "github.ref == 'refs/heads/master' && inputs.scope != 'infrastructure'\n    runs-on: ubuntu-latest\n    timeout-minutes: 30\n    permissions:",
          ]),
      ],
      [
        'an images job outside release-<env>',
        imagesJobViolations,
        () =>
          mutate([
            "      id-token: write\n    environment: release-${{ inputs.environment || 'sandbox' }}\n    env:\n      REGISTRY",
            "      id-token: write\n    environment: plan-${{ inputs.environment || 'sandbox' }}\n    env:\n      REGISTRY",
          ]),
      ],
      [
        'an images job without id-token: write',
        imagesJobViolations,
        () =>
          mutate([
            "      id-token: write\n    environment: release-${{ inputs.environment || 'sandbox' }}\n    env:\n      REGISTRY",
            "    environment: release-${{ inputs.environment || 'sandbox' }}\n    env:\n      REGISTRY",
          ]),
      ],
      [
        'an images job logged in as another identity',
        imagesJobViolations,
        () =>
          mutate([
            '          client-id: ${{ vars.AZURE_CLIENT_ID }}\n',
            '          client-id: ${{ vars.AZURE_PLAN_CLIENT_ID }}\n',
          ]),
      ],
      [
        'no collector build',
        imagesBuildViolations,
        () =>
          mutate([
            '          docker build -f config/otel-collector/Dockerfile -t "$REGISTRY/tayzu-otel-collector:$GITHUB_SHA" .\n',
            '',
          ]),
      ],
      [
        'a collector image not tagged by commit',
        imagesBuildViolations,
        () =>
          mutate([
            '-t "$REGISTRY/tayzu-otel-collector:$GITHUB_SHA" .',
            '-t "$REGISTRY/tayzu-otel-collector:latest" .',
          ]),
      ],
      [
        'a collector image not pushed',
        imagesBuildViolations,
        () => mutate(['          docker push "$REGISTRY/tayzu-otel-collector:$GITHUB_SHA"\n', '']),
      ],
      [
        'a collector digest not from RepoDigests',
        imagesOutputViolations,
        () =>
          mutate([
            `collector="$(docker inspect --format '{{index .RepoDigests 0}}' "$REGISTRY/tayzu-otel-collector:$GITHUB_SHA")"`,
            `collector="$(docker inspect --format '{{.Id}}' "$REGISTRY/tayzu-otel-collector:$GITHUB_SHA")"`,
          ]),
      ],
      [
        'no sidecar image build',
        imagesBuildViolations,
        () =>
          mutate([
            '          docker build -f config/cerbos/Dockerfile -t "$REGISTRY/tayzu-cerbos:$GITHUB_SHA" .\n',
            '',
          ]),
      ],
      [
        'an image not tagged by commit',
        imagesBuildViolations,
        () =>
          mutate(['-t "$REGISTRY/tayzu-api:$GITHUB_SHA" .', '-t "$REGISTRY/tayzu-api:latest" .']),
      ],
      [
        'an image not pushed',
        imagesBuildViolations,
        () => mutate(['          docker push "$REGISTRY/tayzu-cerbos:$GITHUB_SHA"\n', '']),
      ],
      [
        'an image not tagged master',
        imagesBuildViolations,
        () =>
          mutate([
            '          docker tag "$REGISTRY/tayzu-otel-collector:$GITHUB_SHA" "$REGISTRY/tayzu-otel-collector:master"\n',
            '',
          ]),
      ],
      [
        'a master tag not pushed',
        imagesBuildViolations,
        () => mutate(['          docker push "$REGISTRY/tayzu-api:master"\n', '']),
      ],
      [
        'the collector built in another step',
        imagesBuildViolations,
        () =>
          mutate([
            '          docker build -f config/otel-collector/Dockerfile',
            '\n      - name: Collector\n        shell: bash\n        run: |\n          docker build -f config/otel-collector/Dockerfile',
          ]),
      ],
      [
        'no job output for the sidecar digest',
        imagesOutputViolations,
        () => mutate(['      sidecar_digest: ${{ steps.push.outputs.sidecar_digest }}\n', '']),
      ],
      [
        'a job output that is not the digest',
        imagesOutputViolations,
        () =>
          mutate([
            'echo "app_digest=${app#*@}" >> "$GITHUB_OUTPUT"',
            'echo "app_digest=$GITHUB_SHA" >> "$GITHUB_OUTPUT"',
          ]),
      ],
      [
        'a plan that does not need the images job',
        planDispatchImagesViolations,
        () => mutate(['    needs: images\n', '']),
      ],
      [
        'a plan skipped with the images job on a pull request',
        planDispatchImagesViolations,
        () =>
          mutate([
            "    if: always() && vars.TAYZU_DEPLOY_ENABLED == 'true' && needs.images.result != 'failure' && needs.images.result != 'cancelled'",
            "    if: vars.TAYZU_DEPLOY_ENABLED == 'true'",
          ]),
      ],
      [
        'a plan image from the wrong output',
        planDispatchImagesViolations,
        () =>
          mutate([
            '          APP_DIGEST: ${{ needs.images.outputs.app_digest }}',
            '          APP_DIGEST: ${{ needs.images.outputs.sidecar_digest }}',
          ]),
      ],
      [
        'a plan image from the wrong repository',
        planDispatchImagesViolations,
        () =>
          mutate([
            'echo "TF_VAR_cerbos_image=$REGISTRY/tayzu-cerbos@',
            'echo "TF_VAR_cerbos_image=$REGISTRY/tayzu-api@',
          ]),
      ],
      [
        'a plan image as an env: entry',
        planDispatchImagesViolations,
        () =>
          mutate([
            '      TF_VAR_public_host_name:',
            '      TF_VAR_application_image: ${{ vars.REGISTRY_LOGIN_SERVER }}/tayzu-api@${{ needs.images.outputs.app_digest }}\n      TF_VAR_public_host_name:',
          ]),
      ],
      [
        'the dispatch images written on a pull request too',
        planDispatchImagesViolations,
        () =>
          mutate([
            "      - name: Take the pushed images (dispatch)\n        if: github.event_name == 'workflow_dispatch' && inputs.scope == 'full'\n",
            '      - name: Take the pushed images (dispatch)\n',
          ]),
      ],
      [
        'the plan images written after tofu plan',
        planDispatchImagesViolations,
        () =>
          mutate(
            [
              '            -out=tfplan | tee "$RUNNER_TEMP/plan.txt"\n',
              '            -out=tfplan | tee "$RUNNER_TEMP/plan.txt"\n          echo "TF_VAR_otel_collector_image=$REGISTRY/tayzu-otel-collector@${COLLECTOR_DIGEST}" >> "$GITHUB_ENV"\n',
            ],
            [
              '          echo "TF_VAR_otel_collector_image=$REGISTRY/tayzu-otel-collector@${COLLECTOR_DIGEST}" >> "$GITHUB_ENV"\n\n',
              '\n',
            ],
          ),
      ],
      [
        'no running collector read on a pull request',
        planPullRequestImagesViolations,
        () =>
          mutate([
            'collector="$(az containerapp show --name tayzu-otel-collector',
            'collector="$(az containerapp show --name tayzu-api',
          ]),
      ],
      [
        'no master fallback for the sidecar',
        planPullRequestImagesViolations,
        () => mutate(['--name tayzu-cerbos:master', '--name tayzu-cerbos:latest']),
      ],
      [
        'an unresolved image written anyway',
        planPullRequestImagesViolations,
        () =>
          mutate([
            '          if [ -n "$app" ]; then echo "TF_VAR_application_image=$app" >> "$GITHUB_ENV"; fi',
            '          echo "TF_VAR_application_image=$app" >> "$GITHUB_ENV"',
          ]),
      ],
      [
        'a pull request image resolved only on a dispatch',
        planPullRequestImagesViolations,
        () =>
          mutate([
            "      - name: Resolve the running images (pull request)\n        if: github.event_name == 'pull_request'\n",
            "      - name: Resolve the running images (pull request)\n        if: github.event_name == 'workflow_dispatch'\n",
          ]),
      ],
      [
        'a pull request image resolved after tofu plan',
        planPullRequestImagesViolations,
        () =>
          mutate(
            [
              '      - name: Plan summary (the masked tofu plan output only)\n',
              '      - name: Late\n        shell: bash\n        run: |\n          if [ -n "$x" ]; then echo "TF_VAR_cerbos_image=$x" >> "$GITHUB_ENV"; fi\n\n      - name: Plan summary (the masked tofu plan output only)\n',
            ],
            [
              '          if [ -n "$sidecar" ]; then echo "TF_VAR_cerbos_image=$sidecar" >> "$GITHUB_ENV"; fi\n',
              '',
            ],
          ),
      ],
    ],
  );
});

const LOGIN_STEP =
  '      - name: Azure login (OIDC, the release identity)\n        uses: azure/login@a641126d1b8aa4d1fa005f4f92df94a3a4c4c906 # v3.1.0\n        with:\n          client-id: ${{ vars.AZURE_CLIENT_ID }}\n          tenant-id: ${{ vars.AZURE_TENANT_ID }}\n          subscription-id: ${{ vars.AZURE_SUBSCRIPTION_ID }}\n\n';
const BUILD_STEP_START =
  '      # Q117 F2: build with no Azure or registry credential on the runner.\n';
const CHECK_STEP =
  '      # Q117 F3: fail unless CI\'s image job passed for this commit.\n      - name: Require the CI image job to have concluded success for this commit\n        shell: bash\n        env:\n          GH_TOKEN: ${{ github.token }}\n        run: |\n          set -euo pipefail\n          conclusion="$(gh api --paginate "repos/$GITHUB_REPOSITORY/commits/$GITHUB_SHA/check-runs" --jq \'.check_runs[] | select(.name == "Images (smoke, SBOM, vulnerability scan)") | .conclusion\')"\n          if [ "$conclusion" != "success" ]; then\n            echo "::error::the CI image job did not conclude success for $GITHUB_SHA"\n            exit 1\n          fi\n\n';

describe('Q117 the images job builds before any credential, and only after CI scanned the commit (amends Q116)', () => {
  it('F2: the images job runs every docker build before its one azure/login (the release identity) and before any az acr login, and every docker tag, docker push and RepoDigests read after them', () => {
    expect(onRealFile(imagesLoginOrderViolations)).toEqual([]);
  });
  it("F3: before the first docker build, an inline step with checks: read and GH_TOKEN from github.token through env: fails unless the check run of $GITHUB_SHA named exactly as CI's image job (ci.yml) concluded success, with no continue-on-error and no if:", () => {
    expect(onRealFile(imagesCiCheckViolations)).toEqual([]);
  });

  selfTest(
    {
      imagesLoginOrder: imagesLoginOrderViolations,
      imagesCiCheck: imagesCiCheckViolations,
      imagesJob: imagesJobViolations,
      imagesBuild: imagesBuildViolations,
      imagesOutput: imagesOutputViolations,
      permissions: permissionViolations,
      oidcJobCode: oidcJobCodeViolations,
      runInterpolation: runInterpolationViolations,
      storedSecret: storedSecretViolations,
    },
    [
      [
        'an azure/login before a build',
        imagesLoginOrderViolations,
        () => mutate([LOGIN_STEP, ''], [BUILD_STEP_START, `${LOGIN_STEP}${BUILD_STEP_START}`]),
      ],
      [
        'an az acr login before a build',
        imagesLoginOrderViolations,
        () =>
          mutate([
            '          docker build -f Dockerfile',
            '          az acr login --name "${REGISTRY%%.*}"\n          docker build -f Dockerfile',
          ]),
      ],
      [
        'a push before the login',
        imagesLoginOrderViolations,
        () =>
          mutate([
            '          docker build -f config/otel-collector/Dockerfile -t "$REGISTRY/tayzu-otel-collector:$GITHUB_SHA" .\n',
            '          docker build -f config/otel-collector/Dockerfile -t "$REGISTRY/tayzu-otel-collector:$GITHUB_SHA" .\n          docker push "$REGISTRY/tayzu-otel-collector:$GITHUB_SHA"\n',
          ]),
      ],
      ['no CI check step', imagesCiCheckViolations, () => mutate([CHECK_STEP, ''])],
      [
        'a check on another name',
        imagesCiCheckViolations,
        () =>
          mutate([
            'select(.name == "Images (smoke, SBOM, vulnerability scan)")',
            'select(.name == "Images")',
          ]),
      ],
      [
        'a check that accepts any conclusion',
        imagesCiCheckViolations,
        () => mutate(['if [ "$conclusion" != "success" ]; then', 'if [ -z "$conclusion" ]; then']),
      ],
      [
        'the check after a build',
        imagesCiCheckViolations,
        () => mutate([CHECK_STEP, ''], [LOGIN_STEP, `${CHECK_STEP}${LOGIN_STEP}`]),
      ],
      [
        'a check step with continue-on-error',
        imagesCiCheckViolations,
        () =>
          mutate([
            '        shell: bash\n        env:\n          GH_TOKEN: ${{ github.token }}\n',
            '        continue-on-error: true\n        shell: bash\n        env:\n          GH_TOKEN: ${{ github.token }}\n',
          ]),
      ],
      [
        'a check step with an if:',
        imagesCiCheckViolations,
        () =>
          mutate([
            '        shell: bash\n        env:\n          GH_TOKEN: ${{ github.token }}\n',
            "        if: vars.SKIP_CI_CHECK != 'true'\n        shell: bash\n        env:\n          GH_TOKEN: ${{ github.token }}\n",
          ]),
      ],
      [
        'the token interpolated in run:',
        imagesCiCheckViolations,
        () =>
          mutate(
            ['        env:\n          GH_TOKEN: ${{ github.token }}\n', ''],
            ['conclusion="$(gh api', 'conclusion="$(GH_TOKEN=${{ github.token }} gh api'],
          ),
      ],
      [
        'an images job without checks: read',
        imagesCiCheckViolations,
        () => mutate(['      checks: read\n', '']),
      ],
    ],
  );
});

describe('Q118 a dispatch plans only from master (amends Q109, Q116)', () => {
  it("the plan job's if: keeps always(), vars.TAYZU_DEPLOY_ENABLED == 'true' and the needs.images.result tests, conjoined with (github.event_name == 'pull_request' || github.ref == 'refs/heads/master'), false for a workflow_dispatch from a non-master ref", () => {
    expect(onRealFile(planRefGuardViolations)).toEqual([]);
  });

  selfTest(
    {
      planRefGuard: planRefGuardViolations,
      enablement: enablementViolations,
      planDispatchImages: planDispatchImagesViolations,
    },
    [
      [
        'a plan with no ref guard (the reviewed finding)',
        planRefGuardViolations,
        () =>
          mutate([
            " && (github.event_name == 'pull_request' || github.ref == 'refs/heads/master')",
            '',
          ]),
      ],
      [
        'a guard that lets any dispatch through',
        planRefGuardViolations,
        () =>
          mutate([
            "(github.event_name == 'pull_request' || github.ref == 'refs/heads/master')",
            "(github.event_name == 'pull_request' || github.event_name == 'workflow_dispatch')",
          ]),
      ],
      [
        'a guard that skips the pull request plan',
        planRefGuardViolations,
        () =>
          mutate([
            "(github.event_name == 'pull_request' || github.ref == 'refs/heads/master')",
            "(github.ref == 'refs/heads/master')",
          ]),
      ],
      [
        'a guard joined by || to the other conditions',
        planRefGuardViolations,
        () =>
          mutate([
            "&& (github.event_name == 'pull_request' || github.ref",
            "|| (github.event_name == 'pull_request' || github.ref",
          ]),
      ],
      [
        'a guard that replaces the existing conditions',
        planRefGuardViolations,
        () =>
          mutate([
            "    if: always() && vars.TAYZU_DEPLOY_ENABLED == 'true' && needs.images.result != 'failure' && needs.images.result != 'cancelled' && (",
            '    if: (',
          ]),
      ],
    ],
  );
});

describe('049 task 2.1 the scope of a dispatch', () => {
  it('The first apply needs no image', () => {
    expect([...onRealFile(scopeInputViolations), ...onRealFile(firstApplyViolations)]).toEqual([]);
  });
  it('The first images are pushed without a deployment', () => {
    expect([...onRealFile(scopeInputViolations), ...onRealFile(firstImagesViolations)]).toEqual([]);
  });

  selfTest(
    {
      scopeInput: scopeInputViolations,
      firstApply: firstApplyViolations,
      firstImages: firstImagesViolations,
    },
    [
      [
        'a scope that defaults to images',
        scopeInputViolations,
        () => mutate(['        default: full\n', '        default: images\n']),
      ],
      [
        'a scope without infrastructure',
        scopeInputViolations,
        () => mutate(['          - infrastructure\n', '']),
      ],
      [
        'a free-text scope',
        scopeInputViolations,
        () =>
          mutate([
            '        type: choice\n        required: true\n        default: full',
            '        type: string\n        required: true\n        default: full',
          ]),
      ],
      [
        'the scope in an env:',
        scopeInputViolations,
        () =>
          mutate([
            '      PUBLIC_HOST: ${{ vars.PUBLIC_HOST }}',
            '      PUBLIC_HOST: ${{ vars.PUBLIC_HOST }}\n      SCOPE: ${{ inputs.scope }}',
          ]),
      ],
      [
        'the scope inside run:',
        scopeInputViolations,
        () =>
          mutate([
            '          tofu -chdir=infra plan',
            '          echo "${{ github.event.inputs.scope }}"\n          tofu -chdir=infra plan',
          ]),
      ],
      [
        'every input in an env:',
        scopeInputViolations,
        () =>
          mutate([
            '      PUBLIC_HOST: ${{ vars.PUBLIC_HOST }}',
            '      PUBLIC_HOST: ${{ vars.PUBLIC_HOST }}\n      INPUTS: ${{ toJSON(inputs) }}',
          ]),
      ],
      [
        'an images job in the infrastructure scope',
        firstApplyViolations,
        () => mutate([" && inputs.scope != 'infrastructure'", '']),
      ],
      [
        'an apply skipped with its skipped ancestor (no status function)',
        firstApplyViolations,
        () => mutate([" && !cancelled() && needs.plan.result == 'success'", '']),
      ],
      [
        'a plan that always needs the images',
        firstApplyViolations,
        () =>
          mutate([
            "(inputs.scope == 'infrastructure' && needs.images.result == 'skipped')",
            "(inputs.scope == 'infrastructure' && needs.images.result == 'success')",
          ]),
      ],
      [
        'image variables written in the infrastructure scope',
        firstApplyViolations,
        () =>
          mutate([
            "if: github.event_name == 'workflow_dispatch' && inputs.scope == 'full'",
            "if: github.event_name == 'workflow_dispatch'",
          ]),
      ],
      [
        'image variables never written',
        firstApplyViolations,
        () =>
          mutate([
            "if: github.event_name == 'workflow_dispatch' && inputs.scope == 'full'",
            "if: github.event_name == 'workflow_dispatch' && inputs.scope == 'images'",
          ]),
      ],
      [
        'a plan file uploaded in the full scope only',
        firstApplyViolations,
        () =>
          mutate([
            "        if: github.event_name == 'workflow_dispatch'\n        uses: actions/upload-artifact",
            "        if: github.event_name == 'workflow_dispatch' && inputs.scope == 'full'\n        uses: actions/upload-artifact",
          ]),
      ],
      [
        'an images scope that runs nothing',
        firstImagesViolations,
        () => mutate(["inputs.scope != 'infrastructure'", "inputs.scope == 'full'"]),
      ],
      [
        'a plan in the images scope',
        firstImagesViolations,
        () => mutate(["(inputs.scope == 'full' && needs", "(inputs.scope != 'x' && needs"]),
      ],
    ],
  );
});

describe('049 task 2.2 the conditions over every scope and result', () => {
  it('A failed plan never reaches the apply', () => {
    expect(onRealFile(resultTableViolations)).toEqual([]);
    expect(onRealFile(conditionSyntaxViolations)).toEqual([]);
  });
  it("A dispatched plan requires CI's IaC job for its commit, before the Azure login", () => {
    expect(onRealFile(planCiCheckViolations)).toEqual([]);
  });

  const PLAN_CHECK =
    "      - name: Require the CI IaC job to have concluded success for this commit\n        if: github.event_name == 'workflow_dispatch'\n";
  selfTest(
    {
      resultTable: resultTableViolations,
      conditionSyntax: conditionSyntaxViolations,
      planCiCheck: planCiCheckViolations,
    },
    [
      [
        'an apply after any plan result',
        resultTableViolations,
        () => mutate([" && needs.plan.result == 'success'", '']),
      ],
      [
        'an apply after a cancelled plan',
        resultTableViolations,
        () => mutate(["needs.plan.result == 'success'", "needs.plan.result != 'failure'"]),
      ],
      [
        'an apply in a cancelled run',
        resultTableViolations,
        () =>
          mutate([
            "!cancelled() && needs.plan.result == 'success'",
            "always() && needs.plan.result == 'success'",
          ]),
      ],
      [
        'an apply off master',
        resultTableViolations,
        () =>
          mutate([
            "needs: plan\n    if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/master' &&",
            "needs: plan\n    if: github.event_name == 'workflow_dispatch' &&",
          ]),
      ],
      [
        'an apply on a pull request',
        resultTableViolations,
        () =>
          mutate([
            "needs: plan\n    if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/master' &&",
            'needs: plan\n    if:',
          ]),
      ],
      [
        'an apply while the workflow is not enabled',
        resultTableViolations,
        () =>
          mutate([
            "vars.TAYZU_DEPLOY_ENABLED == 'true' && !cancelled() && needs.plan",
            '!cancelled() && needs.plan',
          ]),
      ],
      [
        'a full plan without its images',
        resultTableViolations,
        () =>
          mutate([
            "(inputs.scope == 'full' && needs.images.result == 'success')",
            "inputs.scope == 'full'",
          ]),
      ],
      [
        'no plan on a pull request',
        resultTableViolations,
        () => mutate(["(github.event_name == 'pull_request' || (inputs.scope", '((inputs.scope']),
      ],
      [
        'a release without a successful apply',
        resultTableViolations,
        () => mutate([" && needs.apply.result == 'success'", '']),
      ],
      [
        'a release without its images',
        resultTableViolations,
        () =>
          mutate([
            "needs.apply.result == 'success' && needs.images.result == 'success'",
            "needs.apply.result == 'success'",
          ]),
      ],
      [
        'a condition the evaluator cannot read',
        resultTableViolations,
        () => mutate(["needs.plan.result == 'success'", "contains(needs.*.result, 'success')"]),
      ],
      [
        'an unquoted condition that starts with !',
        conditionSyntaxViolations,
        () =>
          mutate([
            'needs: plan\n    if: github.event_name',
            'needs: plan\n    if: !cancelled() && github.event_name',
          ]),
      ],
      [
        'a plan without checks: read',
        planCiCheckViolations,
        () =>
          mutate([
            '      checks: read\n      id-token: write\n    env:\n      ARM_USE_AZUREAD',
            '      id-token: write\n    env:\n      ARM_USE_AZUREAD',
          ]),
      ],
      [
        'a plan that checks another CI job',
        planCiCheckViolations,
        () => mutate(['"IaC checks (OpenTofu, TFLint, Checkov)"', '"IaC checks"']),
      ],
      [
        'a plan that checks CI in the full scope only',
        planCiCheckViolations,
        () => mutate([PLAN_CHECK, PLAN_CHECK.replace(/\n$/, " && inputs.scope == 'full'\n")]),
      ],
      [
        'a plan that checks the merge commit of a pull request',
        planCiCheckViolations,
        () => mutate([PLAN_CHECK, PLAN_CHECK.replace(/ {8}if: .*\n/, '')]),
      ],
      [
        'a plan check whose failure is ignored',
        planCiCheckViolations,
        () => mutate([PLAN_CHECK, `${PLAN_CHECK}        continue-on-error: true\n`]),
      ],
      [
        'a plan check after the Azure login',
        planCiCheckViolations,
        () =>
          mutate([
            PLAN_CHECK,
            `      - name: Early login\n        uses: azure/login@a641126d1b8aa4d1fa005f4f92df94a3a4c4c906\n${PLAN_CHECK}`,
          ]),
      ],
      [
        'an Azure login that runs after a failed check',
        planCiCheckViolations,
        () =>
          mutate([
            '      - name: Azure login (OIDC, the plan identity)\n',
            '      - name: Azure login (OIDC, the plan identity)\n        if: always()\n',
          ]),
      ],
    ],
  );
});

describe('049 task 2.4 the public logs', () => {
  it('The public logs show no address and no resource definition', () => {
    expect(onRealFile(publicLogsViolations)).toEqual([]);
  });

  const OUTPUT_NONE = '"$RESOURCE_GROUP" --output none';
  selfTest({ publicLogs: publicLogsViolations }, [
    ...SECRET_PLAN_VARIABLES.map((name): Mutation => {
      const reference = `TF_VAR_${name.toUpperCase()}`;
      return [
        `${name} from a variable`,
        publicLogsViolations,
        () => mutate([`secrets.${reference}`, `vars.${reference}`]),
      ];
    }),
    [
      'an address in the workflow env:',
      publicLogsViolations,
      () =>
        mutate([
          '\nenv:\n',
          '\nenv:\n  TF_VAR_alert_owner_email: ${{ secrets.TF_VAR_ALERT_OWNER_EMAIL }}\n',
        ]),
    ],
    [
      'an address in the apply job',
      publicLogsViolations,
      () =>
        mutate([
          '      TF_VAR_database_administrator_password:',
          '      TF_VAR_alert_gsoc_email: ${{ secrets.TF_VAR_ALERT_GSOC_EMAIL }}\n      TF_VAR_database_administrator_password:',
        ]),
    ],
    ...[
      'job update --name tayzu-migrate',
      'job update --name "$job"',
      'update --name tayzu-otel-collector',
      'update --name tayzu-api',
    ].flatMap((call): Mutation[] => {
      const from = `az containerapp ${call} --resource-group ${OUTPUT_NONE}`;
      return [
        [
          `${call} that prints the resource`,
          publicLogsViolations,
          () => mutate([from, from.replace(' --output none', '')]),
        ],
        [
          `${call} that prints JSON`,
          publicLogsViolations,
          () => mutate([from, from.replace('none', 'json')]),
        ],
      ];
    }),
  ]);
});

// ---------------------------------------------------------------------------
// 049 task 3.6 (Q32): the release prints the evidence its gates ask for. The job's own
// `run:` blocks run with stand-ins for `az`, `yq`, `curl` and `sleep`, which reach nothing.
// ---------------------------------------------------------------------------

const YQ_VERSION = 'yq (https://github.com/mikefarah/yq/) version v4.99.7';
const SMOKE_BODY = 'smoke-body-canary';

const RELEASE_STUBS: Record<string, string> = {
  // An environment without the GitHub App has no integrations worker, so Azure does not find it.
  az: `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$STUB_DIR/calls"
case "$*" in
  *${INTEGRATIONS_WORKER.app}*)
    if [ "$STUB_WORKER" != present ]; then echo 'ERROR: (ResourceNotFound)' >&2; exit 3; fi ;;
  *${WORKFLOWS_WORKER.app}*)
    if [ "$STUB_WORKFLOWS" != present ]; then echo 'ERROR: (ResourceNotFound)' >&2; exit 3; fi ;;
esac
case "$*" in
  *'job execution show'*)
    head -n 1 "$STUB_DIR/statuses"
    if [ "$(wc -l <"$STUB_DIR/statuses")" -gt 1 ]; then sed -i 1d "$STUB_DIR/statuses"; fi ;;
  *'job start'*) echo tayzu-migrate-execution ;;
  *) echo 'properties: {}' ;;
esac
`,
  yq: `#!/usr/bin/env bash
case "$1" in --version | -V) echo '${YQ_VERSION}' ;; esac
`,
  sleep: '#!/usr/bin/env bash\n',
  // What curl does with the options a smoke request can use.
  curl: `#!/usr/bin/env bash
output='' format='' fail=''
while [ $# -gt 0 ]; do
  case "$1" in
    --output) output="$2"; shift ;;
    --output=*) output="\${1#*=}" ;;
    --write-out) format="$2"; shift ;;
    --write-out=*) format="\${1#*=}" ;;
    --fail | --fail-with-body) fail=1 ;;
    --*) ;;
    -*)
      case "$1" in *f*) fail=1 ;; esac
      case "$1" in *o) output="$2"; shift ;; *w) format="$2"; shift ;; esac ;;
  esac
  shift
done
if [ -n "$output" ]; then echo '${SMOKE_BODY}' >"$output"; else echo '${SMOKE_BODY}'; fi
format="\${format//'%{http_code}'/$STUB_HTTP_STATUS}"
printf '%b' "\${format//'%{response_code}'/$STUB_HTTP_STATUS}"
if [ -n "$fail" ] && [ "$STUB_HTTP_STATUS" -ge 400 ]; then
  echo "curl: (22) The requested URL returned error: $STUB_HTTP_STATUS" >&2
  exit 22
fi
`,
};

interface ReleaseRun {
  /** The workflow; the real one by default. */
  text?: string;
  /** What an expression that reads `github_app_enabled` gives; unset by default. */
  githubApp?: string;
  /** Whether Azure answers for the integrations worker; by default, only with the App. */
  workerAnswers?: boolean;
  /** Whether Azure answers for the workflows worker, which every environment has. */
  workflowsAnswers?: boolean;
}

/** `vars.X`, `needs.<job>.outputs.x` or `steps.<id>.outputs.x` that reads the App's switch. */
const SWITCH_REF = new RegExp(`\\b(?:vars|needs|steps)\\.[\\w.-]*${GITHUB_SWITCH}\\b`, 'gi');

/** The `env` of a step that is a literal or the App's switch, the step's own first. */
function releaseEnv(job: YamlNode, step: YamlNode, githubApp: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const entry of [job, step].flatMap((scope) => child(scope, 'env')?.children ?? [])) {
    const expression = /^\$\{\{\s*(.*?)\s*\}\}$/.exec(entry.value)?.[1];
    if (expression === undefined) env[entry.key ?? ''] = unquote(entry.value);
    else if (expression.replace(SWITCH_REF, '') === '') env[entry.key ?? ''] = githubApp;
    else if (expression.search(SWITCH_REF) >= 0) {
      throw new Error(`unsupported use of the switch: ${entry.value}`);
    }
  }
  return env;
}

/**
 * Runs the release job's `run:` blocks in order, up to the first that fails, as GitHub does;
 * `calls` are the arguments of each `az`.
 */
function runRelease(
  statuses: readonly string[],
  httpStatus = 200,
  options: ReleaseRun = {},
): { ok: boolean; log: string; calls: string[] } {
  const text = options.text ?? readFileSync(WORKFLOW_PATH, 'utf8');
  const githubApp = options.githubApp ?? '';
  const workerAnswers = options.workerAnswers ?? githubApp === 'true';
  const release = releaseJob(parseYaml(text));
  if (typeof release === 'string') throw new Error(release);
  const switches = Object.fromEntries(
    [...text.matchAll(SWITCH_REF)].map((match) => [match[0], githubApp]),
  );
  const dir = mkdtempSync(join(tmpdir(), 'tayzu-release-'));
  try {
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    for (const [name, text] of Object.entries(RELEASE_STUBS)) {
      writeFileSync(join(bin, name), text, { mode: 0o755 });
    }
    writeFileSync(join(dir, 'statuses'), `${statuses.join('\n')}\n`);
    let log = '';
    const calls = (): string[] =>
      existsSync(join(dir, 'calls'))
        ? readFileSync(join(dir, 'calls'), 'utf8').trimEnd().split('\n')
        : [];
    for (const step of stepsOf(release)) {
      const run = runOf(step);
      if (run === '') continue;
      const own = releaseEnv(release, step, githubApp);
      const env = Object.entries(own).map(([name, value]) => [`env.${name}`, value]);
      const runs = evaluateCondition(normalizeExpression(textOf(child(step, 'if'))), {
        values: { ...switches, ...(Object.fromEntries(env) as Record<string, string>) },
        status: { always: true, cancelled: false, failure: false, success: true },
      });
      if (!runs) continue;
      const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', run], {
        encoding: 'utf8',
        timeout: 30_000,
        env: {
          ...own,
          PATH: `${bin}:${process.env['PATH'] ?? ''}`,
          STUB_DIR: dir,
          STUB_HTTP_STATUS: String(httpStatus),
          STUB_WORKER: workerAnswers ? 'present' : 'absent',
          STUB_WORKFLOWS: (options.workflowsAnswers ?? true) ? 'present' : 'absent',
          RUNNER_TEMP: dir,
          GITHUB_STEP_SUMMARY: join(dir, 'summary'),
          REGISTRY: 'registry.example',
          RESOURCE_GROUP: 'group',
          PUBLIC_HOST: 'host.example',
          APP_DIGEST: 'sha256:a',
          SIDECAR_DIGEST: 'sha256:b',
          COLLECTOR_DIGEST: 'sha256:c',
        },
      });
      log += `${result.stdout}${result.stderr}`;
      if (result.status !== 0) return { ok: false, log, calls: calls() };
    }
    return { ok: true, log, calls: calls() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const mentions = (log: string, word: string): number =>
  [...log.matchAll(new RegExp(`\\b${word}\\b`, 'g'))].length;

describe('049 task 3.6 the release prints the evidence of its gates (Q32)', () => {
  it('prints the version of yq', () => {
    const { ok, log } = runRelease(['Succeeded']);
    expect(ok, log).toBe(true);
    expect(log).toContain(YQ_VERSION);
  });

  it('prints each distinct status of the migration execution once', () => {
    const { ok, log } = runRelease([
      'Unknown',
      'Processing',
      'Processing',
      'Running',
      'Running',
      'Running',
      'Succeeded',
    ]);
    expect(ok, log).toBe(true);
    for (const status of ['Unknown', 'Processing', 'Running', 'Succeeded']) {
      expect(mentions(log, status), status).toBe(1);
    }
  });

  it('prints the status that stops the release', () => {
    const { ok, log } = runRelease(['Running', 'Degraded']);
    expect(ok).toBe(false);
    expect(mentions(log, 'Running')).toBe(1);
    expect(mentions(log, 'Degraded')).toBeGreaterThan(0);
  });

  it('prints the HTTP status of the smoke request and discards its body', () => {
    const { ok, log } = runRelease(['Succeeded'], 200);
    expect(ok, log).toBe(true);
    expect(mentions(log, '200')).toBe(1);
    expect(log).not.toContain(SMOKE_BODY);
  });

  it.each([404, 503])('still fails on HTTP %i, with the status and no body', (status) => {
    const { ok, log } = runRelease(['Succeeded'], status);
    expect(ok).toBe(false);
    expect(mentions(log, String(status))).toBeGreaterThan(0);
    expect(log).not.toContain(SMOKE_BODY);
  });
});

// ---------------------------------------------------------------------------
// 004 task 9.3 (D11), 006 task 10.4 (D1): the release gives each worker the API's image.
// ---------------------------------------------------------------------------
//
// "A deployment gives the worker the same image, by digest, after the migration and with the
// API", and only an environment with `github_app_enabled` has the worker of
// integrations; the one of workflows is in every environment. `digestViolations` and
// `migrationOrderViolations` already hold for every app that the release updates: the digests,
// `--yaml`, after the migration and the jobs, before the smoke request. Where the release takes
// the switch from is open, as long as the expression names `github_app_enabled`.

function releaseViolationsOf({ app: worker, identity }: WorkerInfra, text: string): string[] {
  const root = parseYaml(text);
  const release = releaseJob(root);
  if (typeof release === 'string') return [release];
  const violations = [...digestViolations(text), ...migrationOrderViolations(text)];
  const calls = azCalls(release).filter((c) => c.kind === 'update');
  const updatesOf = (app: string): { position: number; file: string }[] =>
    calls.flatMap((c) =>
      c.targets
        .filter((t) => t.name === app)
        .map((t) => ({ position: c.position, file: pathNorm(t.file ?? '') })),
    );
  const updates = updatesOf(worker);
  const [update] = updates;
  if (update === undefined || updates.length !== 1) {
    return [...violations, `${worker} is updated ${String(updates.length)} times, not once`];
  }
  const collector = updatesOf(COLLECTOR_APP)[0];
  if (collector !== undefined && update.position < collector.position) {
    violations.push(`${worker} is updated before ${COLLECTOR_APP}, which it sends telemetry to`);
  }

  const showOf = (target: { position: number; file: string }): Show | undefined =>
    shows(release)
      .filter((s) => s.file === target.file && s.position < target.position)
      .pop();
  const show = showOf(update);
  if (show === undefined || !show.names.includes(worker) || show.output !== 'yaml') {
    violations.push(`the YAML of ${worker} is not the one az containerapp show gives for it`);
  }
  const from = show?.position ?? -1;
  const containers = imageSettings(root, release)
    .filter((s) => pathNorm(s.file) === update.file)
    .filter((s) => s.position > from && s.position < update.position)
    .map((s) => s.container)
    .sort();
  if (containers.join() !== [SIDECAR_CONTAINER, identity].sort().join()) {
    violations.push(`the YAML of ${worker} gives an image to [${containers.join(', ')}]`);
  }

  const all = strips(release);
  const stripped = strippedFrom(all, update.file, from, update.position);
  const api = updatesOf(API_APP)[0];
  const required = new Set([SECRETS_PATH]);
  if (api !== undefined) {
    const shown = showOf(api)?.position ?? -1;
    for (const path of strippedFrom(all, api.file, shown, api.position)) required.add(path);
  }
  const kept = [...required].filter((path) => !stripped.has(path)).sort();
  if (kept.length > 0) violations.push(`the YAML of ${worker} keeps ${kept.join(', ')}`);
  return violations;
}

const workerReleaseViolations = (text: string): string[] =>
  WORKERS.flatMap((worker) => releaseViolationsOf(worker, text));

const updated = (calls: string[], app: string): boolean =>
  calls.some((call) => call.startsWith('containerapp update ') && call.includes(`${app} `));

/** Runs the release in an environment with the App, without it, and with a worker that fails. */
function workerSwitchViolations(text: string): string[] {
  const violations: string[] = [];

  const enabled = runRelease(['Succeeded'], 200, { text, githubApp: 'true' });
  if (!enabled.ok) violations.push(`with the App the release fails: ${enabled.log}`);
  if (!updated(enabled.calls, INTEGRATIONS_WORKER.app)) {
    violations.push('with the App the release does not update the worker');
  }
  for (const githubApp of ['false', '']) {
    const without = runRelease(['Succeeded'], 200, { text, githubApp });
    const label = `with the switch '${githubApp}'`;
    if (!without.ok) violations.push(`${label} the release fails: ${without.log}`);
    if (!updated(without.calls, API_APP)) violations.push(`${label} the API is not updated`);
    if (updated(without.calls, INTEGRATIONS_WORKER.app))
      violations.push(`${label} the worker is updated`);
  }
  // A worker left on the old image, after the migration, must not look like a good release.
  const failing = runRelease(['Succeeded'], 200, { text, githubApp: 'true', workerAnswers: false });
  if (failing.ok) violations.push('with the App a worker that cannot be updated goes unnoticed');
  return violations;
}

/** Runs the release with the App and without it: neither changes the workflows worker. */
function workflowsWorkerViolations(text: string): string[] {
  const violations: string[] = [];
  for (const githubApp of ['true', 'false', '']) {
    const label = `with the switch '${githubApp}'`;
    const { ok, log, calls } = runRelease(['Succeeded'], 200, { text, githubApp });
    if (!ok) violations.push(`${label} the release fails: ${log}`);
    if (!updated(calls, WORKFLOWS_WORKER.app)) {
      violations.push(`${label} the release does not update the workflows worker`);
    }
    const failing = runRelease(['Succeeded'], 200, { text, githubApp, workflowsAnswers: false });
    if (failing.ok) violations.push(`${label} a worker that cannot be updated goes unnoticed`);
  }
  return violations;
}

function githubIdViolations(text: string): string[] {
  const root = parseYaml(text);
  const plan = single(root, 'plan-');
  if (typeof plan === 'string') return [plan];
  const entries = envEntries(root, plan);
  const violations = Object.values(GITHUB_PLAIN_VARIABLES).flatMap((name) => {
    const expected = `\${{ vars.TF_VAR_${name.toUpperCase()} }}`;
    const own = entries.filter((e) => e.key === `TF_VAR_${name}`).map((e) => squash(e.value));
    return own.length === 1 && own[0] === expected
      ? []
      : [`the plan job does not read TF_VAR_${name} once from ${expected}`];
  });
  // GitHub refuses a variable or a secret whose name starts with GITHUB_.
  for (const match of text.matchAll(/\b(?:vars|secrets)\.(GITHUB_\w+)/gi)) {
    if (match[1] !== 'GITHUB_TOKEN') violations.push(`${match[0]} cannot exist on GitHub`);
  }
  return violations;
}

describe('004 task 9.3 and 006 task 10.4 the release updates the workers', () => {
  it('A deployment gives each worker the same image, by digest, after the migration and with the API', () => {
    expect(onRealFile(workerReleaseViolations)).toEqual([]);
  });

  it('Without github_app_enabled the release updates no integrations worker, and with it a worker that fails stops the release', () => {
    expect(onRealFile(workerSwitchViolations)).toEqual([]);
  }, 30_000);

  it('With github_app_enabled or without it the release updates the workflows worker, and one that fails stops the release', () => {
    expect(onRealFile(workflowsWorkerViolations)).toEqual([]);
  }, 30_000);

  it("the plan reads the three ids of the App from the environment's variables", () => {
    expect(onRealFile(githubIdViolations)).toEqual([]);
  });

  const UPDATE =
    'az containerapp update --name tayzu-integrations-worker --resource-group "$RESOURCE_GROUP" --output none \\\n            --yaml "$RUNNER_TEMP/revisions/tayzu-integrations-worker.yaml"\n';
  const WORKFLOWS_UPDATE = UPDATE.replaceAll('integrations-worker', 'workflows-worker');
  const WORKFLOWS_STEP = '      - name: Update the worker of workflows\n';
  const WORKER_IMAGE = 'select(.name == "integrations-worker")).image = strenv(APP_IMAGE)';
  const CONDITION = "        if: needs.plan.outputs.github_app_enabled == 'true'\n";
  const GUARD = `if [ "$WORKER_ENABLED" = 'true' ]; then`;
  selfTest(
    {
      workerRelease: workerReleaseViolations,
      workerSwitch: workerSwitchViolations,
      workflowsWorker: workflowsWorkerViolations,
      githubIds: githubIdViolations,
    },
    [
      ['no update of the worker', workerReleaseViolations, () => mutate([UPDATE, 'true\n'])],
      [
        'the worker updated twice',
        workerReleaseViolations,
        () => mutate([UPDATE, `${UPDATE}          ${UPDATE}`]),
      ],
      [
        'the worker updated before the migration',
        workerReleaseViolations,
        () =>
          mutate(
            [UPDATE, 'true\n'],
            [
              '          az containerapp job update --name tayzu-migrate',
              `          ${UPDATE}          az containerapp job update --name tayzu-migrate`,
            ],
          ),
      ],
      [
        'the worker given the image of Cerbos',
        workerReleaseViolations,
        () => mutate([WORKER_IMAGE, WORKER_IMAGE.replace('APP_IMAGE', 'SIDECAR_IMAGE')]),
      ],
      [
        'the worker left on its old image',
        workerReleaseViolations,
        () => mutate([WORKER_IMAGE, WORKER_IMAGE.replace('integrations-worker', 'api')]),
      ],
      [
        'the YAML of the API used for the worker',
        workerReleaseViolations,
        () => mutate(['show --name tayzu-integrations-worker', 'show --name tayzu-api']),
      ],
      [
        'the worker updated in every environment',
        workerSwitchViolations,
        () => mutate([CONDITION, ''], [GUARD, 'if true; then']),
      ],
      [
        'the worker updated only without the App',
        workerSwitchViolations,
        () => mutate([CONDITION, CONDITION.replace('==', '!=')]),
      ],
      [
        'a failed update of the worker ignored',
        workerSwitchViolations,
        () =>
          mutate(
            [UPDATE, UPDATE.replace(/\n$/, ' || true\n')],
            [
              '--output yaml > "$RUNNER_TEMP/revisions/tayzu-integrations-worker.yaml"',
              '--output yaml > "$RUNNER_TEMP/revisions/tayzu-integrations-worker.yaml" || true',
            ],
          ),
      ],
      [
        'no update of the workflows worker',
        workerReleaseViolations,
        () => mutate([WORKFLOWS_UPDATE, 'true\n']),
      ],
      [
        'the image of the workflows worker given to another container',
        workerReleaseViolations,
        () => mutate(['select(.name == "workflows-worker")', 'select(.name == "api")']),
      ],
      [
        'the workflows worker updated only with the App',
        workflowsWorkerViolations,
        () => mutate([WORKFLOWS_STEP, `${WORKFLOWS_STEP}${CONDITION}`]),
      ],
      [
        'a failed update of the workflows worker ignored',
        workflowsWorkerViolations,
        () =>
          mutate(
            [WORKFLOWS_UPDATE, WORKFLOWS_UPDATE.replace(/\n$/, ' || true\n')],
            [
              '--output yaml > "$RUNNER_TEMP/revisions/tayzu-workflows-worker.yaml"',
              '--output yaml > "$RUNNER_TEMP/revisions/tayzu-workflows-worker.yaml" || true',
            ],
          ),
      ],
      ...Object.values(GITHUB_PLAIN_VARIABLES).flatMap((name): Mutation[] => {
        const reference = `vars.TF_VAR_${name.toUpperCase()}`;
        return [
          [
            `${name} from a secret`,
            githubIdViolations,
            () => mutate([reference, reference.replace('vars', 'secrets')]),
          ],
          [
            `${name} from a name that GitHub refuses`,
            githubIdViolations,
            () => mutate([reference, `vars.${name.toUpperCase()}`]),
          ],
        ];
      }),
    ],
  );
});

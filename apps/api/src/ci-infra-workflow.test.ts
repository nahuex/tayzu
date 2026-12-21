/**
 * `046` task 1.4 (design D1, D2 and D15; Resolved decisions Q22, Q24 and N15): the
 * `infra` job of `.github/workflows/ci.yml` and the IaC step of
 * `scripts/ci/local.sh`.
 *
 * Both files are outside every package, so, like `ci-e2e-workflow.test.ts` and
 * `identity-maintenance-workflow.test.ts`, this text test lives in `apps/api/src`
 * and reads the workflow with the shared reader of `__fixtures__/workflow-yaml.ts`
 * (D15).
 *
 * ## Contract (red phase: neither the job, the script nor the local step exists yet)
 *
 * `.github/workflows/ci.yml` gains a job keyed `infra`, on an `ubuntu-*` runner:
 *
 * - It runs on every change to `infra/`: the workflow keeps its `push` and
 *   `pull_request` triggers (any `paths` filter covers `infra/**`, any
 *   `paths-ignore` leaves it out), and neither the job nor its check step has an
 *   `if:` or `continue-on-error`, or a changed-files action that could skip it.
 * - Its effective `permissions` are exactly `contents: read`.
 * - No Azure login: no `azure/login`, no `az login`, no `id-token` permission, no
 *   `AZURE_*` or `ARM_*` variable in any `env` it sees, and no `secrets.*`. The
 *   checks run with `tofu init -backend=false`, so they need no cloud access.
 * - Every `uses:` is pinned by a 40-character commit SHA; the checkout is the one the
 *   other jobs pin, with `persist-credentials: false`. The only local action allowed
 *   is the shared `./.github/actions/setup`, whose own actions are pinned.
 * - A step whose `run:` is exactly `bash scripts/ci/infra-check.sh`, after the
 *   checkout.
 * - The tools come only through that script (binaries verified by SHA-256, the
 *   Checkov image by digest; see `infra-check-script.test.ts`). No job of the
 *   workflow installs OpenTofu, TFLint or Checkov any other way: no wrapper action
 *   (`opentofu/setup-opentofu`, `hashicorp/setup-terraform`,
 *   `terraform-linters/setup-tflint`, `bridgecrewio/checkov-action`), pinned or not
 *   (D2: "never through third-party wrapper actions"), no `pip`/`pipx`/`uv`
 *   install of Checkov, no package-manager install, no `curl`/`wget` of a tool
 *   outside the script, no `tflint --init`, and no Checkov image by tag.
 *
 * `scripts/ci/local.sh` gains a blocking `step "<desc>" bash
 * "$SCRIPT_DIR/infra-check.sh"` (through `step`, not `advisory_step`, as the CI job
 * is blocking).
 *
 * ## `046` task 2.7 (design D7, N14, Q48): the `image` job
 *
 * The requirement "One image runs the API and every job"
 * (`specs/platform-deployment/spec.md`): "CI MUST build both images, start them against
 * the local stack, record a software bill of materials for each, fail when the bill of
 * materials cannot be produced, and fail on a high or critical vulnerability that has a
 * fixed version unless an audited waiver names it." D7: "an `image` job builds both, runs
 * `scripts/ci/image-smoke.sh` against the local stack [...], runs Syft over each image
 * (`scripts/ci/syft.sh` gains a source argument, since it scans `dir:.` only), and fails,
 * with no SKIP, when Syft cannot run (N14)"; Q48: Grype "over each image's SBOM in the
 * `image` job".
 *
 * Red phase: neither the job nor the local step exists, and `syft.sh` has no source
 * argument. `.github/workflows/ci.yml` gains a job keyed `image`, on an `ubuntu-*` runner
 * (Docker, `jq` and `openssl`, which `image-smoke.sh` needs, come with GitHub's Ubuntu
 * image; PostgreSQL is started by the script itself):
 *
 * - Prerequisites: `actions/checkout` first, the one the other jobs pin, with
 *   `persist-credentials: false`; then `./.github/actions/setup` (Node and `pnpm install`,
 *   since `image-smoke.sh` runs `pnpm db:migrate` from source), before the smoke.
 * - Exactly one step whose `run:` is exactly `bash scripts/ci/image-smoke.sh`. It builds
 *   `tayzu-api:smoke` and `tayzu-cerbos-sidecar:smoke` (the script's defaults; a
 *   `SMOKE_API_IMAGE` or `SMOKE_SIDECAR_IMAGE` the job sets replaces them). The job never
 *   overrides the pinned `SMOKE_PROBE_IMAGE` or `SMOKE_PG_IMAGE`.
 * - After the smoke, `scripts/ci/syft.sh` once per image, each call a line exactly
 *   `bash scripts/ci/syft.sh <sbom path> <source>`, the source being the image
 *   (`<image>` or `docker:<image>`), the two SBOM paths distinct. `${{ env.X }}`, `$X` and
 *   `$RUNNER_TEMP` are resolved against the env the step sees before comparing.
 * - After each syft call, an `actions/upload-artifact` step (the one the other jobs pin by
 *   commit SHA) whose `path` lists that SBOM, never with `if-no-files-found: ignore`.
 * - After both syft calls, exactly one call `bash scripts/ci/image-scan.sh <sbom>...`
 *   whose arguments are exactly the two paths syft wrote.
 * - No SKIP: the scripts fail in CI through `cannot_run` when `GITHUB_ACTIONS=true`, so no
 *   job `if:` or `continue-on-error`; no `if:`, `continue-on-error` or `shell:` on the
 *   smoke, syft and scan steps (an upload may run on `always()` or `!cancelled()`); no `||`
 *   or `set +e` on their lines; no `GITHUB_ACTIONS` in any env mapping the job sees or in
 *   any `run:` of the job (an assignment, `unset`, `env -u` or a `$GITHUB_ENV` write).
 * - The hardening of the infra job: effective `permissions` exactly `contents: read`, no
 *   Azure login, no `id-token`, no `AZURE_*`/`ARM_*`, no `secrets.*`, every action pinned
 *   by a 40-character SHA, the workflow running on every push and pull request.
 * - Syft and Grype run only through the scripts: no `anchore/*` action, no download,
 *   package-manager install or image of either in any job, and no `syft` or `grype`
 *   command in the image job outside the script lines.
 * - The repo SBOM job `sbom` is unchanged: `syft.sh` with its output path only.
 *
 * `scripts/ci/local.sh` gains exactly one blocking `step "<desc>" <function>` (not
 * `advisory_step`) whose function, defined in `local.sh`, runs
 * `bash "$SCRIPT_DIR/image-smoke.sh" || return` (so the smoke's SKIP, 77, or failure ends
 * the step), then `bash "$SCRIPT_DIR/syft.sh" <sbom> <source>` for each image and
 * `bash "$SCRIPT_DIR/image-scan.sh"` with exactly those SBOM paths, each of those calls
 * ending in `|| return` (or `|| return $?`) unless it is the function's last line. The
 * existing `step "syft (SBOM)" bash "$SCRIPT_DIR/syft.sh"` stays as is.
 *
 * The behaviour of the `syft.sh` source argument is in `syft-script.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  PINNED_ACTION,
  type YamlNode,
  child,
  isSkippable,
  jobOf,
  jobsOf,
  listOf,
  normalizeExpression,
  parseYaml,
  runOf,
  stepsOf,
  stripComment,
  textOf,
  triggerNode,
  unquote,
  usesOf,
  withOf,
} from './__fixtures__/workflow-yaml.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const WORKFLOW_PATH = join(repoRoot, '.github', 'workflows', 'ci.yml');
const SETUP_ACTION_PATH = join(repoRoot, '.github', 'actions', 'setup', 'action.yml');
const LOCAL_SH_PATH = join(repoRoot, 'scripts', 'ci', 'local.sh');

const INFRA_JOB = 'infra';
const INFRA_CHECK_RUN = 'bash scripts/ci/infra-check.sh';
const SETUP_ACTION = './.github/actions/setup';

/** Files under `infra/` that a change can touch; each must trigger the workflow. */
const INFRA_PROBES = [
  'infra/main.tf',
  'infra/versions.tf',
  'infra/.terraform.lock.hcl',
  'infra/modules/network/main.tf',
  'infra/environments/sandbox.tfvars.json',
  'infra/__fixtures__/checkov/policy.yaml',
];

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

function workflow(): YamlNode {
  return parseYaml(read(WORKFLOW_PATH));
}

function infraJob(): YamlNode | undefined {
  return jobOf(workflow(), INFRA_JOB);
}

/** The infra job, failing the case with a clear message when it is missing. */
function requireInfraJob(): YamlNode {
  const job = infraJob();
  expect(job, `ci.yml has a job keyed "${INFRA_JOB}"`).toBeDefined();
  return job ?? parseYaml('');
}

function isCheckout(step: YamlNode): boolean {
  return usesOf(step).startsWith('actions/checkout@');
}

function isInfraCheck(step: YamlNode): boolean {
  return runOf(step).trim() === INFRA_CHECK_RUN;
}

/** The raw text of a top-level job of `text`, from its key to the next job's key. */
function jobText(text: string, key: string): string {
  const start = text.indexOf(`\n  ${key}:\n`);
  if (start === -1) return '';
  const next = /\n {2}[A-Za-z0-9_-]+:\n/g;
  next.lastIndex = start + 1;
  const end = next.exec(text)?.index ?? text.length;
  return text.slice(start, end);
}

/** Every `env` mapping a step of `job` sees: the workflow's, the job's and each step's. */
function envMappings(root: YamlNode, job: YamlNode): YamlNode[] {
  return [
    child(root, 'env'),
    child(job, 'env'),
    ...stepsOf(job).map((s) => child(s, 'env')),
  ].filter((env): env is YamlNode => env !== undefined);
}

/** A `permissions` node as `scope: level` pairs; a scalar (`read-all`, `{}`) is kept as is. */
function permissionGrants(node: YamlNode | undefined): string[] {
  if (node === undefined) return [];
  if (node.value !== '') return [node.value];
  return node.children.map((c) => `${String(c.key)}: ${c.value}`);
}

// ---------------------------------------------------------------------------
// Rules. Each returns its violations; none means it holds.
// ---------------------------------------------------------------------------

/** A GitHub `paths` glob as a regular expression (`**` any depth, `*` one segment). */
function globToRegExp(glob: string): RegExp {
  let source = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob.charAt(i);
    if (ch === '*' && glob.charAt(i + 1) === '*') {
      source += '.*';
      i += 1;
      if (glob.charAt(i + 1) === '/') i += 1;
    } else if (ch === '*') {
      source += '[^/]*';
    } else if (ch === '?') {
      source += '[^/]';
    } else {
      source += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

/** Whether a `paths` list (with `!` negations, last match wins) selects `file`. */
function pathsSelect(patterns: readonly string[], file: string): boolean {
  let selected = false;
  for (const pattern of patterns) {
    const negated = pattern.startsWith('!');
    if (globToRegExp(negated ? pattern.slice(1) : pattern).test(file)) selected = !negated;
  }
  return selected;
}

/** The workflow runs on pushes and pull requests, whatever probed file they change. */
function triggerViolations(root: YamlNode, probes: readonly string[] = INFRA_PROBES): string[] {
  const on = triggerNode(root);
  if (on === undefined) return ['the workflow has no on: triggers'];
  const inline = listOf(on);
  const events = inline.length > 0 ? inline : on.children.map((c) => String(c.key));
  const violations: string[] = [];
  for (const event of ['push', 'pull_request']) {
    if (!events.includes(event)) {
      violations.push(`the workflow does not run on ${event}`);
      continue;
    }
    const filters = child(on, event);
    const paths = child(filters, 'paths');
    const ignored = child(filters, 'paths-ignore');
    for (const file of probes) {
      if (paths !== undefined && !pathsSelect(listOf(paths), file)) {
        violations.push(`${event}.paths does not select ${file}`);
      }
      if (ignored !== undefined && pathsSelect(listOf(ignored), file)) {
        violations.push(`${event}.paths-ignore excludes ${file}`);
      }
    }
  }
  return violations;
}

const CHANGED_FILES_ACTIONS = /^(?:dorny\/paths-filter|tj-actions\/changed-files)@/;

/** Nothing can skip the job or its check, or let it fail quietly. */
function conditionViolations(job: YamlNode): string[] {
  const violations: string[] = [];
  if (child(job, 'if') !== undefined) violations.push('the job has an if: condition');
  if (child(job, 'continue-on-error') !== undefined) {
    violations.push('the job has continue-on-error');
  }
  for (const step of stepsOf(job)) {
    if (CHANGED_FILES_ACTIONS.test(usesOf(step))) {
      violations.push(`the job filters changed files with ${usesOf(step)}`);
    }
    if (!isInfraCheck(step)) continue;
    if (child(step, 'if') !== undefined) violations.push('the infra-check step has an if:');
    if (child(step, 'continue-on-error') !== undefined) {
      violations.push('the infra-check step has continue-on-error');
    }
  }
  return violations;
}

/** The effective permissions of the job are exactly `contents: read`. */
function permissionViolations(root: YamlNode, job: YamlNode): string[] {
  const effective = child(job, 'permissions') ?? child(root, 'permissions');
  const grants = permissionGrants(effective);
  if (grants.length === 1 && grants[0] === 'contents: read') return [];
  return [`the job's effective permissions are [${grants.join(', ')}], not exactly contents: read`];
}

const AZURE_ENV = /^(?:AZURE_|ARM_)/;
const SECRETS_CONTEXT = /\bsecrets\s*(?:\.|\[)/;
const AZ_LOGIN = /\baz\s+login\b/;

/** No step logs in to Azure, and nothing the job sees carries an Azure identity. */
function azureLoginViolations(root: YamlNode, job: YamlNode, text: string): string[] {
  const violations: string[] = [];
  for (const step of stepsOf(job)) {
    if (usesOf(step).startsWith('azure/login@') || usesOf(step) === 'azure/login') {
      violations.push(`the job logs in with ${usesOf(step)}`);
    }
    if (AZ_LOGIN.test(runOf(step))) violations.push('a run step of the job runs az login');
  }
  for (const scope of [child(root, 'permissions'), child(job, 'permissions')]) {
    if (child(scope, 'id-token') !== undefined) {
      violations.push('an id-token permission reaches the job');
    }
  }
  for (const env of envMappings(root, job)) {
    for (const entry of env.children) {
      if (AZURE_ENV.test(entry.key ?? '')) {
        violations.push(`the job sees the Azure variable ${String(entry.key)}`);
      }
    }
  }
  if (SECRETS_CONTEXT.test(jobText(text, String(job.key)))) {
    violations.push('the job reads secrets.*');
  }
  return violations;
}

const USES_LINE = /^\s*(?:-\s+)?uses\s*:\s*(.*)$/;

/** Every remote `uses:` of a composite action file, as text. */
function compositeUses(text: string): string[] {
  return text
    .split(/\r?\n/)
    .filter((line) => !isSkippable(line))
    .map((line) => USES_LINE.exec(stripComment(line)))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => unquote(match[1] ?? ''));
}

/** Every action is pinned by a commit SHA; the shared setup is the only local one. */
function pinViolations(job: YamlNode, setupActionText: string): string[] {
  const violations: string[] = [];
  for (const step of stepsOf(job)) {
    const ref = usesOf(step);
    if (ref === '') continue;
    if (ref === SETUP_ACTION) {
      for (const inner of compositeUses(setupActionText)) {
        if (!PINNED_ACTION.test(inner)) {
          violations.push(`the setup action uses ${inner}, not pinned by a commit SHA`);
        }
      }
    } else if (ref.startsWith('./') || ref.startsWith('../')) {
      violations.push(`the job uses the local action ${ref}`);
    } else if (!PINNED_ACTION.test(ref)) {
      violations.push(`the job uses ${ref}, not pinned by a 40-character commit SHA`);
    }
  }
  return violations;
}

/** Third-party wrapper actions that install an IaC tool (D2 forbids them, pinned or not). */
const WRAPPER_ACTION =
  /^(?:opentofu\/setup-opentofu|hashicorp\/setup-terraform|terraform-linters\/setup-tflint|bridgecrewio\/checkov-action|bridgecrewio\/[^@]+)(?:@|$)/i;

const TOOL = String.raw`(?:opentofu|tofu|terraform|tflint|checkov)`;
const TOOL_INSTALLS: { pattern: RegExp; what: string }[] = [
  {
    pattern: new RegExp(
      String.raw`\b(?:pip3?|pipx|uv\s+pip|uv\s+tool)\s+install\b[^\n]*\bcheckov\b`,
    ),
    what: 'installs Checkov with pip',
  },
  { pattern: /\buvx\s+checkov\b/, what: 'runs Checkov through uvx' },
  {
    pattern: new RegExp(
      String.raw`\b(?:brew|apt-get|apt|snap|choco|asdf|mise|yum|dnf|apk)\s+(?:install|add)\b[^\n]*\b${TOOL}\b`,
    ),
    what: 'installs an IaC tool with a package manager',
  },
  {
    pattern: new RegExp(String.raw`\bgo\s+install\b[^\n]*\b${TOOL}\b`),
    what: 'installs an IaC tool with go install',
  },
  {
    pattern: new RegExp(String.raw`\b(?:curl|wget)\b[^\n]*\b${TOOL}\b`),
    what: 'downloads an IaC tool outside infra-check.sh',
  },
  { pattern: /\btflint\b[^\n]*--init\b/, what: 'downloads TFLint plugins with tflint --init' },
  {
    pattern: /\bbridgecrew\/checkov(?!(?::[\w.-]+)?@sha256:[0-9a-f]{64})/,
    what: 'runs the Checkov image by tag, not by digest',
  },
];

/** No job of the workflow provisions OpenTofu, TFLint or Checkov except through the script. */
function toolInstallViolations(text: string): string[] {
  const violations: string[] = [];
  for (const job of jobsOf(parseYaml(text))) {
    for (const step of stepsOf(job)) {
      const ref = usesOf(step);
      if (WRAPPER_ACTION.test(ref)) {
        violations.push(`job ${String(job.key)} installs a tool through the wrapper action ${ref}`);
      }
      if (/^docker:\/\/[^\n]*checkov/i.test(ref)) {
        violations.push(`job ${String(job.key)} runs Checkov as a docker:// action (${ref})`);
      }
      const run = runOf(step);
      for (const { pattern, what } of TOOL_INSTALLS) {
        if (pattern.test(run)) violations.push(`job ${String(job.key)} ${what}`);
      }
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// local.sh
// ---------------------------------------------------------------------------

/** The lines the shell runs: comments and blank lines dropped, `\` continuations joined. */
function shellCodeLines(text: string): string[] {
  return text
    .replace(/\\\n\s*/g, ' ')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));
}

const LOCAL_INFRA_STEP =
  /^(advisory_)?step\s+"([^"]*)"\s+bash\s+"\$\{?SCRIPT_DIR\}?\/infra-check\.sh"\s*$/;

// ---------------------------------------------------------------------------
// The tests over the real files.
// ---------------------------------------------------------------------------

describe('the infra CI job (046 task 1.4, design D2)', () => {
  it('ci.yml has a job keyed infra on an Ubuntu runner', () => {
    const job = requireInfraJob();

    expect(child(job, 'runs-on')?.value ?? '').toMatch(/^ubuntu-/);
  });

  it('the job runs on every change to infra/: the workflow runs on pushes and pull requests, and nothing skips the job', () => {
    const root = workflow();
    const job = requireInfraJob();

    expect(triggerViolations(root)).toEqual([]);
    expect(conditionViolations(job)).toEqual([]);
  });

  it('the job has permissions contents: read only', () => {
    const root = workflow();
    const job = requireInfraJob();

    expect(permissionViolations(root, job)).toEqual([]);
  });

  it('the job has no Azure login: no azure/login, no id-token, no AZURE_* or ARM_* env, no secrets', () => {
    const root = workflow();
    const job = requireInfraJob();

    expect(azureLoginViolations(root, job, read(WORKFLOW_PATH))).toEqual([]);
  });

  it('every action of the job is pinned by a 40-character commit SHA, and the checkout is the one the other jobs use', () => {
    const root = workflow();
    const job = requireInfraJob();
    const steps = stepsOf(job);

    expect(pinViolations(job, read(SETUP_ACTION_PATH))).toEqual([]);

    const checkouts = steps.filter(isCheckout);
    expect(checkouts, 'one actions/checkout step').toHaveLength(1);
    const checkout = checkouts[0] ?? parseYaml('');
    expect(steps.indexOf(checkout), 'the checkout is the first step').toBe(0);
    expect(withOf(checkout, 'persist-credentials')).toBe('false');

    const elsewhere = new Set(
      jobsOf(root)
        .filter((other) => other.key !== INFRA_JOB)
        .flatMap((other) => stepsOf(other).map(usesOf))
        .filter((ref) => ref.startsWith('actions/checkout@')),
    );
    expect([...elsewhere], 'the other jobs pin actions/checkout').not.toEqual([]);
    expect([...elsewhere]).toContain(usesOf(checkout));
  });

  it('the job runs bash scripts/ci/infra-check.sh once, after the checkout', () => {
    const job = requireInfraJob();
    const steps = stepsOf(job);
    const checkAt = steps.findIndex(isInfraCheck);

    expect(checkAt, `a step whose run is exactly \`${INFRA_CHECK_RUN}\``).toBeGreaterThan(-1);
    expect(steps.filter(isInfraCheck)).toHaveLength(1);
    expect(checkAt).toBeGreaterThan(steps.findIndex(isCheckout));
  });

  it('the tools come pinned through the script: no job installs OpenTofu, TFLint or Checkov through a wrapper action, pip, a package manager or an unpinned image', () => {
    const job = requireInfraJob();
    const text = read(WORKFLOW_PATH);

    expect(toolInstallViolations(text)).toEqual([]);
    // Inside the infra job, the IaC tools run only from infra-check.sh.
    for (const step of stepsOf(job)) {
      if (isInfraCheck(step)) continue;
      expect(runOf(step), textOf(child(step, 'name')) || 'a run step').not.toMatch(
        /\b(?:tofu|terraform|tflint|checkov)\b/,
      );
    }
  });
});

describe('local.sh runs the IaC checks (046 task 1.4, design D2)', () => {
  it('local.sh has a blocking step that runs infra-check.sh', () => {
    const lines = shellCodeLines(read(LOCAL_SH_PATH));
    const steps = lines
      .map((line) => LOCAL_INFRA_STEP.exec(line))
      .filter((match): match is RegExpExecArray => match !== null);

    expect(steps, 'a step "<desc>" bash "$SCRIPT_DIR/infra-check.sh" line').toHaveLength(1);
    // step(), not advisory_step(): the CI job is blocking, so a failure is fatal here too.
    expect(steps[0]?.[1], 'run through step, not advisory_step').toBeUndefined();
    expect(steps[0]?.[2] ?? '').not.toBe('');
  });
});

// ---------------------------------------------------------------------------
// Scratch workflows: each rule rejects what it guards.
// ---------------------------------------------------------------------------

const SHA = '3d3c42e5aac5ba805825da76410c181273ba90b1';

const COMPLIANT = [
  'on:',
  '  push:',
  '  pull_request:',
  'permissions:',
  '  contents: read',
  'jobs:',
  '  infra:',
  '    runs-on: ubuntu-latest',
  '    steps:',
  `      - uses: actions/checkout@${SHA}`,
  '        with:',
  '          persist-credentials: false',
  `      - run: ${INFRA_CHECK_RUN}`,
].join('\n');

function scratchJob(text: string): { root: YamlNode; job: YamlNode } {
  const root = parseYaml(text);
  return { root, job: jobOf(root, INFRA_JOB) ?? parseYaml('') };
}

describe('the rules of this file reject what they guard', () => {
  it('the compliant scratch workflow passes every rule', () => {
    const { root, job } = scratchJob(COMPLIANT);

    expect(triggerViolations(root)).toEqual([]);
    expect(conditionViolations(job)).toEqual([]);
    expect(permissionViolations(root, job)).toEqual([]);
    expect(azureLoginViolations(root, job, COMPLIANT)).toEqual([]);
    expect(pinViolations(job, '')).toEqual([]);
    expect(toolInstallViolations(COMPLIANT)).toEqual([]);
  });

  it('the trigger rule rejects a missing pull_request trigger and paths filters that leave infra/ out', () => {
    expect(triggerViolations(parseYaml('on:\n  push:\njobs:\n'))).toEqual([
      'the workflow does not run on pull_request',
    ]);
    expect(triggerViolations(parseYaml('on: [push, pull_request]\n'))).toEqual([]);

    const onlyApps = parseYaml(
      ['on:', '  push:', '    paths:', "      - 'apps/**'", '  pull_request:'].join('\n'),
    );
    expect(triggerViolations(onlyApps)).toContain('push.paths does not select infra/main.tf');

    const ignored = parseYaml(
      ['on:', '  push:', '  pull_request:', '    paths-ignore:', "      - 'infra/modules/**'"].join(
        '\n',
      ),
    );
    expect(triggerViolations(ignored)).toEqual([
      'pull_request.paths-ignore excludes infra/modules/network/main.tf',
    ]);

    const negated = parseYaml(
      [
        'on:',
        '  push:',
        '    paths:',
        "      - '**'",
        "      - '!infra/**'",
        '  pull_request:',
      ].join('\n'),
    );
    expect(triggerViolations(negated)).toContain('push.paths does not select infra/versions.tf');
  });

  it('the condition rule rejects an if:, continue-on-error and a changed-files filter', () => {
    const { job } = scratchJob(
      COMPLIANT.replace(
        '    runs-on:',
        "    if: github.event_name == 'push'\n    runs-on:",
      ).replace(
        `      - run: ${INFRA_CHECK_RUN}`,
        [
          `      - uses: dorny/paths-filter@${SHA}`,
          `      - run: ${INFRA_CHECK_RUN}`,
          '        continue-on-error: true',
        ].join('\n'),
      ),
    );

    expect(conditionViolations(job)).toEqual([
      'the job has an if: condition',
      `the job filters changed files with dorny/paths-filter@${SHA}`,
      'the infra-check step has continue-on-error',
    ]);
  });

  it('the permission rule rejects a write grant, read-all and an extra scope', () => {
    for (const permissions of [
      '    permissions:\n      contents: write',
      '    permissions: read-all',
      '    permissions:\n      contents: read\n      pull-requests: read',
    ]) {
      const { root, job } = scratchJob(
        COMPLIANT.replace('    runs-on:', `${permissions}\n    runs-on:`),
      );
      expect(permissionViolations(root, job), permissions).not.toEqual([]);
    }
  });

  it('the Azure rule rejects azure/login, az login, id-token, AZURE_* and ARM_* env and secrets', () => {
    const text = COMPLIANT.replace(
      '    runs-on:',
      '    permissions:\n      contents: read\n      id-token: write\n    env:\n      ARM_USE_OIDC: true\n    runs-on:',
    ).replace(
      `      - run: ${INFRA_CHECK_RUN}`,
      [
        `      - uses: azure/login@${SHA}`,
        '      - run: az login --identity',
        '        env:',
        '          AZURE_CLIENT_ID: ${{ secrets.AZURE_CLIENT_ID }}',
        `      - run: ${INFRA_CHECK_RUN}`,
      ].join('\n'),
    );
    const { root, job } = scratchJob(text);

    expect(azureLoginViolations(root, job, text)).toEqual([
      `the job logs in with azure/login@${SHA}`,
      'a run step of the job runs az login',
      'an id-token permission reaches the job',
      'the job sees the Azure variable ARM_USE_OIDC',
      'the job sees the Azure variable AZURE_CLIENT_ID',
      'the job reads secrets.*',
    ]);
  });

  it('the pin rule rejects a tag, a branch, a short SHA, a docker:// image and a foreign local action', () => {
    const { job } = scratchJob(
      COMPLIANT.replace(
        `      - run: ${INFRA_CHECK_RUN}`,
        [
          '      - uses: opentofu/setup-opentofu@v1',
          '      - uses: terraform-linters/setup-tflint@main',
          '      - uses: actions/setup-python@8207627',
          '      - uses: docker://bridgecrew/checkov:3.4.6',
          '      - uses: ./.github/actions/other',
          `      - uses: ${SETUP_ACTION}`,
          `      - run: ${INFRA_CHECK_RUN}`,
        ].join('\n'),
      ),
    );

    expect(pinViolations(job, '    - uses: pnpm/action-setup@v6')).toEqual([
      'the job uses opentofu/setup-opentofu@v1, not pinned by a 40-character commit SHA',
      'the job uses terraform-linters/setup-tflint@main, not pinned by a 40-character commit SHA',
      'the job uses actions/setup-python@8207627, not pinned by a 40-character commit SHA',
      'the job uses docker://bridgecrew/checkov:3.4.6, not pinned by a 40-character commit SHA',
      'the job uses the local action ./.github/actions/other',
      'the setup action uses pnpm/action-setup@v6, not pinned by a commit SHA',
    ]);
  });

  it('the tool rule rejects wrapper actions (even pinned), pip, package managers, downloads, tflint --init and a Checkov tag', () => {
    const text = COMPLIANT.replace(
      `      - run: ${INFRA_CHECK_RUN}`,
      [
        `      - uses: opentofu/setup-opentofu@${SHA}`,
        `      - uses: bridgecrewio/checkov-action@${SHA}`,
        '      - uses: docker://bridgecrew/checkov:3.4.6',
        '      - run: pip install checkov==3.4.6',
        '      - run: brew install tflint',
        '      - run: |',
        '          curl -fsSL https://github.com/opentofu/opentofu/releases/download/v1.13.9/tofu.zip -o t.zip',
        '      - run: tflint --init',
        '      - run: docker run --rm bridgecrew/checkov:3.4.6 -d infra',
        `      - run: ${INFRA_CHECK_RUN}`,
      ].join('\n'),
    );

    expect(toolInstallViolations(text)).toEqual([
      `job infra installs a tool through the wrapper action opentofu/setup-opentofu@${SHA}`,
      `job infra installs a tool through the wrapper action bridgecrewio/checkov-action@${SHA}`,
      'job infra runs Checkov as a docker:// action (docker://bridgecrew/checkov:3.4.6)',
      'job infra installs Checkov with pip',
      'job infra installs an IaC tool with a package manager',
      'job infra downloads an IaC tool outside infra-check.sh',
      'job infra downloads TFLint plugins with tflint --init',
      'job infra runs the Checkov image by tag, not by digest',
    ]);
    // The Checkov image by digest is not a violation.
    expect(
      toolInstallViolations(
        COMPLIANT.replace(
          `      - run: ${INFRA_CHECK_RUN}`,
          `      - run: docker run --rm bridgecrew/checkov:3.4.6@sha256:${'a'.repeat(64)} --version`,
        ),
      ),
    ).toEqual([]);
  });

  it('the local.sh rule accepts only a step() line running infra-check.sh', () => {
    expect(
      LOCAL_INFRA_STEP.exec(
        'step "infra (OpenTofu, TFLint, Checkov)" bash "$SCRIPT_DIR/infra-check.sh"',
      )?.[1],
    ).toBeUndefined();
    expect(
      LOCAL_INFRA_STEP.exec('advisory_step "infra" bash "$SCRIPT_DIR/infra-check.sh"')?.[1],
    ).toBe('advisory_');
    expect(LOCAL_INFRA_STEP.test('step "infra" bash "$SCRIPT_DIR/gitleaks.sh"')).toBe(false);
  });
});

// ===========================================================================
// 046 task 2.7 (design D7, N14, Q48): the image job and the image step of local.sh.
// ===========================================================================

const IMAGE_JOB = 'image';
const SBOM_JOB = 'sbom';
const IMAGE_SMOKE_SCRIPT = 'scripts/ci/image-smoke.sh';
const SYFT_SCRIPT = 'scripts/ci/syft.sh';
const IMAGE_SCAN_SCRIPT = 'scripts/ci/image-scan.sh';
const IMAGE_SMOKE_RUN = `bash ${IMAGE_SMOKE_SCRIPT}`;
const IMAGE_SMOKE_PATH = join(repoRoot, 'scripts', 'ci', 'image-smoke.sh');
const UPLOAD_ARTIFACT = 'actions/upload-artifact@';
const RUNNER_TEMP_EXPR = '${{ runner.temp }}';

/** Files a change can touch that change an image or the job; each must trigger the workflow. */
const IMAGE_PROBES = [
  'Dockerfile',
  '.dockerignore',
  'config/cerbos/Dockerfile',
  'config/cerbos.production.yaml',
  'policies/resource_policies/organization.yaml',
  'apps/api/src/main.ts',
  'apps/web/src/app.tsx',
  'pnpm-lock.yaml',
  'infra/workloads.json',
  'scripts/ci/image-smoke.sh',
  'scripts/ci/syft.sh',
  'scripts/ci/image-scan.sh',
];

interface Images {
  api: string;
  sidecar: string;
}

function imageJob(): YamlNode | undefined {
  return jobOf(workflow(), IMAGE_JOB);
}

/** The image job, failing the case with a clear message when it is missing. */
function requireImageJob(): YamlNode {
  const job = imageJob();
  expect(job, `ci.yml has a job keyed "${IMAGE_JOB}"`).toBeDefined();
  return job ?? parseYaml('');
}

function isImageSmoke(step: YamlNode): boolean {
  return runOf(step).trim() === IMAGE_SMOKE_RUN;
}

function isSetup(step: YamlNode): boolean {
  return usesOf(step) === SETUP_ACTION;
}

function isUpload(step: YamlNode): boolean {
  return usesOf(step).startsWith(UPLOAD_ARTIFACT);
}

/** A step whose run calls one of the three image scripts. */
function isImageScriptStep(step: YamlNode): boolean {
  const run = runOf(step);
  return [IMAGE_SMOKE_SCRIPT, SYFT_SCRIPT, IMAGE_SCAN_SCRIPT].some((s) => run.includes(s));
}

function stepLabel(step: YamlNode): string {
  return textOf(child(step, 'name')) || runOf(step).trim() || usesOf(step) || 'a step';
}

/** The tag image-smoke.sh builds when nothing overrides it: `X_IMAGE="${<variable>:-<tag>}"`. */
function smokeDefaultImage(scriptText: string, variable: string): string {
  const match = new RegExp(String.raw`^[A-Z_]+="\$\{${variable}:-([^}"]+)\}"\s*$`, 'm').exec(
    scriptText,
  );
  return match?.[1] ?? '';
}

/** The env mappings merged in order, a later one overriding an earlier one. */
function mergedEnv(...mappings: (YamlNode | undefined)[]): Map<string, string> {
  const env = new Map<string, string>();
  for (const mapping of mappings) {
    for (const entry of mapping?.children ?? []) {
      if (entry.key !== undefined) env.set(entry.key, textOf(entry));
    }
  }
  return env;
}

/** The env a step sees: the workflow's, the job's and its own. */
function stepEnv(root: YamlNode, job: YamlNode, step: YamlNode): Map<string, string> {
  return mergedEnv(child(root, 'env'), child(job, 'env'), child(step, 'env'));
}

/** The images the job's smoke builds: the script's defaults unless the smoke's env overrides them. */
function ciImages(root: YamlNode, job: YamlNode, scriptText: string): Images {
  const smoke = stepsOf(job).find(isImageSmoke);
  const env = smoke === undefined ? mergedEnv() : stepEnv(root, job, smoke);
  return {
    api: env.get('SMOKE_API_IMAGE') ?? smokeDefaultImage(scriptText, 'SMOKE_API_IMAGE'),
    sidecar: env.get('SMOKE_SIDECAR_IMAGE') ?? smokeDefaultImage(scriptText, 'SMOKE_SIDECAR_IMAGE'),
  };
}

function normalizeRunnerTemp(text: string): string {
  return text.replace(/\$\{\{\s*runner\.temp\s*\}\}/g, RUNNER_TEMP_EXPR);
}

/**
 * Resolves `${{ env.X }}` against `env`, and, in a shell word, `$RUNNER_TEMP` (as
 * `${{ runner.temp }}`) and `$X` / `${X}`; anything else is kept as written.
 */
function expandCi(word: string, env: ReadonlyMap<string, string>, shell: boolean): string {
  let text = normalizeRunnerTemp(word).replace(
    /\$\{\{\s*env\.([A-Za-z_]\w*)\s*\}\}/g,
    (whole: string, name: string) => env.get(name) ?? whole,
  );
  if (shell) {
    text = text
      .replace(/\$\{RUNNER_TEMP\}|\$RUNNER_TEMP\b/g, RUNNER_TEMP_EXPR)
      .replace(
        /\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g,
        (whole: string, braced: string | undefined, bare: string | undefined) =>
          env.get(braced ?? bare ?? '') ?? whole,
      );
  }
  return normalizeRunnerTemp(text);
}

/** The words of one shell command line: quotes removed, a `${{ … }}` expression kept whole. */
function shellWords(line: string): string[] {
  const words: string[] = [];
  let word = '';
  let started = false;
  let quote = '';
  for (let i = 0; i < line.length; i += 1) {
    const ch = line.charAt(i);
    if (quote !== '') {
      if (ch === quote) quote = '';
      else word += ch;
    } else if (line.startsWith('${{', i)) {
      const end = line.indexOf('}}', i);
      const stop = end === -1 ? line.length : end + 2;
      word += line.slice(i, stop);
      started = true;
      i = stop - 1;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) words.push(word);
      word = '';
      started = false;
    } else {
      word += ch;
      started = true;
    }
  }
  if (started) words.push(word);
  return words;
}

/** Whether a line chains or redirects a command (`|`, `||`, `;`, `&`, `&&`) outside `${{ }}`. */
function hasControlOperator(line: string): boolean {
  return /[|;&]/.test(line.replace(/\$\{\{[\s\S]*?\}\}/g, ''));
}

interface ScriptCall {
  stepIndex: number;
  line: string;
  /** The arguments after the script path, resolved against the step's env. */
  args: string[];
  /** The line is exactly `bash <script> <args…>`, nothing chained. */
  exact: boolean;
}

/** Every line of the job's `run:` blocks that calls `script`. */
function scriptCalls(root: YamlNode, job: YamlNode, script: string): ScriptCall[] {
  const calls: ScriptCall[] = [];
  stepsOf(job).forEach((step, stepIndex) => {
    const env = stepEnv(root, job, step);
    for (const line of shellCodeLines(runOf(step))) {
      if (!line.includes(script)) continue;
      const words = shellWords(line.trim());
      calls.push({
        stepIndex,
        line: line.trim(),
        args: words.slice(2).map((w) => expandCi(w, env, true)),
        exact: words[0] === 'bash' && words[1] === script && !hasControlOperator(line),
      });
    }
  });
  return calls;
}

/** A Syft source that is the local image: `<image>` or `docker:<image>`. */
function isImageSource(source: string, image: string): boolean {
  return image !== '' && (source === image || source === `docker:${image}`);
}

/** The paths an upload-artifact step uploads, one per line of `path`, expressions resolved. */
function uploadPaths(root: YamlNode, job: YamlNode, step: YamlNode): string[] {
  const env = stepEnv(root, job, step);
  return withOf(step, 'path')
    .split('\n')
    .map((p) => p.trim())
    .filter((p) => p !== '')
    .map((p) => expandCi(p, env, false));
}

// ---------------------------------------------------------------------------
// Image job rules. Each returns its violations; none means it holds.
// ---------------------------------------------------------------------------

/** Checkout first, then the setup action (pnpm install), then exactly one image-smoke.sh step. */
function imageSmokeViolations(job: YamlNode): string[] {
  const steps = stepsOf(job);
  const violations: string[] = [];
  const smokeCount = steps.filter(isImageSmoke).length;
  if (smokeCount !== 1) {
    violations.push(
      `the job has ${String(smokeCount)} steps whose run is exactly \`${IMAGE_SMOKE_RUN}\`, not one`,
    );
  }
  if (steps.findIndex(isCheckout) !== 0) violations.push('actions/checkout is not the first step');
  const setupAt = steps.findIndex(isSetup);
  const smokeAt = steps.findIndex(isImageSmoke);
  if (setupAt === -1) {
    violations.push(`the job does not use ${SETUP_ACTION} (pnpm install for pnpm db:migrate)`);
  } else if (smokeAt !== -1 && setupAt > smokeAt) {
    violations.push(`${SETUP_ACTION} runs after image-smoke.sh`);
  }
  return violations;
}

/** syft.sh over each built image, after the smoke, each SBOM uploaded after it is written. */
function sbomViolations(root: YamlNode, job: YamlNode, images: Images): string[] {
  const steps = stepsOf(job);
  const violations: string[] = [];
  const smokeAt = steps.findIndex(isImageSmoke);
  const calls = scriptCalls(root, job, SYFT_SCRIPT);

  for (const call of calls) {
    if (!call.exact || call.args.length !== 2) {
      violations.push(
        `a syft.sh line is not exactly bash ${SYFT_SCRIPT} <sbom path> <image>: ${call.line}`,
      );
    }
    if (smokeAt === -1 || call.stepIndex <= smokeAt) {
      violations.push(`syft.sh runs before image-smoke.sh has built the images: ${call.line}`);
    }
  }
  const targets: [string, string][] = [
    ['API', images.api],
    ['sidecar', images.sidecar],
  ];
  for (const [what, image] of targets) {
    const count = calls.filter((c) => isImageSource(c.args[1] ?? '', image)).length;
    if (count !== 1) {
      violations.push(
        `syft.sh scans the ${what} image (${image}) ${String(count)} times, not once`,
      );
    }
  }
  const outs = calls.map((c) => c.args[0] ?? '');
  if (new Set(outs).size !== outs.length) violations.push('two syft.sh calls write the same SBOM');

  const uploads = steps.flatMap((step, index) => (isUpload(step) ? [{ step, index }] : []));
  for (const call of calls) {
    const out = call.args[0] ?? '';
    if (out === '') continue;
    const uploaded = uploads.some(
      ({ step, index }) => index > call.stepIndex && uploadPaths(root, job, step).includes(out),
    );
    if (!uploaded) violations.push(`no actions/upload-artifact step after syft.sh uploads ${out}`);
  }
  for (const { step } of uploads) {
    if (withOf(step, 'if-no-files-found') === 'ignore') {
      violations.push(`the upload ${stepLabel(step)} ignores a missing SBOM`);
    }
  }
  return violations;
}

/** One image-scan.sh call, after every syft.sh call, over exactly the SBOMs syft.sh wrote. */
function imageScanViolations(root: YamlNode, job: YamlNode): string[] {
  const calls = scriptCalls(root, job, IMAGE_SCAN_SCRIPT);
  if (calls.length !== 1) {
    return [`the job calls image-scan.sh ${String(calls.length)} times, not once`];
  }
  const scan = calls[0];
  if (scan === undefined) return [];
  const violations: string[] = [];
  if (!scan.exact) {
    violations.push(`the image-scan.sh line is not exactly bash ${IMAGE_SCAN_SCRIPT} <sbom>…`);
  }
  const syft = scriptCalls(root, job, SYFT_SCRIPT);
  const written = syft.map((c) => c.args[0] ?? '').sort();
  const scanned = [...scan.args].sort();
  if (scanned.length < 2) violations.push('image-scan.sh scans fewer than two SBOMs');
  if (JSON.stringify(scanned) !== JSON.stringify(written)) {
    violations.push(
      `image-scan.sh scans [${scanned.join(', ')}], not the SBOMs syft.sh wrote [${written.join(', ')}]`,
    );
  }
  if (syft.some((c) => c.stepIndex >= scan.stepIndex)) {
    violations.push('image-scan.sh runs before syft.sh has written every SBOM');
  }
  return violations;
}

const UPLOAD_CONDITIONS = new Set(['always()', '!cancelled()', 'success()']);
const TOLERATED_FAILURE = /\|\||\bset\s+\+[a-zA-Z]*e/;

/** Nothing skips the job or its steps, tolerates their failure, or turns cannot_run into a SKIP. */
function imageNoSkipViolations(root: YamlNode, job: YamlNode): string[] {
  const violations: string[] = [];
  if (child(job, 'if') !== undefined) violations.push('the job has an if: condition');
  if (child(job, 'continue-on-error') !== undefined) {
    violations.push('the job has continue-on-error');
  }
  for (const step of stepsOf(job)) {
    const label = stepLabel(step);
    const scripted = isImageScriptStep(step);
    const upload = isUpload(step);
    if (scripted || upload) {
      if (child(step, 'continue-on-error') !== undefined) {
        violations.push(`the step ${label} has continue-on-error`);
      }
      const condition = child(step, 'if');
      if (
        condition !== undefined &&
        !(upload && UPLOAD_CONDITIONS.has(normalizeExpression(condition.value)))
      ) {
        violations.push(`the step ${label} has an if: condition`);
      }
    }
    if (scripted) {
      if (child(step, 'shell') !== undefined) violations.push(`the step ${label} sets shell:`);
      for (const line of shellCodeLines(runOf(step))) {
        if (TOLERATED_FAILURE.test(line)) {
          violations.push(`the step ${label} tolerates a failure: ${line.trim()}`);
        }
      }
    }
    if (/\bGITHUB_ACTIONS\b/.test(runOf(step))) {
      violations.push(`the step ${label} touches GITHUB_ACTIONS`);
    }
  }
  for (const env of envMappings(root, job)) {
    for (const entry of env.children) {
      if (entry.key === 'GITHUB_ACTIONS') {
        violations.push('an env mapping the job sees sets GITHUB_ACTIONS');
      }
    }
  }
  return violations;
}

/** The smoke's probe and PostgreSQL images stay the ones pinned by digest in the repo. */
function imageOverrideViolations(root: YamlNode, job: YamlNode): string[] {
  const violations: string[] = [];
  const pinned = /^SMOKE_(?:PROBE|PG)_IMAGE$/;
  for (const env of envMappings(root, job)) {
    for (const entry of env.children) {
      if (pinned.test(entry.key ?? '')) {
        violations.push(`the job overrides the pinned ${String(entry.key)}`);
      }
    }
  }
  for (const step of stepsOf(job)) {
    if (/\bSMOKE_(?:PROBE|PG)_IMAGE\b/.test(runOf(step))) {
      violations.push(`the step ${stepLabel(step)} overrides a pinned smoke image`);
    }
  }
  return violations;
}

const SCANNER = String.raw`(?:syft|grype)`;
const SCANNER_INSTALLS: { pattern: RegExp; what: string }[] = [
  {
    pattern: new RegExp(String.raw`\b(?:curl|wget)\b[^\n]*\b${SCANNER}\b`),
    what: 'downloads Syft or Grype outside the scripts',
  },
  {
    pattern: new RegExp(
      String.raw`\b(?:brew|apt-get|apt|snap|choco|asdf|mise|yum|dnf|apk|go)\s+(?:install|add)\b[^\n]*\b${SCANNER}\b`,
    ),
    what: 'installs Syft or Grype with a package manager',
  },
  {
    pattern: new RegExp(String.raw`\bdocker\s+run\b[^\n]*\banchore/${SCANNER}\b`),
    what: 'runs Syft or Grype from an image',
  },
];

/** Syft and Grype come only through syft.sh and image-scan.sh (checksum-verified binaries). */
function scannerInstallViolations(text: string): string[] {
  const violations: string[] = [];
  for (const job of jobsOf(parseYaml(text))) {
    for (const step of stepsOf(job)) {
      const ref = usesOf(step);
      if (/^anchore\//i.test(ref) || /^docker:\/\/[^\n]*anchore\//i.test(ref)) {
        violations.push(`job ${String(job.key)} runs Syft or Grype through ${ref}`);
      }
      const run = runOf(step);
      for (const { pattern, what } of SCANNER_INSTALLS) {
        if (pattern.test(run)) violations.push(`job ${String(job.key)} ${what}`);
      }
      if (job.key !== IMAGE_JOB) continue;
      for (const line of shellCodeLines(run)) {
        if (line.includes(SYFT_SCRIPT) || line.includes(IMAGE_SCAN_SCRIPT)) continue;
        if (new RegExp(String.raw`\b${SCANNER}\b`).test(line)) {
          violations.push(
            `job ${IMAGE_JOB} runs Syft or Grype outside the scripts: ${line.trim()}`,
          );
        }
      }
    }
  }
  return violations;
}

/** Every upload-artifact ref of the job is one the other jobs pin. */
function uploadRefViolations(root: YamlNode, job: YamlNode): string[] {
  const elsewhere = new Set(
    jobsOf(root)
      .filter((other) => other.key !== job.key)
      .flatMap((other) => stepsOf(other).map(usesOf))
      .filter((ref) => ref.startsWith(UPLOAD_ARTIFACT)),
  );
  return stepsOf(job)
    .filter(isUpload)
    .map(usesOf)
    .filter((ref) => !elsewhere.has(ref))
    .map((ref) => `the job uses ${ref}, not the upload-artifact the other jobs pin`);
}

// ---------------------------------------------------------------------------
// local.sh: the image step.
// ---------------------------------------------------------------------------

/** The body of a shell function `name() { … }` defined at column 0, or undefined. */
function functionBody(text: string, name: string): string | undefined {
  if (!/^[A-Za-z_]\w*$/.test(name)) return undefined;
  const lines = text.split('\n');
  const start = lines.findIndex((line) => new RegExp(`^${name}\\s*\\(\\)\\s*\\{\\s*$`).test(line));
  if (start === -1) return undefined;
  const end = lines.findIndex((line, index) => index > start && line === '}');
  if (end === -1) return undefined;
  return lines.slice(start + 1, end).join('\n');
}

/** `NAME=value` assignments of a shell text (`local`, `export`, `readonly` allowed). */
function shellAssignments(text: string): Map<string, string> {
  const vars = new Map<string, string>();
  for (const line of shellCodeLines(text)) {
    const match = /^\s*(?:(?:local|export|readonly)\s+)?([A-Za-z_]\w*)=(.*)$/.exec(line);
    if (match === null) continue;
    vars.set(match[1] ?? '', shellWords(match[2] ?? '')[0] ?? '');
  }
  return vars;
}

/** Resolves `${X:-default}`, `${X}` and `$X` against `vars`, a few levels deep. */
function expandShell(word: string, vars: ReadonlyMap<string, string>): string {
  let text = word;
  for (let pass = 0; pass < 3; pass += 1) {
    text = text
      .replace(
        /\$\{([A-Za-z_]\w*):-([^}]*)\}/g,
        (_whole: string, name: string, fallback: string) => vars.get(name) ?? fallback,
      )
      .replace(
        /\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g,
        (whole: string, braced: string | undefined, bare: string | undefined) =>
          vars.get(braced ?? bare ?? '') ?? whole,
      );
  }
  return text;
}

interface LocalStep {
  line: string;
  desc: string;
  advisory: boolean;
  /** The code lines the step runs: its function's body, or the command itself. */
  lines: string[];
}

/** The top-level `step` and `advisory_step` lines of local.sh, functions expanded one level. */
function localSteps(text: string): LocalStep[] {
  const steps: LocalStep[] = [];
  for (const line of shellCodeLines(text)) {
    const match = /^(advisory_)?step\s+"([^"]*)"\s+(.*)$/.exec(line);
    if (match === null) continue;
    const command = (match[3] ?? '').trim();
    const body = functionBody(text, command.split(/\s+/)[0] ?? '');
    steps.push({
      line,
      desc: match[2] ?? '',
      advisory: match[1] !== undefined,
      lines: body === undefined ? [command] : shellCodeLines(body),
    });
  }
  return steps;
}

interface LocalCall {
  index: number;
  /** The arguments after the script path, resolved against local.sh's assignments. */
  args: string[];
  /** The words after `||`, if any. */
  tail: string[];
}

/** The lines of `lines` that run `bash "$SCRIPT_DIR/<script>" …`. */
function localCalls(lines: readonly string[], script: string, text: string): LocalCall[] {
  const vars = shellAssignments(text);
  const path = new RegExp(String.raw`^\$\{?SCRIPT_DIR\}?/${script.replace('.', '\\.')}$`);
  const calls: LocalCall[] = [];
  lines.forEach((line, index) => {
    const words = shellWords(line.trim());
    if (words[0] !== 'bash' || !path.test(words[1] ?? '')) return;
    const or = words.indexOf('||');
    calls.push({
      index,
      args: words.slice(2, or === -1 ? undefined : or).map((w) => expandShell(w, vars)),
      tail: or === -1 ? [] : words.slice(or + 1),
    });
  });
  return calls;
}

/** `|| return` or `|| return $?`: the script's status, a SKIP (77) included, ends the step. */
function propagates(call: LocalCall, lastIndex: number): boolean {
  const tail = call.tail.join(' ');
  if (tail === '') return call.index === lastIndex;
  return tail === 'return' || tail === 'return $?';
}

function localImages(text: string, smokeText: string): Images {
  const vars = shellAssignments(text);
  return {
    api: vars.get('SMOKE_API_IMAGE') ?? smokeDefaultImage(smokeText, 'SMOKE_API_IMAGE'),
    sidecar: vars.get('SMOKE_SIDECAR_IMAGE') ?? smokeDefaultImage(smokeText, 'SMOKE_SIDECAR_IMAGE'),
  };
}

/** One blocking step runs the smoke, syft.sh over each image and image-scan.sh over those SBOMs. */
function localImageViolations(text: string, smokeText: string): string[] {
  const steps = localSteps(text).filter((s) => s.lines.some((l) => l.includes('image-smoke.sh')));
  if (steps.length !== 1) {
    return [`local.sh has ${String(steps.length)} steps that run image-smoke.sh, not one`];
  }
  const step = steps[0];
  if (step === undefined) return [];
  const violations: string[] = [];
  if (step.advisory) violations.push('the image step runs through advisory_step, not step');
  if (step.desc.trim() === '') violations.push('the image step has no description');
  const last = step.lines.length - 1;

  const smoke = localCalls(step.lines, 'image-smoke.sh', text);
  const smokeCall = smoke[0];
  if (smoke.length !== 1 || smokeCall === undefined) {
    violations.push('the image step does not run bash "$SCRIPT_DIR/image-smoke.sh" once');
  } else {
    if (smokeCall.args.length !== 0) violations.push('image-smoke.sh gets arguments');
    if (!propagates(smokeCall, last) || smokeCall.index === last) {
      violations.push(
        'image-smoke.sh is not followed by || return, so its SKIP does not end the step',
      );
    }
  }

  const syft = localCalls(step.lines, 'syft.sh', text);
  const images = localImages(text, smokeText);
  const targets: [string, string][] = [
    ['API', images.api],
    ['sidecar', images.sidecar],
  ];
  for (const [what, image] of targets) {
    const count = syft.filter(
      (c) => c.args.length === 2 && isImageSource(c.args[1] ?? '', image),
    ).length;
    if (count !== 1) {
      violations.push(
        `syft.sh scans the ${what} image (${image}) ${String(count)} times, not once`,
      );
    }
  }
  for (const call of syft) {
    if (call.args.length !== 2) violations.push('a syft.sh call is not <sbom path> <image>');
    if (!propagates(call, last)) violations.push('a syft.sh call is not followed by || return');
    if (smokeCall !== undefined && call.index < smokeCall.index) {
      violations.push('syft.sh runs before image-smoke.sh');
    }
  }

  const scan = localCalls(step.lines, 'image-scan.sh', text);
  const scanCall = scan[0];
  if (scan.length !== 1 || scanCall === undefined) {
    violations.push('the image step does not run bash "$SCRIPT_DIR/image-scan.sh" once');
  } else {
    const written = syft.map((c) => c.args[0] ?? '').sort();
    const scanned = [...scanCall.args].sort();
    if (scanned.length < 2 || JSON.stringify(scanned) !== JSON.stringify(written)) {
      violations.push(
        `image-scan.sh scans [${scanned.join(', ')}], not the SBOMs syft.sh wrote [${written.join(', ')}]`,
      );
    }
    if (!propagates(scanCall, last)) violations.push('image-scan.sh is not followed by || return');
    if (syft.some((c) => c.index > scanCall.index)) {
      violations.push('image-scan.sh runs before syft.sh has written every SBOM');
    }
  }
  if (step.lines.some((l) => /\bGITHUB_ACTIONS\b/.test(l))) {
    violations.push('the image step touches GITHUB_ACTIONS');
  }
  return violations;
}

// ---------------------------------------------------------------------------
// The tests over the real files.
// ---------------------------------------------------------------------------

describe('the image CI job (046 task 2.7, design D7, N14, Q48)', () => {
  it('ci.yml has a job keyed image on an Ubuntu runner (Docker, jq and openssl for image-smoke.sh)', () => {
    const job = requireImageJob();

    expect(child(job, 'runs-on')?.value ?? '').toMatch(/^ubuntu-/);
  });

  it('image-smoke.sh names the two images it builds, so the job can scan them', () => {
    const images = ciImages(workflow(), imageJob() ?? parseYaml(''), read(IMAGE_SMOKE_PATH));

    expect(images.api, 'the API image').not.toBe('');
    expect(images.sidecar, 'the sidecar image').not.toBe('');
    expect(images.api).not.toBe(images.sidecar);
  });

  it('the job checks out the repo, runs the setup action (pnpm install) and then image-smoke.sh once', () => {
    const job = requireImageJob();

    expect(imageSmokeViolations(job)).toEqual([]);
  });

  it('CI records a software bill of materials for each image: syft.sh over the API image and over the sidecar image, after the smoke, each SBOM uploaded as an artifact', () => {
    const root = workflow();
    const job = requireImageJob();

    expect(sbomViolations(root, job, ciImages(root, job, read(IMAGE_SMOKE_PATH)))).toEqual([]);
  });

  it('CI fails on a fixable high or critical vulnerability: image-scan.sh scans the two SBOM paths syft.sh wrote', () => {
    const root = workflow();
    const job = requireImageJob();

    expect(imageScanViolations(root, job)).toEqual([]);
  });

  it('CI fails when the bill of materials cannot be produced: nothing skips the job, tolerates a failure of its steps or overrides GITHUB_ACTIONS (N14)', () => {
    const root = workflow();
    const job = requireImageJob();

    expect(triggerViolations(root, IMAGE_PROBES)).toEqual([]);
    expect(imageNoSkipViolations(root, job)).toEqual([]);
  });

  it('the job has permissions contents: read only, no Azure login and no secrets', () => {
    const root = workflow();
    const job = requireImageJob();

    expect(permissionViolations(root, job)).toEqual([]);
    expect(azureLoginViolations(root, job, read(WORKFLOW_PATH))).toEqual([]);
  });

  it('every action of the job is pinned by a 40-character commit SHA: the checkout (persist-credentials: false) and upload-artifact the other jobs pin', () => {
    const root = workflow();
    const job = requireImageJob();
    const steps = stepsOf(job);

    expect(pinViolations(job, read(SETUP_ACTION_PATH))).toEqual([]);
    expect(steps.filter(isUpload), 'an actions/upload-artifact step').not.toEqual([]);
    expect(uploadRefViolations(root, job)).toEqual([]);

    const checkouts = steps.filter(isCheckout);
    expect(checkouts, 'one actions/checkout step').toHaveLength(1);
    const checkout = checkouts[0] ?? parseYaml('');
    expect(steps.indexOf(checkout), 'the checkout is the first step').toBe(0);
    expect(withOf(checkout, 'persist-credentials')).toBe('false');
    const elsewhere = new Set(
      jobsOf(root)
        .filter((other) => other.key !== IMAGE_JOB)
        .flatMap((other) => stepsOf(other).map(usesOf))
        .filter((ref) => ref.startsWith('actions/checkout@')),
    );
    expect([...elsewhere]).toContain(usesOf(checkout));
  });

  it('the smoke keeps its pinned probe and PostgreSQL images, and Syft and Grype run only through their checksum-verified scripts', () => {
    const root = workflow();
    const job = requireImageJob();

    expect(imageOverrideViolations(root, job)).toEqual([]);
    expect(scannerInstallViolations(read(WORKFLOW_PATH))).toEqual([]);
  });

  it('the repo SBOM job is unchanged: syft.sh with its output path only, so it still scans dir:.', () => {
    const root = workflow();
    const job = jobOf(root, SBOM_JOB);
    expect(job, `ci.yml keeps the job "${SBOM_JOB}"`).toBeDefined();
    const calls = scriptCalls(root, job ?? parseYaml(''), SYFT_SCRIPT);

    expect(calls.map((c) => ({ exact: c.exact, args: c.args }))).toEqual([
      { exact: true, args: [`${RUNNER_TEMP_EXPR}/sbom.spdx.json`] },
    ]);
  });
});

describe('local.sh runs the image job (046 task 2.7, design D7)', () => {
  it('local.sh has one blocking step that runs image-smoke.sh, syft.sh over both images and image-scan.sh over those SBOMs', () => {
    expect(localImageViolations(read(LOCAL_SH_PATH), read(IMAGE_SMOKE_PATH))).toEqual([]);
  });

  it('the repo SBOM step of local.sh is unchanged: syft.sh with no argument', () => {
    const syftSteps = localSteps(read(LOCAL_SH_PATH)).filter(
      (s) => s.lines.length === 1 && /\/syft\.sh"/.test(s.lines[0] ?? ''),
    );

    expect(syftSteps.map((s) => s.line)).toEqual(['step "syft (SBOM)" bash "$SCRIPT_DIR/syft.sh"']);
  });
});

// ---------------------------------------------------------------------------
// Scratch image workflows: each rule rejects what it guards.
// ---------------------------------------------------------------------------

const UPLOAD_SHA = '043fb46d1a93c77aae656e7c1c64a875d1fc6a0a';
const API_IMAGE = 'tayzu-api:smoke';
const SIDECAR_IMAGE = 'tayzu-cerbos-sidecar:smoke';
const SCRATCH_IMAGES: Images = { api: API_IMAGE, sidecar: SIDECAR_IMAGE };
const API_SBOM = '"${{ runner.temp }}/sbom-api.spdx.json"';
const SIDECAR_SBOM = '"${{ runner.temp }}/sbom-sidecar.spdx.json"';
const SYFT_API = `          bash ${SYFT_SCRIPT} ${API_SBOM} ${API_IMAGE}`;
const SYFT_SIDECAR = `          bash ${SYFT_SCRIPT} ${SIDECAR_SBOM} docker:${SIDECAR_IMAGE}`;
const SCAN_RUN = `      - run: bash ${IMAGE_SCAN_SCRIPT} "$RUNNER_TEMP/sbom-api.spdx.json" ${SIDECAR_SBOM}`;
const UPLOAD_API = [
  `      - uses: actions/upload-artifact@${UPLOAD_SHA}`,
  '        with:',
  '          name: sbom-api',
  '          path: ${{ runner.temp }}/sbom-api.spdx.json',
].join('\n');

const COMPLIANT_IMAGE = [
  'on:',
  '  push:',
  '  pull_request:',
  'permissions:',
  '  contents: read',
  'jobs:',
  '  other:',
  '    runs-on: ubuntu-latest',
  '    steps:',
  `      - uses: actions/upload-artifact@${UPLOAD_SHA}`,
  '  image:',
  '    runs-on: ubuntu-latest',
  '    steps:',
  `      - uses: actions/checkout@${SHA}`,
  '        with:',
  '          persist-credentials: false',
  `      - uses: ${SETUP_ACTION}`,
  `      - run: ${IMAGE_SMOKE_RUN}`,
  '      - run: |',
  SYFT_API,
  SYFT_SIDECAR,
  UPLOAD_API,
  `      - uses: actions/upload-artifact@${UPLOAD_SHA}`,
  '        if: ${{ always() }}',
  '        with:',
  '          name: sbom-sidecar',
  '          path: ${{ runner.temp }}/sbom-sidecar.spdx.json',
  SCAN_RUN,
].join('\n');

function scratchImage(text: string): { root: YamlNode; job: YamlNode } {
  const root = parseYaml(text);
  return { root, job: jobOf(root, IMAGE_JOB) ?? parseYaml('') };
}

const LOCAL_SKELETON = [
  'SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
  'SBOM_DIR="${CI_TOOLS_CACHE:-$HOME/.cache/tayzu-ci-tools}/image-sbom"',
  'image_job() {',
  '  bash "$SCRIPT_DIR/image-smoke.sh" || return',
  `  bash "$SCRIPT_DIR/syft.sh" "$SBOM_DIR/api.spdx.json" ${API_IMAGE} || return`,
  `  bash "$SCRIPT_DIR/syft.sh" "$SBOM_DIR/sidecar.spdx.json" docker:${SIDECAR_IMAGE} || return $?`,
  '  bash "$SCRIPT_DIR/image-scan.sh" "$SBOM_DIR/api.spdx.json" "${SBOM_DIR}/sidecar.spdx.json"',
  '}',
  'step "infra (OpenTofu, TFLint, Checkov)" bash "$SCRIPT_DIR/infra-check.sh"',
  'step "image (smoke, SBOM, scan)" image_job',
  'step "syft (SBOM)" bash "$SCRIPT_DIR/syft.sh"',
].join('\n');

const SMOKE_DEFAULTS = [
  `SIDECAR_IMAGE="\${SMOKE_SIDECAR_IMAGE:-${SIDECAR_IMAGE}}"`,
  `API_IMAGE="\${SMOKE_API_IMAGE:-${API_IMAGE}}"`,
].join('\n');

describe('the image rules of this file reject what they guard', () => {
  it('the compliant scratch image job passes every rule', () => {
    const { root, job } = scratchImage(COMPLIANT_IMAGE);

    expect(ciImages(root, job, SMOKE_DEFAULTS)).toEqual(SCRATCH_IMAGES);
    expect(imageSmokeViolations(job)).toEqual([]);
    expect(sbomViolations(root, job, SCRATCH_IMAGES)).toEqual([]);
    expect(imageScanViolations(root, job)).toEqual([]);
    expect(imageNoSkipViolations(root, job)).toEqual([]);
    expect(imageOverrideViolations(root, job)).toEqual([]);
    expect(scannerInstallViolations(COMPLIANT_IMAGE)).toEqual([]);
    expect(uploadRefViolations(root, job)).toEqual([]);
    expect(triggerViolations(root, IMAGE_PROBES)).toEqual([]);
    expect(permissionViolations(root, job)).toEqual([]);
    expect(azureLoginViolations(root, job, COMPLIANT_IMAGE)).toEqual([]);
    expect(pinViolations(job, '')).toEqual([]);
  });

  it('the image names follow a SMOKE_*_IMAGE override in the env and default to the script', () => {
    const { root, job } = scratchImage(
      COMPLIANT_IMAGE.replace(
        '  image:\n    runs-on: ubuntu-latest',
        '  image:\n    runs-on: ubuntu-latest\n    env:\n      SMOKE_API_IMAGE: tayzu-api:ci',
      ),
    );

    expect(ciImages(root, job, SMOKE_DEFAULTS)).toEqual({
      api: 'tayzu-api:ci',
      sidecar: SIDECAR_IMAGE,
    });
    expect(smokeDefaultImage('', 'SMOKE_API_IMAGE')).toBe('');
  });

  it('the smoke rule rejects a missing smoke, a missing setup action and a setup after the smoke', () => {
    const noSmoke = scratchImage(COMPLIANT_IMAGE.replace(`      - run: ${IMAGE_SMOKE_RUN}\n`, ''));
    expect(imageSmokeViolations(noSmoke.job)).toEqual([
      `the job has 0 steps whose run is exactly \`${IMAGE_SMOKE_RUN}\`, not one`,
    ]);

    const noSetup = scratchImage(COMPLIANT_IMAGE.replace(`      - uses: ${SETUP_ACTION}\n`, ''));
    expect(imageSmokeViolations(noSetup.job)).toEqual([
      `the job does not use ${SETUP_ACTION} (pnpm install for pnpm db:migrate)`,
    ]);

    const lateSetup = scratchImage(
      COMPLIANT_IMAGE.replace(`      - uses: ${SETUP_ACTION}\n`, '').replace(
        `      - run: ${IMAGE_SMOKE_RUN}\n`,
        `      - run: ${IMAGE_SMOKE_RUN}\n      - uses: ${SETUP_ACTION}\n`,
      ),
    );
    expect(imageSmokeViolations(lateSetup.job)).toEqual([
      `${SETUP_ACTION} runs after image-smoke.sh`,
    ]);
  });

  it('the SBOM rule rejects syft.sh with no source (dir:.), another image, a registry source, a syft before the smoke and a missing upload', () => {
    const noSource = scratchImage(
      COMPLIANT_IMAGE.replace(SYFT_API, `          bash ${SYFT_SCRIPT} ${API_SBOM}`),
    );
    expect(sbomViolations(noSource.root, noSource.job, SCRATCH_IMAGES)).toEqual([
      `a syft.sh line is not exactly bash ${SYFT_SCRIPT} <sbom path> <image>: bash ${SYFT_SCRIPT} ${API_SBOM}`,
      `syft.sh scans the API image (${API_IMAGE}) 0 times, not once`,
    ]);

    const registry = scratchImage(
      COMPLIANT_IMAGE.replace(
        SYFT_SIDECAR,
        `          bash ${SYFT_SCRIPT} ${SIDECAR_SBOM} registry:${SIDECAR_IMAGE}`,
      ),
    );
    expect(sbomViolations(registry.root, registry.job, SCRATCH_IMAGES)).toEqual([
      `syft.sh scans the sidecar image (${SIDECAR_IMAGE}) 0 times, not once`,
    ]);

    const twice = scratchImage(
      COMPLIANT_IMAGE.replace(SYFT_SIDECAR, SYFT_API.replace('api.spdx', 'sidecar.spdx')),
    );
    expect(sbomViolations(twice.root, twice.job, SCRATCH_IMAGES)).toEqual([
      `syft.sh scans the API image (${API_IMAGE}) 2 times, not once`,
      `syft.sh scans the sidecar image (${SIDECAR_IMAGE}) 0 times, not once`,
    ]);

    const early = scratchImage(
      COMPLIANT_IMAGE.replace(`      - run: ${IMAGE_SMOKE_RUN}\n`, '').replace(
        SCAN_RUN,
        `      - run: ${IMAGE_SMOKE_RUN}\n${SCAN_RUN}`,
      ),
    );
    expect(sbomViolations(early.root, early.job, SCRATCH_IMAGES)).toEqual([
      `syft.sh runs before image-smoke.sh has built the images: ${SYFT_API.trim()}`,
      `syft.sh runs before image-smoke.sh has built the images: ${SYFT_SIDECAR.trim()}`,
    ]);

    const notUploaded = scratchImage(COMPLIANT_IMAGE.replace(`${UPLOAD_API}\n`, ''));
    expect(sbomViolations(notUploaded.root, notUploaded.job, SCRATCH_IMAGES)).toEqual([
      `no actions/upload-artifact step after syft.sh uploads ${RUNNER_TEMP_EXPR}/sbom-api.spdx.json`,
    ]);

    const ignored = scratchImage(
      COMPLIANT_IMAGE.replace(UPLOAD_API, `${UPLOAD_API}\n          if-no-files-found: ignore`),
    );
    expect(sbomViolations(ignored.root, ignored.job, SCRATCH_IMAGES)).toEqual([
      `the upload actions/upload-artifact@${UPLOAD_SHA} ignores a missing SBOM`,
    ]);
  });

  it('the SBOM rule resolves ${{ env.X }} and $X, so the same path written two ways matches', () => {
    const text = COMPLIANT_IMAGE.replace(
      '  image:\n    runs-on: ubuntu-latest',
      '  image:\n    runs-on: ubuntu-latest\n    env:\n      SBOM_DIR: ${{ runner.temp }}/sboms',
    )
      .replace(SYFT_API, `          bash ${SYFT_SCRIPT} "$SBOM_DIR/api.spdx.json" ${API_IMAGE}`)
      .replace(
        '          path: ${{ runner.temp }}/sbom-api.spdx.json',
        '          path: ${{ env.SBOM_DIR }}/api.spdx.json',
      )
      .replace('"$RUNNER_TEMP/sbom-api.spdx.json"', '"${SBOM_DIR}/api.spdx.json"');
    const { root, job } = scratchImage(text);

    expect(sbomViolations(root, job, SCRATCH_IMAGES)).toEqual([]);
    expect(imageScanViolations(root, job)).toEqual([]);
  });

  it('the scan rule rejects a missing scan, one SBOM, another path and a scan before syft', () => {
    const missing = scratchImage(COMPLIANT_IMAGE.replace(SCAN_RUN, ''));
    expect(imageScanViolations(missing.root, missing.job)).toEqual([
      'the job calls image-scan.sh 0 times, not once',
    ]);

    const one = scratchImage(
      COMPLIANT_IMAGE.replace(SCAN_RUN, `      - run: bash ${IMAGE_SCAN_SCRIPT} ${SIDECAR_SBOM}`),
    );
    expect(imageScanViolations(one.root, one.job)).toEqual([
      'image-scan.sh scans fewer than two SBOMs',
      `image-scan.sh scans [${RUNNER_TEMP_EXPR}/sbom-sidecar.spdx.json], not the SBOMs syft.sh wrote [${RUNNER_TEMP_EXPR}/sbom-api.spdx.json, ${RUNNER_TEMP_EXPR}/sbom-sidecar.spdx.json]`,
    ]);

    const other = scratchImage(
      COMPLIANT_IMAGE.replace(SCAN_RUN, SCAN_RUN.replace('sbom-api.spdx.json', 'api.json')),
    );
    expect(imageScanViolations(other.root, other.job)).toEqual([
      `image-scan.sh scans [${RUNNER_TEMP_EXPR}/api.json, ${RUNNER_TEMP_EXPR}/sbom-sidecar.spdx.json], not the SBOMs syft.sh wrote [${RUNNER_TEMP_EXPR}/sbom-api.spdx.json, ${RUNNER_TEMP_EXPR}/sbom-sidecar.spdx.json]`,
    ]);

    const early = scratchImage(
      COMPLIANT_IMAGE.replace(SCAN_RUN, '').replace(
        `      - run: ${IMAGE_SMOKE_RUN}\n`,
        `      - run: ${IMAGE_SMOKE_RUN}\n${SCAN_RUN}\n`,
      ),
    );
    expect(imageScanViolations(early.root, early.job)).toEqual([
      'image-scan.sh runs before syft.sh has written every SBOM',
    ]);
  });

  it('the no-SKIP rule rejects continue-on-error, if:, || true, set +e, a shell override and every GITHUB_ACTIONS override', () => {
    const text = COMPLIANT_IMAGE.replace(
      '  image:\n    runs-on: ubuntu-latest',
      [
        '  image:',
        "    if: github.event_name == 'push'",
        '    continue-on-error: true',
        '    env:',
        '      GITHUB_ACTIONS: false',
        '    runs-on: ubuntu-latest',
      ].join('\n'),
    )
      .replace(
        `      - run: ${IMAGE_SMOKE_RUN}`,
        [
          '      - run: echo "GITHUB_ACTIONS=false" >> "$GITHUB_ENV"',
          `      - run: ${IMAGE_SMOKE_RUN}`,
          '        continue-on-error: true',
          '        shell: bash {0}',
        ].join('\n'),
      )
      .replace(SYFT_API, `${SYFT_API} || true`)
      .replace(SYFT_SIDECAR, `          set +e\n${SYFT_SIDECAR}`)
      .replace(SCAN_RUN, `${SCAN_RUN}\n        if: success() && github.ref == 'refs/heads/main'`);
    const { root, job } = scratchImage(text);

    expect(imageNoSkipViolations(root, job)).toEqual([
      'the job has an if: condition',
      'the job has continue-on-error',
      'the step echo "GITHUB_ACTIONS=false" >> "$GITHUB_ENV" touches GITHUB_ACTIONS',
      `the step ${IMAGE_SMOKE_RUN} has continue-on-error`,
      `the step ${IMAGE_SMOKE_RUN} sets shell:`,
      `the step ${[SYFT_API.trim() + ' || true', 'set +e', SYFT_SIDECAR.trim()].join('\n')} tolerates a failure: ${SYFT_API.trim()} || true`,
      `the step ${[SYFT_API.trim() + ' || true', 'set +e', SYFT_SIDECAR.trim()].join('\n')} tolerates a failure: set +e`,
      `the step ${SCAN_RUN.replace('      - run: ', '')} has an if: condition`,
      'an env mapping the job sees sets GITHUB_ACTIONS',
    ]);

    const inline = scratchImage(
      COMPLIANT_IMAGE.replace(
        `      - run: ${IMAGE_SMOKE_RUN}`,
        `      - run: GITHUB_ACTIONS= ${IMAGE_SMOKE_RUN}`,
      ),
    );
    expect(imageNoSkipViolations(inline.root, inline.job)).toEqual([
      `the step GITHUB_ACTIONS= ${IMAGE_SMOKE_RUN} touches GITHUB_ACTIONS`,
    ]);
  });

  it('the override rule rejects a replaced probe or PostgreSQL image, and the scanner rule rejects anchore actions, downloads and images', () => {
    const overrides = scratchImage(
      COMPLIANT_IMAGE.replace(
        `      - run: ${IMAGE_SMOKE_RUN}`,
        `      - run: ${IMAGE_SMOKE_RUN}\n        env:\n          SMOKE_PG_IMAGE: postgres:18`,
      ),
    );
    expect(imageOverrideViolations(overrides.root, overrides.job)).toEqual([
      'the job overrides the pinned SMOKE_PG_IMAGE',
    ]);

    const text = COMPLIANT_IMAGE.replace(
      SCAN_RUN,
      [
        `      - uses: anchore/scan-action@${SHA}`,
        `      - uses: anchore/sbom-action@${SHA}`,
        '      - run: curl -sSfL https://raw.githubusercontent.com/anchore/grype/main/install.sh | sh',
        '      - run: docker run --rm anchore/syft:v1.52.0 tayzu-api:smoke',
        '      - run: grype sbom:sbom.json --fail-on high',
        SCAN_RUN,
      ].join('\n'),
    );
    expect(scannerInstallViolations(text)).toEqual([
      `job image runs Syft or Grype through anchore/scan-action@${SHA}`,
      `job image runs Syft or Grype through anchore/sbom-action@${SHA}`,
      'job image downloads Syft or Grype outside the scripts',
      'job image runs Syft or Grype outside the scripts: curl -sSfL https://raw.githubusercontent.com/anchore/grype/main/install.sh | sh',
      'job image runs Syft or Grype from an image',
      'job image runs Syft or Grype outside the scripts: docker run --rm anchore/syft:v1.52.0 tayzu-api:smoke',
      'job image runs Syft or Grype outside the scripts: grype sbom:sbom.json --fail-on high',
    ]);
  });

  it('the upload rule rejects an upload-artifact ref the other jobs do not pin', () => {
    const { root, job } = scratchImage(
      COMPLIANT_IMAGE.replace(UPLOAD_API, UPLOAD_API.replace(UPLOAD_SHA, SHA)),
    );

    expect(uploadRefViolations(root, job)).toEqual([
      `the job uses actions/upload-artifact@${SHA}, not the upload-artifact the other jobs pin`,
    ]);
  });

  it('the local.sh image rule accepts the compliant step and rejects advisory_step, a lost SKIP, || true, a missing image and other scan paths', () => {
    expect(localImageViolations(LOCAL_SKELETON, SMOKE_DEFAULTS)).toEqual([]);

    expect(
      localImageViolations('step "syft (SBOM)" bash "$SCRIPT_DIR/syft.sh"', SMOKE_DEFAULTS),
    ).toEqual(['local.sh has 0 steps that run image-smoke.sh, not one']);

    expect(
      localImageViolations(
        LOCAL_SKELETON.replace('step "image (smoke, SBOM, scan)"', 'advisory_step "image"'),
        SMOKE_DEFAULTS,
      ),
    ).toEqual(['the image step runs through advisory_step, not step']);

    expect(
      localImageViolations(
        LOCAL_SKELETON.replace('image-smoke.sh" || return', 'image-smoke.sh" || true'),
        SMOKE_DEFAULTS,
      ),
    ).toEqual(['image-smoke.sh is not followed by || return, so its SKIP does not end the step']);

    expect(
      localImageViolations(
        LOCAL_SKELETON.replace('image-smoke.sh" || return', 'image-smoke.sh"'),
        SMOKE_DEFAULTS,
      ),
    ).toEqual(['image-smoke.sh is not followed by || return, so its SKIP does not end the step']);

    expect(
      localImageViolations(
        LOCAL_SKELETON.replace(`docker:${SIDECAR_IMAGE} || return $?`, 'dir:. || return $?'),
        SMOKE_DEFAULTS,
      ),
    ).toEqual([`syft.sh scans the sidecar image (${SIDECAR_IMAGE}) 0 times, not once`]);

    expect(
      localImageViolations(
        LOCAL_SKELETON.replace('"${SBOM_DIR}/sidecar.spdx.json"', '"/tmp/sidecar.spdx.json"'),
        SMOKE_DEFAULTS,
      ),
    ).toEqual([
      // ${CI_TOOLS_CACHE:-…} is unset in local.sh, so its fallback is what both sides compare.
      'image-scan.sh scans [$HOME/.cache/tayzu-ci-tools/image-sbom/api.spdx.json, /tmp/sidecar.spdx.json], not the SBOMs syft.sh wrote [$HOME/.cache/tayzu-ci-tools/image-sbom/api.spdx.json, $HOME/.cache/tayzu-ci-tools/image-sbom/sidecar.spdx.json]',
    ]);
  });
});

// ===========================================================================
// 046 Q114 (amends D7): the collector image is built, given an SBOM and scanned.
// ===========================================================================
//
// D7 and Q48 require "an SBOM and a failing vulnerability scan per image", and the
// release deploys a third image, `config/otel-collector/Dockerfile`. Red phase: the
// image job and the image step of local.sh build only the API and sidecar images.
//
// The collector image is built either by a `docker build -f
// config/otel-collector/Dockerfile -t <tag>` line of the job (or of local.sh's image
// step), or by `image-smoke.sh` itself; exactly one of them builds it. Then `syft.sh`
// scans that tag once (`<tag>` or `docker:<tag>`) after the build, the SBOM is uploaded,
// and the one `image-scan.sh` call scans it. Nothing on that path has `if:`,
// `continue-on-error` or a tolerated failure.

const COLLECTOR_DOCKERFILE_PATH = 'config/otel-collector/Dockerfile';
const COLLECTOR_DOCKERFILE = /(?:^|\/)config\/otel-collector\/Dockerfile$/;
const COLLECTOR_PROBES = [COLLECTOR_DOCKERFILE_PATH, 'config/otel-collector/config.yaml'];

/** The value of the first of `flags` in a word list (`-t x`, `-t=x`, `--tag x`). */
function flagWord(words: readonly string[], flags: readonly string[]): string | undefined {
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i] ?? '';
    for (const flag of flags) {
      if (word === flag) return words[i + 1];
      if (word.startsWith(`${flag}=`)) return word.slice(flag.length + 1);
    }
  }
  return undefined;
}

interface CollectorBuildLine {
  /** The index of the line in `lines`. */
  index: number;
  tag: string;
  line: string;
}

/** Every `docker [buildx] build` line of `lines` whose Dockerfile is the collector's. */
function collectorBuildLines(
  lines: readonly string[],
  resolve: (word: string) => string,
): CollectorBuildLine[] {
  const found: CollectorBuildLine[] = [];
  lines.forEach((line, index) => {
    const words = shellWords(line.trim());
    const at = words.findIndex(
      (w, i) =>
        w === 'docker' &&
        (words[i + 1] === 'build' || (words[i + 1] === 'buildx' && words[i + 2] === 'build')),
    );
    if (at === -1) return;
    const rest = words.slice(at);
    const file = resolve(flagWord(rest, ['-f', '--file']) ?? '');
    if (!COLLECTOR_DOCKERFILE.test(file)) return;
    found.push({ index, tag: resolve(flagWord(rest, ['-t', '--tag']) ?? ''), line: line.trim() });
  });
  return found;
}

/** image-smoke.sh's assignments, its `SMOKE_*` inputs overridden by `overrides`. */
function smokeVars(smokeText: string, overrides: ReadonlyMap<string, string>): Map<string, string> {
  const vars = shellAssignments(smokeText);
  for (const [key, value] of overrides) if (key.startsWith('SMOKE_')) vars.set(key, value);
  return vars;
}

interface CiCollectorBuild {
  tag: string;
  stepIndex: number;
  line: string;
}

/** The collector builds the job runs: its own docker build lines and image-smoke.sh's. */
function ciCollectorBuilds(root: YamlNode, job: YamlNode, smokeText: string): CiCollectorBuild[] {
  const builds: CiCollectorBuild[] = [];
  stepsOf(job).forEach((step, stepIndex) => {
    const env = stepEnv(root, job, step);
    for (const b of collectorBuildLines(shellCodeLines(runOf(step)), (w) =>
      expandCi(w, env, true),
    )) {
      builds.push({ tag: b.tag, stepIndex, line: b.line });
    }
    if (isImageSmoke(step)) {
      const vars = smokeVars(smokeText, env);
      for (const b of collectorBuildLines(shellCodeLines(smokeText), (w) => expandShell(w, vars))) {
        builds.push({ tag: b.tag, stepIndex, line: `image-smoke.sh: ${b.line}` });
      }
    }
  });
  return builds;
}

/** The image job builds the collector image once, Syft scans it once, and image-scan.sh fails on it. */
function ciCollectorViolations(root: YamlNode, job: YamlNode, smokeText: string): string[] {
  const steps = stepsOf(job);
  const builds = ciCollectorBuilds(root, job, smokeText);
  if (builds.length !== 1) {
    return [
      `the image job builds ${COLLECTOR_DOCKERFILE_PATH} ${String(builds.length)} times, not once`,
    ];
  }
  const build = builds[0] as CiCollectorBuild;
  const violations: string[] = [];
  if (build.tag === '') violations.push('the collector build names no -t tag');
  const buildStep = steps[build.stepIndex] ?? parseYaml('');
  if (child(buildStep, 'continue-on-error') !== undefined) {
    violations.push('the step that builds the collector image has continue-on-error');
  }
  if (child(buildStep, 'if') !== undefined) {
    violations.push('the step that builds the collector image has an if: condition');
  }
  if (TOLERATED_FAILURE.test(build.line)) {
    violations.push(`the collector build tolerates a failure: ${build.line}`);
  }

  const syft = scriptCalls(root, job, SYFT_SCRIPT).filter((c) =>
    isImageSource(c.args[1] ?? '', build.tag),
  );
  const call = syft[0];
  if (syft.length !== 1 || call === undefined) {
    violations.push(
      `syft.sh scans the collector image (${build.tag}) ${String(syft.length)} times, not once`,
    );
    return violations;
  }
  if (!call.exact || call.args.length !== 2) {
    violations.push(`the collector syft.sh line is not exactly bash ${SYFT_SCRIPT} <sbom> <image>`);
  }
  if (call.stepIndex <= build.stepIndex) {
    violations.push('syft.sh scans the collector image before it is built');
  }
  const syftStep = steps[call.stepIndex] ?? parseYaml('');
  if (child(syftStep, 'continue-on-error') !== undefined || child(syftStep, 'if') !== undefined) {
    violations.push('the collector syft.sh step has continue-on-error or an if: condition');
  }
  const out = call.args[0] ?? '';
  const uploaded = steps.some(
    (step, index) =>
      isUpload(step) && index > call.stepIndex && uploadPaths(root, job, step).includes(out),
  );
  if (!uploaded)
    violations.push(`no actions/upload-artifact step uploads the collector SBOM ${out}`);

  const scans = scriptCalls(root, job, IMAGE_SCAN_SCRIPT).filter(
    (s) => s.stepIndex > call.stepIndex && s.args.includes(out),
  );
  if (scans.length === 0) violations.push(`image-scan.sh does not scan the collector SBOM ${out}`);
  for (const scan of scans) {
    const scanStep = steps[scan.stepIndex] ?? parseYaml('');
    if (child(scanStep, 'continue-on-error') !== undefined) {
      violations.push('the image-scan.sh step over the collector SBOM has continue-on-error');
    }
    if (child(scanStep, 'if') !== undefined) {
      violations.push('the image-scan.sh step over the collector SBOM has an if: condition');
    }
  }
  return violations;
}

/** local.sh's image step builds the collector image once, Syft scans it and image-scan.sh fails on it. */
function localCollectorViolations(text: string, smokeText: string): string[] {
  const steps = localSteps(text).filter((s) => s.lines.some((l) => l.includes('image-smoke.sh')));
  const step = steps[0];
  if (steps.length !== 1 || step === undefined) {
    return [`local.sh has ${String(steps.length)} steps that run image-smoke.sh, not one`];
  }
  const vars = shellAssignments(text);
  const last = step.lines.length - 1;
  const builds = collectorBuildLines(step.lines, (w) => expandShell(w, vars)).map((b) => ({
    ...b,
    own: true,
  }));
  const smoke = localCalls(step.lines, 'image-smoke.sh', text)[0];
  if (smoke !== undefined) {
    const sv = smokeVars(smokeText, vars);
    for (const b of collectorBuildLines(shellCodeLines(smokeText), (w) => expandShell(w, sv))) {
      builds.push({ index: smoke.index, tag: b.tag, line: b.line, own: false });
    }
  }
  if (builds.length !== 1) {
    return [
      `the image step of local.sh builds ${COLLECTOR_DOCKERFILE_PATH} ${String(builds.length)} times, not once`,
    ];
  }
  const build = builds[0] as (typeof builds)[number];
  const violations: string[] = [];
  if (build.tag === '') violations.push('the collector build names no -t tag');
  if (build.own && !/\|\|\s*return\b/.test(build.line)) {
    violations.push('the collector build of local.sh is not followed by || return');
  }
  const syft = localCalls(step.lines, 'syft.sh', text).filter(
    (c) => c.args.length === 2 && isImageSource(c.args[1] ?? '', build.tag),
  );
  const call = syft[0];
  if (syft.length !== 1 || call === undefined) {
    violations.push(
      `syft.sh scans the collector image (${build.tag}) ${String(syft.length)} times, not once`,
    );
    return violations;
  }
  if (call.index <= build.index)
    violations.push('syft.sh scans the collector image before it is built');
  if (!propagates(call, last))
    violations.push('the collector syft.sh call is not followed by || return');
  const out = call.args[0] ?? '';
  const scans = localCalls(step.lines, 'image-scan.sh', text).filter(
    (s) => s.index > call.index && s.args.includes(out),
  );
  if (scans.length === 0) violations.push(`image-scan.sh does not scan the collector SBOM ${out}`);
  return violations;
}

describe('046 Q114: the image job builds, SBOMs and scans the collector image (amends D7)', () => {
  it(`CI builds ${COLLECTOR_DOCKERFILE_PATH} once in the image job, and a change to it runs the workflow`, () => {
    const root = workflow();
    const job = requireImageJob();

    expect(triggerViolations(root, COLLECTOR_PROBES)).toEqual([]);
    expect(ciCollectorBuilds(root, job, read(IMAGE_SMOKE_PATH)).map((b) => b.line)).toHaveLength(1);
  });

  it('CI records an SBOM of the collector image with syft.sh, uploads it, and image-scan.sh fails on it, with no if: or continue-on-error', () => {
    const root = workflow();
    const job = requireImageJob();

    expect(ciCollectorViolations(root, job, read(IMAGE_SMOKE_PATH))).toEqual([]);
  });

  it('local.sh mirrors it: its image step builds the collector image, runs syft.sh over it and image-scan.sh over that SBOM', () => {
    expect(localCollectorViolations(read(LOCAL_SH_PATH), read(IMAGE_SMOKE_PATH))).toEqual([]);
  });
});

const COLLECTOR_IMAGE = 'tayzu-otel-collector:smoke';
const COLLECTOR_SBOM = '"${{ runner.temp }}/sbom-collector.spdx.json"';
const COLLECTOR_IMAGE_JOB = COMPLIANT_IMAGE.replace(
  '      - run: |\n',
  [
    `      - run: docker build -f ${COLLECTOR_DOCKERFILE_PATH} -t ${COLLECTOR_IMAGE} .`,
    `      - run: bash ${SYFT_SCRIPT} ${COLLECTOR_SBOM} docker:${COLLECTOR_IMAGE}`,
    `      - uses: actions/upload-artifact@${UPLOAD_SHA}`,
    '        with:',
    '          name: sbom-collector',
    '          path: ${{ runner.temp }}/sbom-collector.spdx.json',
    '      - run: |',
    '',
  ].join('\n'),
).replace(SCAN_RUN, `${SCAN_RUN} ${COLLECTOR_SBOM}`);

const COLLECTOR_LOCAL = LOCAL_SKELETON.replace(
  '  bash "$SCRIPT_DIR/image-scan.sh" "$SBOM_DIR/api.spdx.json" "${SBOM_DIR}/sidecar.spdx.json"',
  [
    `  docker build -f "$SCRIPT_DIR/../../${COLLECTOR_DOCKERFILE_PATH}" -t ${COLLECTOR_IMAGE} "$SCRIPT_DIR/../.." || return`,
    `  bash "$SCRIPT_DIR/syft.sh" "$SBOM_DIR/collector.spdx.json" docker:${COLLECTOR_IMAGE} || return`,
    '  bash "$SCRIPT_DIR/image-scan.sh" "$SBOM_DIR/api.spdx.json" "${SBOM_DIR}/sidecar.spdx.json" "$SBOM_DIR/collector.spdx.json"',
  ].join('\n'),
);

describe('the Q114 collector rules reject what they guard', () => {
  it('a compliant scratch job and local.sh pass, also with the build inside image-smoke.sh', () => {
    const { root, job } = scratchImage(COLLECTOR_IMAGE_JOB);
    expect(ciCollectorViolations(root, job, SMOKE_DEFAULTS)).toEqual([]);
    expect(imageScanViolations(root, job)).toEqual([]);
    expect(localCollectorViolations(COLLECTOR_LOCAL, SMOKE_DEFAULTS)).toEqual([]);

    const smokeBuilds = [
      SMOKE_DEFAULTS,
      `COLLECTOR_IMAGE="\${SMOKE_COLLECTOR_IMAGE:-${COLLECTOR_IMAGE}}"`,
      `docker build -f "$REPO_ROOT/${COLLECTOR_DOCKERFILE_PATH}" \\`,
      '  -t "$COLLECTOR_IMAGE" "$REPO_ROOT"',
    ].join('\n');
    const viaSmoke = scratchImage(
      COLLECTOR_IMAGE_JOB.replace(
        `      - run: docker build -f ${COLLECTOR_DOCKERFILE_PATH} -t ${COLLECTOR_IMAGE} .\n`,
        '',
      ),
    );
    expect(ciCollectorViolations(viaSmoke.root, viaSmoke.job, smokeBuilds)).toEqual([]);
  });

  it('rejects no collector build, a build that may fail, no SBOM of it and a scan that skips it', () => {
    const noBuild = scratchImage(COMPLIANT_IMAGE);
    expect(ciCollectorViolations(noBuild.root, noBuild.job, SMOKE_DEFAULTS)).toEqual([
      `the image job builds ${COLLECTOR_DOCKERFILE_PATH} 0 times, not once`,
    ]);

    const soft = scratchImage(
      COLLECTOR_IMAGE_JOB.replace(
        `      - run: docker build -f ${COLLECTOR_DOCKERFILE_PATH}`,
        `      - continue-on-error: true\n        run: docker build -f ${COLLECTOR_DOCKERFILE_PATH}`,
      ),
    );
    expect(ciCollectorViolations(soft.root, soft.job, SMOKE_DEFAULTS)).toEqual([
      'the step that builds the collector image has continue-on-error',
    ]);

    const noSbom = scratchImage(COLLECTOR_IMAGE_JOB.replace(`docker:${COLLECTOR_IMAGE}`, 'dir:.'));
    expect(ciCollectorViolations(noSbom.root, noSbom.job, SMOKE_DEFAULTS)).toEqual([
      `syft.sh scans the collector image (${COLLECTOR_IMAGE}) 0 times, not once`,
    ]);

    const unscanned = scratchImage(
      COLLECTOR_IMAGE_JOB.replace(`${SCAN_RUN} ${COLLECTOR_SBOM}`, SCAN_RUN),
    );
    expect(ciCollectorViolations(unscanned.root, unscanned.job, SMOKE_DEFAULTS)).toEqual([
      'image-scan.sh does not scan the collector SBOM ${{ runner.temp }}/sbom-collector.spdx.json',
    ]);

    expect(localCollectorViolations(LOCAL_SKELETON, SMOKE_DEFAULTS)).toEqual([
      `the image step of local.sh builds ${COLLECTOR_DOCKERFILE_PATH} 0 times, not once`,
    ]);
    expect(
      localCollectorViolations(
        COLLECTOR_LOCAL.replace(' "$SBOM_DIR/collector.spdx.json"\n', '\n').replace(
          '"${SBOM_DIR}/sidecar.spdx.json" "$SBOM_DIR/collector.spdx.json"',
          '"${SBOM_DIR}/sidecar.spdx.json"',
        ),
        SMOKE_DEFAULTS,
      ),
    ).toEqual([
      'image-scan.sh does not scan the collector SBOM $HOME/.cache/tayzu-ci-tools/image-sbom/collector.spdx.json',
    ]);
  });
});

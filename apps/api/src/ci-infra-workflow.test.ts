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

/** The workflow runs on pushes and pull requests, whatever `infra/` file they change. */
function triggerViolations(root: YamlNode): string[] {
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
    for (const file of INFRA_PROBES) {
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

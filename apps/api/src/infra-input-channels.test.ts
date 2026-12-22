/**
 * `049` task 2.6 (design D3; Q6, Q7, Q17): every root variable reaches a plan through exactly one
 * channel. Requirement "Every environment input has one channel", scenario "No input has two
 * channels or none" (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** the declared inputs are compared with both variables files and the deployment workflow
 * - **THEN** each input is supplied by exactly one of them, and the check names any input that is
 *   supplied twice or never
 *
 * The channels (D3): both committed variables files; a `TF_VAR_*` of the plan job from `vars.*` or
 * `secrets.*`; the apply job's own secret, `database_administrator_password` only (`046` Q74); and
 * the three image digests the plan job writes to `$GITHUB_ENV` (`046` Q116). `-var-file` takes
 * precedence over `TF_VAR_*`, so a value with two channels silently loses one (B3). A default is
 * not a channel: a variable with nothing but a default cannot be changed per environment (B4). The
 * apply job repeats the plan's state-encryption values, which is the same channel, not a second one.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { isRecord } from '../../../scripts/ci/safe-json.js';
import { ENVIRONMENTS_DIR, INFRA_DIR, REPO_ROOT } from './__fixtures__/checkov-runner.js';
import { loadModule } from './__fixtures__/hcl-eval.js';
import {
  child,
  jobOf,
  parseYaml,
  runOf,
  stepsOf,
  type YamlNode,
} from './__fixtures__/workflow-yaml.js';

const WORKFLOW_PATH = join(REPO_ROOT, '.github', 'workflows', 'deploy.yml');
const APPLY_ONLY_VARIABLE = 'database_administrator_password';
const WORKFLOW_WRITTEN = ['application_image', 'cerbos_image', 'otel_collector_image'];
const FROM_GITHUB = /^\$\{\{\s*(?:vars|secrets)\.[A-Za-z_]\w*\s*\}\}$/;
const FROM_SECRET = /^\$\{\{\s*secrets\.[A-Za-z_]\w*\s*\}\}$/;

interface Inputs {
  readonly variables: readonly string[];
  /** Each environment's committed variables file. */
  readonly files: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly workflow: string;
}

function realInputs(): Inputs {
  const files: Record<string, Record<string, unknown>> = {};
  for (const file of readdirSync(ENVIRONMENTS_DIR).sort()) {
    const parsed: unknown = JSON.parse(readFileSync(join(ENVIRONMENTS_DIR, file), 'utf8'));
    if (!isRecord(parsed)) throw new Error(`${file} is not a JSON object`);
    files[file.replace('.tfvars.json', '')] = parsed;
  }
  return {
    variables: loadModule(INFRA_DIR)
      .blocks.filter(({ type }) => type === 'variable')
      .map(({ labels }) => labels[0] ?? '')
      .sort(),
    files,
    workflow: readFileSync(WORKFLOW_PATH, 'utf8'),
  };
}

/** The `TF_VAR_*` entries of a job: the workflow's, its own and its steps' `env:`. */
function tfVarEntries(root: YamlNode, job: YamlNode): Map<string, string[]> {
  const entries = new Map<string, string[]>();
  for (const scope of [root, job, ...stepsOf(job)]) {
    for (const { key, value } of child(scope, 'env')?.children ?? []) {
      if (key?.startsWith('TF_VAR_') !== true) continue;
      const name = key.slice('TF_VAR_'.length);
      entries.set(name, [...(entries.get(name) ?? []), value]);
    }
  }
  return entries;
}

function channelViolations({ variables, files, workflow }: Inputs): string[] {
  const root = parseYaml(workflow);
  const plan = jobOf(root, 'plan');
  const apply = jobOf(root, 'apply');
  if (plan === undefined || apply === undefined) return ['the workflow has no plan or apply job'];
  const violations: string[] = [];
  const channels = new Map<string, string[]>(variables.map((name) => [name, []]));
  const supply = (name: string, channel: string): void => {
    const found = channels.get(name);
    if (found === undefined) violations.push(`${name}: supplied by ${channel} but not declared`);
    else found.push(channel);
  };

  const environments = Object.keys(files);
  for (const name of new Set(Object.values(files).flatMap((values) => Object.keys(values)))) {
    supply(name, 'the variables files');
    for (const environment of environments) {
      if (!Object.hasOwn(files[environment] ?? {}, name)) {
        violations.push(`${name}: missing from the ${environment} variables file`);
      }
    }
  }

  const planEntries = tfVarEntries(root, plan);
  for (const [name, values] of planEntries) {
    supply(name, "the plan job's environment");
    if (values.length !== 1 || !values.every((value) => FROM_GITHUB.test(value))) {
      violations.push(`${name}: the plan job does not read it once from vars or secrets`);
    }
  }
  for (const [name, values] of tfVarEntries(root, apply)) {
    if (name === APPLY_ONLY_VARIABLE) {
      supply(name, "the apply job's secret");
      if (!values.every((value) => FROM_SECRET.test(value))) {
        violations.push(`${name}: the apply job does not read it from secrets`);
      }
    } else if (values.some((value) => !(planEntries.get(name) ?? []).includes(value))) {
      violations.push(`${name}: the apply job supplies a value the plan did not have`);
    }
  }

  const written = new Set<string>();
  for (const job of [plan, apply]) {
    for (const step of stepsOf(job)) {
      const run = runOf(step);
      for (const match of run.matchAll(/\bTF_VAR_(\w+)=[^\n]*GITHUB_ENV/g)) {
        written.add(match[1] ?? '');
      }
      if (/\btofu\b/.test(run) && /\s-var(?:=|\s)/.test(run)) {
        violations.push('a tofu command takes an input with -var');
      }
    }
  }
  for (const name of written) {
    supply(name, 'the workflow');
    if (!WORKFLOW_WRITTEN.includes(name)) {
      violations.push(`${name}: written by the workflow, and it is not an image`);
    }
  }

  for (const [name, found] of channels) {
    if (found.length === 0) violations.push(`${name}: no channel`);
    if (found.length > 1) violations.push(`${name}: ${found.join(' and ')}`);
  }
  return violations;
}

/** The inputs with each file's values changed by `change`, the originals untouched. */
function withFiles(
  inputs: Inputs,
  change: (values: Record<string, unknown>, environment: string) => void,
): Inputs {
  const files = structuredClone(inputs.files) as Record<string, Record<string, unknown>>;
  for (const [environment, values] of Object.entries(files)) change(values, environment);
  return { ...inputs, files };
}

/** The inputs with one `TF_VAR_*` line in the plan job, replacing the variable's own if any. */
function withPlanEntry(inputs: Inputs, name: string, value: string): Inputs {
  const anchor = '      TF_VAR_public_host_name:';
  if (!inputs.workflow.includes(anchor)) throw new Error('mutation target not found');
  const applyAt = inputs.workflow.indexOf('\n  apply:');
  const upToPlan = inputs.workflow
    .slice(0, applyAt)
    .replace(new RegExp(`^ +TF_VAR_${name}: .*\\n`, 'm'), '')
    .replace(anchor, () => `      TF_VAR_${name}: ${value}\n${anchor}`);
  return { ...inputs, workflow: upToPlan + inputs.workflow.slice(applyAt) };
}

describe('infra: every environment input has one channel (049 D3; B3, B4)', () => {
  it('No input has two channels or none', () => {
    const inputs = realInputs();
    expect(Object.keys(inputs.files)).toEqual(['production', 'sandbox']);
    expect(inputs.variables).toEqual(
      expect.arrayContaining([APPLY_ONLY_VARIABLE, ...WORKFLOW_WRITTEN]),
    );
    expect(channelViolations(inputs)).toEqual([]);
  });

  it('No variables file is loaded that the check does not read', () => {
    expect(
      readdirSync(INFRA_DIR).filter((file) => /\.tfvars(?:\.json)?$/.test(file)),
      'OpenTofu loads terraform.tfvars and *.auto.tfvars of the root by itself',
    ).toEqual([]);
  });

  it('B3: a relay value in both the variables files and the workflow is named', () => {
    const copy = withPlanEntry(
      withFiles(realInputs(), (values) => {
        values['smtp_host'] = null;
      }),
      'smtp_host',
      '${{ vars.TF_VAR_SMTP_HOST }}',
    );
    expect(channelViolations(copy)).toContain(
      "smtp_host: the variables files and the plan job's environment",
    );
  });

  it('B4: a mount switch in neither the variables files nor the workflow is named', () => {
    const copy = withFiles(realInputs(), (values) => {
      delete values['mount_identity_routes'];
    });
    expect(channelViolations(copy)).toContain('mount_identity_routes: no channel');
  });

  it('a variable in only one variables file is named with the file that lacks it', () => {
    const copy = withFiles(realInputs(), (values, environment) => {
      if (environment === 'sandbox') delete values['smtp_port'];
    });
    expect(channelViolations(copy)).toContain('smtp_port: missing from the sandbox variables file');
  });

  it('a new variable without a channel, a literal, and an undeclared input are named', () => {
    const inputs = realInputs();
    expect(
      channelViolations({ ...inputs, variables: [...inputs.variables, 'new_input'] }),
    ).toContain('new_input: no channel');
    expect(channelViolations(withPlanEntry(inputs, 'operator_group_object_id', 'abc'))).toContain(
      'operator_group_object_id: the plan job does not read it once from vars or secrets',
    );
    expect(channelViolations(withPlanEntry(inputs, 'SMTP_HOST', '${{ vars.X }}'))).toContain(
      "SMTP_HOST: supplied by the plan job's environment but not declared",
    );
  });

  it('an administrator password that also reaches the plan is named', () => {
    expect(
      channelViolations(withPlanEntry(realInputs(), APPLY_ONLY_VARIABLE, '${{ secrets.X }}')),
    ).toContain(`${APPLY_ONLY_VARIABLE}: the plan job's environment and the apply job's secret`);
  });
});

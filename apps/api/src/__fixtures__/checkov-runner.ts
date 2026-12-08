/**
 * The shared Checkov runner of the Checkov policy tests (`046` design D2 and D15, task
 * 4.3; reused by 4.4, 4.5 and every later `infra-*.test.ts` with `TAYZU_*` policies).
 *
 * D2: "one Vitest file per invariant family (for example
 * `apps/api/src/infra-network.test.ts`) runs the pinned Checkov over `infra/` with
 * `--external-checks-dir infra/__fixtures__/checkov` and each environment's `--var-file`,
 * through a shared helper under `apps/api/src/__fixtures__/`, and asserts zero failed
 * checks for its policy ids. [...] A test fails with an explicit message, never a skip,
 * when the pinned Checkov cannot run."
 *
 * It runs Checkov exactly the way `scripts/ci/infra-check.sh` does (`checkov_scan`): the
 * image of the `checkov` stage of `scripts/ci/Dockerfile.images`, pinned by digest, in a
 * container with no network that reads the repository read-only, `--framework terraform`
 * and `--skip-download`. The only differences are `--check <ids>` (only the policies the
 * test asks for) and `-o json`. Nothing is installed: a missing Docker, or an image that
 * cannot be pulled, throws.
 */
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
export const INFRA_DIR = join(REPO_ROOT, 'infra');
export const ENVIRONMENTS_DIR = join(INFRA_DIR, 'environments');
/** D1 and D2: the platform's own policies. */
export const CHECKOV_EXTERNAL_CHECKS_DIR = join(INFRA_DIR, '__fixtures__', 'checkov');
const IMAGES_PATH = join(REPO_ROOT, 'scripts', 'ci', 'Dockerfile.images');

/** Where the repository is mounted in the container (as in `infra-check.sh`). */
const CONTAINER_REPO = '/src';
/** Where a variables file outside the repository is mounted. */
const CONTAINER_VARS = '/tayzu-vars';

const ENV_FILE_SUFFIX = '.tfvars.json';

/** One Checkov result for one resource. */
export interface CheckovResult {
  readonly checkId: string;
  /** Checkov's resource address, for example `module.network.azurerm_subnet.database`. */
  readonly resource: string;
  /** The file that declares the resource, relative to the repository root. */
  readonly file: string;
  readonly lines: readonly [number, number];
  /** The resource's source text, as Checkov prints it. */
  readonly code: string;
}

/** The results of one policy id. */
export interface CheckovPolicyOutcome {
  readonly passed: readonly CheckovResult[];
  readonly failed: readonly CheckovResult[];
}

export interface CheckovReport {
  /** Every requested id, with empty lists when Checkov reported nothing for it. */
  readonly byId: ReadonlyMap<string, CheckovPolicyOutcome>;
  readonly resourceCount: number;
  readonly checkovVersion: string;
}

export interface CheckovRunOptions {
  /** The policy ids to run (`--check`). Never empty: an empty list would run every check. */
  readonly checks: readonly string[];
  /** Absolute path of the variables file (`--var-file`); may be outside the repository. */
  readonly varFile: string;
  /** Absolute path of the Terraform directory (`-d`), inside the repository; default `infra/`. */
  readonly directory?: string;
  /** Absolute path of the external checks (`--external-checks-dir`), inside the repository. */
  readonly externalChecksDir?: string;
}

/** The pinned image of the `checkov` stage, as `pinned_image checkov` reads it. */
export function pinnedCheckovImage(): string {
  const text = readFileSync(IMAGES_PATH, 'utf8');
  for (const line of text.split('\n')) {
    const words = line.trim().split(/\s+/);
    if (words[0] === 'FROM' && words[2] === 'AS' && words[3] === 'checkov') {
      const image = words[1] ?? '';
      if (!/^[^\s@]+:[^\s@]+@sha256:[0-9a-f]{64}$/.test(image)) {
        throw new Error(`the checkov stage of ${IMAGES_PATH} is not pinned by tag and digest`);
      }
      return image;
    }
  }
  throw new Error(`no checkov stage in ${IMAGES_PATH}`);
}

/** The Checkov release of the pinned image's tag, for example `3.4.6`. */
export function pinnedCheckovVersion(): string {
  const match = /:([^@]+)@/.exec(pinnedCheckovImage());
  if (match?.[1] === undefined) throw new Error('the pinned checkov image has no tag');
  return match[1];
}

/** Each environment's variables file, `infra/environments/<env>.tfvars.json`. */
export function environmentVarFiles(): { readonly environment: string; readonly path: string }[] {
  const files = readdirSync(ENVIRONMENTS_DIR)
    .filter((file) => file.endsWith(ENV_FILE_SUFFIX))
    .sort()
    .map((file) => ({
      environment: file.slice(0, -ENV_FILE_SUFFIX.length),
      path: join(ENVIRONMENTS_DIR, file),
    }));
  // Fail closed, as infra-check.sh does: no variables file means nothing is scanned.
  if (files.length === 0) throw new Error(`no *${ENV_FILE_SUFFIX} in ${ENVIRONMENTS_DIR}`);
  return files;
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path));
    else out.push(path);
  }
  return out;
}

/**
 * The `TAYZU_*` ids declared in the external checks directory: `id:` of a YAML policy or
 * `id = "..."` of a Python one. Checkov silently ignores an unknown `--check` id, so a test
 * reads this to tell "the policy does not exist" from "it evaluated nothing".
 */
export function registeredPolicyIds(dir: string = CHECKOV_EXTERNAL_CHECKS_DIR): Set<string> {
  const ids = new Set<string>();
  for (const file of filesUnder(dir)) {
    const text = readFileSync(file, 'utf8');
    const pattern = /\.ya?ml$/.test(file)
      ? /^\s*id:\s*["']?(TAYZU_[A-Z]+_\d{3})["']?\s*$/gm
      : file.endsWith('.py')
        ? /\bid\s*=\s*["'](TAYZU_[A-Z]+_\d{3})["']/g
        : undefined;
    if (pattern === undefined) continue;
    for (const match of text.matchAll(pattern)) {
      if (match[1] !== undefined) ids.add(match[1]);
    }
  }
  return ids;
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function containerPath(hostPath: string, what: string): string {
  if (!isInside(REPO_ROOT, hostPath)) {
    throw new Error(`checkov-runner: the ${what} must be inside the repository: ${hostPath}`);
  }
  return `${CONTAINER_REPO}/${relative(REPO_ROOT, hostPath).split(sep).join('/')}`;
}

function hostFile(containerAbsPath: string): string {
  const prefix = `${CONTAINER_REPO}/`;
  return containerAbsPath.startsWith(prefix)
    ? containerAbsPath.slice(prefix.length)
    : containerAbsPath;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toResult(raw: unknown): CheckovResult {
  if (!isObject(raw)) throw new Error('checkov-runner: a Checkov result is not an object');
  const range = Array.isArray(raw.file_line_range) ? raw.file_line_range : [];
  const code = Array.isArray(raw.code_block)
    ? raw.code_block
        .map((line: unknown) => (Array.isArray(line) ? String(line[1] ?? '') : ''))
        .join('')
    : '';
  return {
    checkId: String(raw.check_id),
    resource: String(raw.resource),
    file: hostFile(String(raw.file_abs_path ?? raw.file_path)),
    lines: [Number(range[0] ?? 0), Number(range[1] ?? 0)],
    code,
  };
}

interface ExecOutcome {
  readonly code: number | string | null;
  readonly stdout: string;
  readonly stderr: string;
}

function run(command: string, args: readonly string[]): Promise<ExecOutcome> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : (error.code ?? null);
        resolve({ code, stdout, stderr });
      },
    );
  });
}

function tail(text: string): string {
  return text.trim().split('\n').slice(-20).join('\n');
}

/**
 * Runs the pinned Checkov once over `directory` with one variables file and returns the
 * passed and failed results of each requested id. Throws, with the reason, when Docker or
 * the pinned image cannot run, when Checkov does not answer JSON, when its version is not
 * the pinned one, or when a file cannot be parsed.
 */
export async function runCheckov(options: CheckovRunOptions): Promise<CheckovReport> {
  if (options.checks.length === 0) {
    throw new Error('checkov-runner: no policy id requested (an empty --check runs every check)');
  }
  const image = pinnedCheckovImage();
  const directory = containerPath(options.directory ?? INFRA_DIR, 'Terraform directory');
  const externalChecks = containerPath(
    options.externalChecksDir ?? CHECKOV_EXTERNAL_CHECKS_DIR,
    'external checks directory',
  );

  const mounts = ['-v', `${REPO_ROOT}:${CONTAINER_REPO}:ro`];
  let varFile: string;
  if (isInside(REPO_ROOT, options.varFile)) {
    varFile = containerPath(options.varFile, 'variables file');
  } else {
    mounts.push('-v', `${dirname(options.varFile)}:${CONTAINER_VARS}:ro`);
    varFile = `${CONTAINER_VARS}/${basename(options.varFile)}`;
  }

  const user =
    typeof process.getuid === 'function' && typeof process.getgid === 'function'
      ? ['--user', `${String(process.getuid())}:${String(process.getgid())}`]
      : [];
  const args = [
    'run',
    '--rm',
    '--network',
    'none',
    ...user,
    '-e',
    'HOME=/tmp',
    ...mounts,
    '-w',
    CONTAINER_REPO,
    image,
    '-d',
    directory,
    '--var-file',
    varFile,
    '--external-checks-dir',
    externalChecks,
    '--framework',
    'terraform',
    '--check',
    options.checks.join(','),
    '--skip-download',
    '-o',
    'json',
  ];

  const outcome = await run('docker', args);
  if (outcome.code === 'ENOENT') {
    throw new Error(
      'checkov-runner: docker is not installed, so the pinned Checkov image cannot run. ' +
        'The Checkov policy tests need Docker (design D2: they fail, never skip).',
    );
  }
  // Checkov exits 0 with no failed check and 1 with one; anything else is a run that did
  // not happen (no daemon, an image that cannot be pulled, a crash).
  if (outcome.code !== 0 && outcome.code !== 1) {
    throw new Error(
      `checkov-runner: the pinned Checkov (${image}) could not run (exit ${String(outcome.code)}). ` +
        `The Checkov policy tests need a Docker daemon and the pinned image (design D2: they ` +
        `fail, never skip).\n${tail(outcome.stderr)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(outcome.stdout) as unknown;
  } catch {
    throw new Error(
      `checkov-runner: Checkov did not answer JSON (exit ${String(outcome.code)}).\n` +
        `${tail(outcome.stdout)}\n${tail(outcome.stderr)}`,
    );
  }

  // One report per framework: an array when there are several, one object otherwise; a
  // bare summary object when no resource was scanned at all.
  const reports = (Array.isArray(parsed) ? parsed : [parsed]).filter(isObject);
  const passed = new Map<string, CheckovResult[]>(options.checks.map((id) => [id, []]));
  const failed = new Map<string, CheckovResult[]>(options.checks.map((id) => [id, []]));
  let resourceCount = 0;
  let checkovVersion = '';
  for (const report of reports) {
    const summary = isObject(report.summary) ? report.summary : report;
    resourceCount += Number(summary.resource_count ?? 0);
    if (typeof summary.checkov_version === 'string') checkovVersion = summary.checkov_version;
    const results = isObject(report.results) ? report.results : {};
    const parsingErrors = Array.isArray(results.parsing_errors) ? results.parsing_errors : [];
    if (parsingErrors.length > 0 || Number(summary.parsing_errors ?? 0) > 0) {
      throw new Error(
        `checkov-runner: Checkov could not parse ${parsingErrors.map(String).join(', ') || 'a file'}`,
      );
    }
    for (const [key, target] of [
      ['passed_checks', passed],
      ['failed_checks', failed],
    ] as const) {
      const list = results[key];
      if (!Array.isArray(list)) continue;
      for (const raw of list) {
        const result = toResult(raw);
        // Checkov may also report an id close to a requested one; keep only what was asked.
        target.get(result.checkId)?.push(result);
      }
    }
  }

  const pinned = pinnedCheckovVersion();
  if (checkovVersion !== pinned) {
    throw new Error(
      `checkov-runner: Checkov answered version "${checkovVersion}", not the pinned ${pinned}`,
    );
  }

  return {
    byId: new Map(
      options.checks.map((id) => [
        id,
        { passed: passed.get(id) ?? [], failed: failed.get(id) ?? [] },
      ]),
    ),
    resourceCount,
    checkovVersion,
  };
}

/** The outcome of one id; empty lists when the report has nothing for it. */
export function outcomeOf(report: CheckovReport, id: string): CheckovPolicyOutcome {
  return report.byId.get(id) ?? { passed: [], failed: [] };
}

/** `resource (file:start-end)`, for assertion messages. */
export function describeResult(result: CheckovResult): string {
  return `${result.resource} (${result.file}:${String(result.lines[0])}-${String(result.lines[1])})`;
}

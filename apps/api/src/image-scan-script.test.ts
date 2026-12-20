/**
 * `046` task 2.6 (design D7, Resolved decision Q48): `scripts/ci/image-scan.sh`, the
 * vulnerability scan the `image` job of `ci.yml` runs over each image's SBOM (task 2.7 wires
 * it after `syft.sh`). The scenario "A fixable high vulnerability fails the image job"
 * (`specs/platform-deployment/spec.md`): "WHEN an image's bill of materials lists a package
 * with a high or critical vulnerability that has a fixed version and no audited waiver THEN
 * the image job fails and names the package and the advisory". The requirement adds: CI MUST
 * "fail on a high or critical vulnerability that has a fixed version unless an audited waiver
 * names it".
 *
 * A real Grype run needs its release binary and its database from `grype.anchore.io`, so it
 * belongs to the job itself (task 2.7's `pnpm ci:local` and CI). This file stays meaningful
 * offline in three parts:
 *
 * 1. **The decision** is a TypeScript helper, `scripts/ci/image-scan-findings.ts`, fed
 *    recorded Grype JSON results (`__fixtures__/image-scan/*.grype.json`, the shape of
 *    Grype 0.122.1's `-o json`) and waiver tables.
 * 2. **The script** runs for real with a stand-in Grype (`__fixtures__/image-scan/fake-grype.sh`)
 *    placed where the script caches the pinned binary, and a `curl` on `PATH` that always
 *    fails, so nothing reaches the network. The stand-in only prints the recorded result next
 *    to the SBOM it is given; every decision is the script's and the helper's.
 * 3. **Text rules** over the script, each a check that returns its problems, proven by the
 *    self-tests at the end to accept the D7 shape and reject each violation.
 *
 * ## Contract (red phase: neither file exists yet)
 *
 * ```ts
 * // scripts/ci/image-scan-findings.ts
 * export interface ImageScanWaiver {
 *   advisory: string;            // the advisory ID the row starts with (GHSA-… or CVE-…)
 *   packages: readonly string[]; // the backticked names of the Package cell
 *   expiry: string;              // the first YYYY-MM-DD of the Expiry cell
 * }
 * // The rows of the "### Waivers table" under "## Audited waiver path for `pnpm audit`"
 * // of a dependencies.md text, and of no other table. A row without an expiry date is not
 * // a waiver (the waiver path: "A waiver without an expiry is not accepted").
 * export function parseWaivers(markdown: string): readonly ImageScanWaiver[];
 * // parseWaivers of docs/security/dependencies.md, read from its fixed repository path:
 * // the only waiver source.
 * export function readWaivers(): readonly ImageScanWaiver[];
 * export interface ImageScanFinding {
 *   package: string;  // artifact.name
 *   version: string;  // artifact.version
 *   advisory: string; // vulnerability.id
 *   severity: string; // vulnerability.severity
 *   fixedIn: readonly string[]; // vulnerability.fix.versions
 * }
 * // The matches of one Grype JSON result that block the job: severity High or Critical,
 * // fix.state "fixed", and no waiver whose advisory is the match's and whose packages name
 * // the artifact, unexpired on `today` (YYYY-MM-DD). Throws on a report that is not a
 * // Grype result (no `matches` array): fail closed.
 * export function blockingFindings(
 *   report: unknown, waivers: readonly ImageScanWaiver[], today: string,
 * ): readonly ImageScanFinding[];
 * // Throws an Error naming the package and the advisory of every blocking finding, or
 * // the unreadable report; returns when nothing blocks.
 * export function assertNoBlockingFindings(
 *   report: unknown, waivers: readonly ImageScanWaiver[], today: string,
 * ): void;
 * ```
 *
 * Its `main` (guarded like `dast-coverage.ts`) reads each Grype JSON file named on the
 * command line, applies `readWaivers()` with today's UTC date, prints one line per blocking
 * finding naming the package and the advisory, and exits non-zero when any blocks or a file
 * cannot be read.
 *
 * `scripts/ci/image-scan.sh <sbom.spdx.json>...`:
 *
 * - `set -euo pipefail` and `source "$SCRIPT_DIR/lib.sh"`, like `gitleaks.sh`; no `set -x`,
 *   no `set +e`, no `|| true`, and nothing printed that names a secret.
 * - Grype at the version of `docs/security/dependencies.md` ("Infrastructure and CI tools
 *   (`046`)", 0.122.1), every `grype_*` SHA-256 of its "Release archive checksums" table in
 *   the script or `lib.sh`, downloaded from `github.com/anchore/grype/releases/download/` with
 *   `curl -o <file>`, checked with `verify_sha256 <file>` before it is unpacked. The binary
 *   lives at `$CI_TOOLS_CACHE/grype/<version>/grype`; a cached executable there is reused
 *   with no download (the `syft.sh` and `gitleaks.sh` layout).
 * - The database comes from Grype's own update from `grype.anchore.io` (D7: "The job reaches
 *   `grype.anchore.io` for the vulnerability database"): with Grype cached, the script makes
 *   no download, no URL in the script is on any other host, and the update is never turned
 *   off without a pinned `grype db import`, nor its age check disabled.
 * - One or more SBOM paths as arguments (task 2.7 passes the API's and the sidecar's), every
 *   one scanned (`sbom:<file>`, or the file) with JSON output (`-o json`, to standard output
 *   or a file), and the results judged by the helper. No argument is a usage failure. Grype
 *   gets no `--fail-on`: a waived finding would fail the job.
 * - Waivers come only from the audited table, through the helper: no Grype configuration or
 *   ignore file (`--config`, `-c`, `GRYPE_CONFIG`, `.grype.yaml`), no `--ignore-states`,
 *   `--only-notfixed` or `--exclude`, and no such file tracked in the repository.
 * - In CI (`GITHUB_ACTIONS=true`) a Grype that cannot be downloaded or cannot load its
 *   database fails the job with no SKIP (the `cannot_run` pattern of `infra-check.sh`).
 *   Locally it never passes silently (a `lib.sh` SKIP, exit 77, or a failure).
 *
 * ## Why this fails right now
 *
 * `scripts/ci/image-scan.sh` and `scripts/ci/image-scan-findings.ts` do not exist: the text
 * and behaviour cases fail on the script's existence check, and the helper cases on
 * "Cannot find module" for `../../../scripts/ci/image-scan-findings.js` only.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import type * as ImageScanFindings from '../../../scripts/ci/image-scan-findings.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT_PATH = join(repoRoot, 'scripts', 'ci', 'image-scan.sh');
const LIB_PATH = join(repoRoot, 'scripts', 'ci', 'lib.sh');
const DEPENDENCIES_PATH = join(repoRoot, 'docs', 'security', 'dependencies.md');
const FIXTURES = fileURLToPath(new URL('./__fixtures__/image-scan/', import.meta.url));

/** The helper under test, loaded per case so the script cases run without it. */
function helper(): Promise<typeof ImageScanFindings> {
  return import('../../../scripts/ci/image-scan-findings.js');
}

/** Reads the script, so a missing one fails each case with its own path. */
function script(): string {
  expect(existsSync(SCRIPT_PATH), 'scripts/ci/image-scan.sh must exist (046 design D7)').toBe(true);
  return readFileSync(SCRIPT_PATH, 'utf8');
}

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

function fixture(name: string): unknown {
  return JSON.parse(read(join(FIXTURES, name)));
}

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

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// The pins of task 1.2, from docs/security/dependencies.md.
// ---------------------------------------------------------------------------

/** The `docs/security/dependencies.md` section of `046`'s tools. */
function toolsSection(): string {
  const text = read(DEPENDENCIES_PATH);
  const start = text.indexOf('## Infrastructure and CI tools (`046`)');
  if (start === -1) throw new Error('dependencies.md has no "Infrastructure and CI tools (046)"');
  const end = text.indexOf('\n## ', start + 1);
  return text.slice(start, end === -1 ? undefined : end);
}

/** The first two cells of each table row of `section`, unwrapped from backticks. */
function tableRows(section: string): [string, string][] {
  return section
    .split('\n')
    .filter((line) => line.startsWith('|') && !/^\|\s*-/.test(line))
    .map((line) => line.split('|').map((cell) => cell.trim().replace(/^`|`$/g, '')))
    .map((cells): [string, string] => [cells[1] ?? '', cells[2] ?? '']);
}

/** The Grype version the tools table pins. */
function grypeVersion(): string {
  const row = tableRows(toolsSection()).find(([name]) => name.startsWith('Grype'));
  const version = /^\d+\.\d+\.\d+/.exec(row?.[1] ?? '')?.[0];
  if (version === undefined) throw new Error('dependencies.md pins no Grype version');
  return version;
}

/** The Grype release archives of the "Release archive checksums" table, with their SHA-256. */
function grypeChecksums(): { archive: string; sha256: string }[] {
  const section = toolsSection();
  const start = section.indexOf('### Release archive checksums');
  if (start === -1) throw new Error('dependencies.md has no "Release archive checksums" table');
  const end = section.indexOf('\n### ', start + 1);
  return tableRows(section.slice(start, end === -1 ? undefined : end))
    .map(([archive, sha256]) => ({ archive, sha256 }))
    .filter(({ archive, sha256 }) => archive.startsWith('grype_') && /^[0-9a-f]{64}$/.test(sha256));
}

function grypeSha(platform: string): string {
  const row = grypeChecksums().find(({ archive }) => archive.includes(`_${platform}.`));
  if (row === undefined) throw new Error(`dependencies.md has no Grype archive for ${platform}`);
  return row.sha256;
}

// ---------------------------------------------------------------------------
// Checks: each returns its problems; an empty list is a pass.
// ---------------------------------------------------------------------------

function checkShape(text: string): string[] {
  const problems: string[] = [];
  const code = codeLines(text).join('\n');
  if (!/^#!\/usr\/bin\/env bash$/.test(text.split('\n')[0] ?? '')) {
    problems.push('the first line is not #!/usr/bin/env bash');
  }
  if (!/^set -euo pipefail$/m.test(text)) problems.push('no set -euo pipefail line');
  if (!/^source "\$SCRIPT_DIR\/lib\.sh"$/m.test(text)) problems.push('lib.sh is not sourced');
  if (/\bset\s+-[a-z]*x[a-z]*\b|\bset\s+-o\s+xtrace\b|\bbash\s+-[a-z]*x[a-z]*\b/.test(code)) {
    problems.push('the script traces its commands (set -x), which prints every value');
  }
  if (/\bset\s+\+e\b/.test(code)) problems.push('set +e lets a failed scan pass');
  if (/\|\|\s*(?:true|:)(?=\s|;|\)|$)/m.test(code)) problems.push('|| true lets a failure pass');
  return problems;
}

const SECRET_NAME =
  /\$\{?[A-Za-z_0-9]*(?:DATABASE_URL|SECRET|PASSWORD|PASSWD|TOKEN|CONNECTION_STRING|_KEY\b)/;

function checkNothingSecretPrinted(text: string): string[] {
  const problems: string[] = [];
  for (const line of codeLines(text)) {
    if (!/(?:^|[\s;&|(])(?:echo|printf|log|fail|info|warn|cannot_run|skip)\b/.test(line)) continue;
    if (SECRET_NAME.test(line) || /\bpostgres(?:ql)?:\/\//.test(line)) {
      problems.push(`prints a secret or connection string: ${line.trim()}`);
    }
  }
  if (/\b(?:env|printenv)\s*(?:$|[|>;])/m.test(codeLines(text).join('\n'))) {
    problems.push('dumps the environment');
  }
  return problems;
}

function checkGrypePin(text: string, lib: string): string[] {
  const problems: string[] = [];
  const version = grypeVersion();
  if (!new RegExp(`(?<![0-9.])${escapeRegExp(version)}(?![0-9])`).test(text)) {
    problems.push(`Grype ${version} (dependencies.md) is not pinned`);
  }
  const checksums = grypeChecksums();
  if (checksums.length !== 4) problems.push('dependencies.md lists four Grype archives');
  for (const { archive, sha256 } of checksums) {
    if (!text.includes(sha256) && !lib.includes(sha256)) {
      problems.push(`the SHA-256 of ${archive} is in neither the script nor lib.sh`);
    }
  }
  const known = new Set(checksums.map((c) => c.sha256));
  const unknown = codeLines(text)
    .flatMap((line) => line.match(/\b[0-9a-f]{64}\b/g) ?? [])
    .filter((sha) => !known.has(sha));
  if (unknown.length > 0) problems.push(`SHA-256 not in dependencies.md: ${unknown.join(', ')}`);
  if (!text.includes('https://github.com/anchore/grype/releases/download/v')) {
    problems.push('Grype is not downloaded from its GitHub release');
  }
  return problems;
}

function checkVerifiedBeforeUnpack(text: string): string[] {
  const problems: string[] = [];
  const lines = codeLines(text);
  const downloads = lines
    .map((line, index) => ({ index, line }))
    .filter(({ line }) => /\bcurl\b/.test(line));
  if (downloads.length === 0) problems.push('the script never downloads Grype with curl');
  for (const { index, line } of downloads) {
    if (/\s(?:-k|--insecure)\b|\s-[A-Za-z]*k[A-Za-z]*\s/.test(line)) {
      problems.push(`TLS verification is relaxed: ${line.trim()}`);
    }
    if (/\|\s*(?:ba|z)?sh\b/.test(line)) problems.push(`a download is piped into a shell`);
    const file = /\s(?:-o|--output)\s+(\S+)/.exec(line)?.[1];
    if (file === undefined) {
      problems.push(`${line.trim()} does not write to a file with -o`);
      continue;
    }
    const verifyAt = lines.findIndex(
      (l, i) => i > index && /\bverify_sha256\b/.test(l) && l.includes(file),
    );
    if (verifyAt === -1) problems.push(`${file} is never checked with verify_sha256`);
    const unpackAt = lines.findIndex(
      (l, i) => i > index && /\b(?:tar|unzip)\b/.test(l) && l.includes(file),
    );
    if (unpackAt !== -1 && (verifyAt === -1 || unpackAt < verifyAt)) {
      problems.push(`${file} is unpacked before it is verified`);
    }
  }
  return problems;
}

/** The variables that hold the Grype binary's path (`BIN="$BIN_DIR/grype"`). */
function grypeVariables(text: string): string[] {
  return [
    ...text.matchAll(
      /^\s*(?:readonly\s+|local\s+|export\s+)?([A-Za-z_]\w*)=["']?[^\s"']*\/grype["']?\s*$/gm,
    ),
  ].map((match) => match[1] ?? '');
}

/** The code lines that call the Grype binary: a variable holding it, a path, or `grype`. */
function grypeCalls(text: string): string[] {
  const names = grypeVariables(text).map(escapeRegExp);
  const variable = names.length === 0 ? '(?!)' : String.raw`"?\$\{?(?:${names.join('|')})\}?"?`;
  const call = new RegExp(
    String.raw`(?:^|[\s;&|(!])(?:${variable}|"?[^\s"]*\/grype"?|grype)(?=\s)(?!\s*\])`,
  );
  return codeLines(text).filter(
    (line) => call.test(line) && !/^\s*(?:chmod|mkdir|tar|unzip|rm|\[|test)\b/.test(line.trim()),
  );
}

function checkDatabaseSource(text: string): string[] {
  const problems: string[] = [];
  const code = codeLines(text).join('\n');
  for (const url of code.match(/\bhttps?:\/\/[^\s"'<>)]+/g) ?? []) {
    const allowed =
      url.startsWith('https://github.com/anchore/grype/releases/download/') ||
      /^https:\/\/grype\.anchore\.io(?:[/:]|$)/.test(url);
    if (!allowed) problems.push(`a URL outside the Grype release and grype.anchore.io: ${url}`);
  }
  const updateUrl = /\bGRYPE_DB_UPDATE_URL=["']?([^\s"']*)/.exec(code)?.[1];
  if (updateUrl !== undefined && !/^https:\/\/grype\.anchore\.io(?:[/:]|$)/.test(updateUrl)) {
    problems.push('GRYPE_DB_UPDATE_URL points away from grype.anchore.io');
  }
  const importsDb = grypeCalls(text).some((line) => /\sdb\s+import\b/.test(line));
  if (/\bGRYPE_DB_AUTO_UPDATE=["']?false\b/.test(code) && !importsDb) {
    problems.push('the database update is turned off with no pinned grype db import');
  }
  if (/\bGRYPE_DB_VALIDATE_AGE=["']?false\b/.test(code)) {
    problems.push('the database age check is turned off, so a stale database passes');
  }
  return problems;
}

function checkScanDecision(text: string): string[] {
  const problems: string[] = [];
  const calls = grypeCalls(text);
  if (!calls.some((line) => /(?:\s-o|\s--output)[= ]["']?json(?:=|["']?(?=\s|$))/.test(line))) {
    problems.push('no Grype scan writes JSON (-o json) for the helper to judge');
  }
  if (calls.some((line) => /\s(?:--fail-on|-f)[= ]/.test(line))) {
    problems.push('grype --fail-on would fail on a waived finding: the helper decides');
  }
  const code = codeLines(text).join('\n');
  if (
    !/\b(?:tsx|node)\b[^\n]*(?:scripts\/ci|\$\{?SCRIPT_DIR\}?)\/image-scan-findings\.ts\b/.test(
      code,
    )
  ) {
    problems.push('the helper scripts/ci/image-scan-findings.ts is never run');
  }
  return problems;
}

function checkWaiversOnlyFromTable(text: string): string[] {
  const problems: string[] = [];
  const code = codeLines(text).join('\n');
  if (grypeCalls(text).some((line) => /\s(?:--config|-c)[= ]/.test(line))) {
    problems.push('Grype reads a configuration file, which can carry ignore rules');
  }
  if (/\bGRYPE_CONFIG\b|\.grype\.ya?ml\b|\.grype\/|\.grypeignore\b/.test(code)) {
    problems.push('a Grype configuration or ignore file');
  }
  if (/--ignore-states\b|--only-notfixed\b|--exclude\b|\bGRYPE_IGNORE/.test(code)) {
    problems.push('findings are filtered outside the audited waiver table');
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Running the script offline.
// ---------------------------------------------------------------------------

interface Run {
  code: number | null;
  output: string;
  grypeCalls: string[];
  curlCalls: string[];
}

interface Workspace {
  dir: string;
  cache: string;
  bin: string;
  sboms: string;
}

let workspaces: string[] = [];

afterEach(() => {
  for (const dir of workspaces) rmSync(dir, { recursive: true, force: true });
  workspaces = [];
});

/** A scratch cache (with or without the stand-in Grype), a failing `curl` and an SBOM dir. */
function workspace(options: { grypeCached: boolean }): Workspace {
  const dir = mkdtempSync(join(tmpdir(), 'tayzu-image-scan-'));
  workspaces.push(dir);
  const cache = join(dir, 'cache');
  const bin = join(dir, 'bin');
  const sboms = join(dir, 'sboms');
  for (const path of [cache, bin, sboms]) mkdirSync(path, { recursive: true });
  if (options.grypeCached) {
    const grypeDir = join(cache, 'grype', grypeVersion());
    mkdirSync(grypeDir, { recursive: true });
    copyFileSync(join(FIXTURES, 'fake-grype.sh'), join(grypeDir, 'grype'));
    chmodSync(join(grypeDir, 'grype'), 0o755);
  }
  writeFileSync(
    join(bin, 'curl'),
    [
      '#!/usr/bin/env bash',
      'printf \'%s\\n\' "$*" >>"$FAKE_CURL_LOG"',
      'echo "curl: (7) Failed to connect: the image-scan test runs offline" >&2',
      'exit 7',
      '',
    ].join('\n'),
  );
  chmodSync(join(bin, 'curl'), 0o755);
  return { dir, cache, bin, sboms };
}

/** Puts `<name>.spdx.json` and its recorded `<name>.grype.json` in the SBOM dir. */
function sbom(ws: Workspace, name: string, from: 'fixable-high' | 'clean'): string {
  copyFileSync(join(FIXTURES, `${from}.spdx.json`), join(ws.sboms, `${name}.spdx.json`));
  copyFileSync(join(FIXTURES, `${from}.grype.json`), join(ws.sboms, `${name}.grype.json`));
  return join(ws.sboms, `${name}.spdx.json`);
}

/** Marker values of secrets the job's environment can hold (not shaped like real ones). */
const SECRET_MARKERS = {
  GITHUB_TOKEN: 'image-scan-marker-github-token',
  DATABASE_URL: 'image-scan-marker-database-url',
} as const;

function logLines(path: string): string[] {
  return existsSync(path) ? read(path).split('\n').filter(Boolean) : [];
}

function runScript(
  ws: Workspace,
  args: readonly string[],
  env: Record<string, string | undefined>,
): Promise<Run> {
  script();
  const grypeLog = join(ws.dir, 'grype.log');
  const curlLog = join(ws.dir, 'curl.log');
  // The caller's CI marker and Grype settings never leak into the run.
  const base = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => name !== 'GITHUB_ACTIONS' && !name.startsWith('GRYPE_'),
    ),
  );
  const fullEnv = {
    ...base,
    ...SECRET_MARKERS,
    PATH: `${ws.bin}:${process.env.PATH ?? ''}`,
    CI_TOOLS_CACHE: ws.cache,
    FAKE_GRYPE_LOG: grypeLog,
    FAKE_CURL_LOG: curlLog,
    ...env,
  };
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [SCRIPT_PATH, ...args], {
      cwd: repoRoot,
      env: fullEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 90_000,
    });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      output += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, output, grypeCalls: logLines(grypeLog), curlCalls: logLines(curlLog) });
    });
  });
}

/** An output line (not a line of a JSON document) that names both texts. */
function namingLine(output: string, ...texts: string[]): string | undefined {
  return output
    .split('\n')
    .find((line) => !/^\s*[[{"]/.test(line) && texts.every((text) => line.includes(text)));
}

function expectNoSecret(output: string): void {
  for (const [name, value] of Object.entries(SECRET_MARKERS)) {
    expect(output, `the output carries ${name}`).not.toContain(value);
  }
}

const SKIP_EXIT_CODE = 77;
const BEHAVIOUR_TIMEOUT = 120_000;

// ---------------------------------------------------------------------------
// The helper: Grype JSON results and the audited waiver table.
// ---------------------------------------------------------------------------

interface MatchSpec {
  id: string;
  severity: string;
  state: string;
  versions?: string[];
  name: string;
  version: string;
}

function match(spec: MatchSpec): Record<string, unknown> {
  return {
    vulnerability: {
      id: spec.id,
      dataSource: `https://github.com/advisories/${spec.id}`,
      namespace: 'github:language:javascript',
      severity: spec.severity,
      fix: { versions: spec.versions ?? [], state: spec.state },
      advisories: [],
    },
    relatedVulnerabilities: [],
    matchDetails: [],
    artifact: {
      id: `fixture-${spec.name}`,
      name: spec.name,
      version: spec.version,
      type: 'npm',
      purl: `pkg:npm/${spec.name}@${spec.version}`,
    },
  };
}

function grypeReport(matches: Record<string, unknown>[]): unknown {
  return {
    matches,
    ignoredMatches: [],
    source: { type: 'sbom', target: 'fixture.spdx.json' },
    descriptor: { name: 'grype', version: '0.122.1' },
  };
}

/** A dependencies.md fragment holding a waivers table with `rows`, in the real layout. */
function waiverDoc(rows: string[]): string {
  return [
    '## Audited waiver path for `pnpm audit`',
    '',
    'An advisory that cannot be fixed within its SLA can be waived.',
    '',
    '### Waivers table',
    '',
    '| Advisory | Package | Justification | Owner | Expiry | PR |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    '## SBOM',
    '',
  ].join('\n');
}

const LODASH_HIGH = match({
  id: 'GHSA-35jh-r3h4-6jhm',
  severity: 'High',
  state: 'fixed',
  versions: ['4.17.21'],
  name: 'lodash',
  version: '4.17.20',
});

const LODASH_WAIVER_ROW =
  '| GHSA-35jh-r3h4-6jhm (high, command injection) | `lodash` <=4.17.20, path `fixture > lodash` | A fixture waiver. | `@owner` | 2027-01-31, or as soon as the parent updates | `046` |';

const TODAY = '2026-12-06';

describe('image-scan-findings.ts: A fixable high vulnerability fails the image job (046 task 2.6, Q48)', () => {
  it('WHEN the SBOM lists a package with a high vulnerability that has a fixed version and no audited waiver THEN it blocks, naming the package and the advisory', async () => {
    const { assertNoBlockingFindings, blockingFindings } = await helper();
    const report = fixture('fixable-high.grype.json');

    expect(blockingFindings(report, [], TODAY)).toEqual([
      expect.objectContaining({ package: 'lodash', advisory: 'GHSA-35jh-r3h4-6jhm' }),
    ]);
    expect(() => {
      assertNoBlockingFindings(report, [], TODAY);
    }).toThrow(/lodash[^\n]*GHSA-35jh-r3h4-6jhm|GHSA-35jh-r3h4-6jhm[^\n]*lodash/);
  });

  it('a critical vulnerability with a fixed version blocks too', async () => {
    const { blockingFindings } = await helper();
    const report = grypeReport([
      match({
        id: 'GHSA-965c-763c-88jm',
        severity: 'Critical',
        state: 'fixed',
        versions: ['1.7.7'],
        name: 'better-auth',
        version: '1.7.6',
      }),
    ]);

    expect(blockingFindings(report, [], TODAY)).toEqual([
      expect.objectContaining({ package: 'better-auth', advisory: 'GHSA-965c-763c-88jm' }),
    ]);
  });

  it('names every blocking finding of the report, not only the first', async () => {
    const { assertNoBlockingFindings } = await helper();
    const report = grypeReport([
      LODASH_HIGH,
      match({
        id: 'CVE-2026-0001',
        severity: 'Critical',
        state: 'fixed',
        versions: ['3.0.17-1'],
        name: 'libssl3t64',
        version: '3.0.15-1',
      }),
    ]);

    let message = '';
    try {
      assertNoBlockingFindings(report, [], TODAY);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    for (const text of ['lodash', 'GHSA-35jh-r3h4-6jhm', 'libssl3t64', 'CVE-2026-0001']) {
      expect(message).toContain(text);
    }
  });

  it('Q48 threshold: a high finding with no fixed version, or a fixable one below high, does not block', async () => {
    const { assertNoBlockingFindings, blockingFindings } = await helper();
    const report = grypeReport([
      match({
        id: 'CVE-2026-1000',
        severity: 'High',
        state: 'not-fixed',
        name: 'zlib1g',
        version: '1',
      }),
      match({
        id: 'CVE-2026-1001',
        severity: 'Critical',
        state: 'wont-fix',
        name: 'libc6',
        version: '2',
      }),
      match({
        id: 'CVE-2026-1002',
        severity: 'High',
        state: 'unknown',
        name: 'tzdata',
        version: '3',
      }),
      match({
        id: 'GHSA-29mw-wpgm-hmr9',
        severity: 'Medium',
        state: 'fixed',
        versions: ['4.17.21'],
        name: 'lodash',
        version: '4.17.20',
      }),
      match({
        id: 'GHSA-0000-0000-low0',
        severity: 'Low',
        state: 'fixed',
        versions: ['2.0.0'],
        name: 'left-pad',
        version: '1.0.0',
      }),
    ]);

    expect(blockingFindings(report, [], TODAY)).toEqual([]);
    expect(() => {
      assertNoBlockingFindings(report, [], TODAY);
    }).not.toThrow();
  });

  it('a clean result does not block', async () => {
    const { assertNoBlockingFindings, blockingFindings } = await helper();
    const report = fixture('clean.grype.json');

    expect(blockingFindings(report, [], TODAY)).toEqual([]);
    expect(() => {
      assertNoBlockingFindings(report, [], TODAY);
    }).not.toThrow();
  });

  it('fails closed on a report that is not a Grype result', async () => {
    const { assertNoBlockingFindings } = await helper();

    for (const report of [null, {}, { matches: 'none' }, 'matches', []]) {
      expect(() => {
        assertNoBlockingFindings(report, [], TODAY);
      }, JSON.stringify(report)).toThrow();
    }
  });
});

describe('image-scan-findings.ts: waivers only from the audited waiver table (dependencies.md:212)', () => {
  it('a waiver naming the advisory and the package, unexpired, waives the finding', async () => {
    const { assertNoBlockingFindings, blockingFindings, parseWaivers } = await helper();
    const waivers = parseWaivers(waiverDoc([LODASH_WAIVER_ROW]));
    const report = grypeReport([LODASH_HIGH]);

    expect(blockingFindings(report, waivers, '2027-01-30')).toEqual([]);
    expect(() => {
      assertNoBlockingFindings(report, waivers, '2027-01-30');
    }).not.toThrow();
  });

  it('an expired waiver no longer waives: the advisory is re-evaluated', async () => {
    const { blockingFindings, parseWaivers } = await helper();
    const waivers = parseWaivers(waiverDoc([LODASH_WAIVER_ROW]));

    expect(blockingFindings(grypeReport([LODASH_HIGH]), waivers, '2027-02-01')).toEqual([
      expect.objectContaining({ package: 'lodash', advisory: 'GHSA-35jh-r3h4-6jhm' }),
    ]);
  });

  it('a waiver without an expiry date is not accepted', async () => {
    const { blockingFindings, parseWaivers } = await helper();
    const waivers = parseWaivers(
      waiverDoc([
        '| GHSA-35jh-r3h4-6jhm (high) | `lodash` | No expiry. | `@owner` | none | `046` |',
      ]),
    );

    expect(blockingFindings(grypeReport([LODASH_HIGH]), waivers, TODAY)).toHaveLength(1);
  });

  it('a waiver of another advisory, or of the same advisory in another package, does not waive', async () => {
    const { blockingFindings, parseWaivers } = await helper();
    const otherAdvisory = parseWaivers(
      waiverDoc([
        '| GHSA-29mw-wpgm-hmr9 (moderate) | `lodash` | Another advisory. | `@owner` | 2027-01-31 | `046` |',
      ]),
    );
    const otherPackage = parseWaivers(
      waiverDoc([
        '| GHSA-35jh-r3h4-6jhm (high) | `lodash-es` | Another package. | `@owner` | 2027-01-31 | `046` |',
      ]),
    );

    expect(blockingFindings(grypeReport([LODASH_HIGH]), otherAdvisory, TODAY)).toHaveLength(1);
    expect(blockingFindings(grypeReport([LODASH_HIGH]), otherPackage, TODAY)).toHaveLength(1);
  });

  it('parses the real waivers table, and only it: the update table above it holds no waiver', async () => {
    const { parseWaivers } = await helper();
    const waivers = parseWaivers(read(DEPENDENCIES_PATH));

    expect(waivers).toContainEqual(
      expect.objectContaining({ advisory: 'GHSA-fc5q-39xc-vjpf', expiry: '2027-02-18' }),
    );
    expect(waivers.find((w) => w.advisory === 'GHSA-fc5q-39xc-vjpf')?.packages).toContain(
      'picomatch',
    );
    const advisories = waivers.map((w) => w.advisory);
    // Advisories of the dependency-update table, which are fixed, not waived.
    for (const fixed of ['GHSA-965c-763c-88jm', 'GHSA-mrhx-c7xc-m3w5', 'GHSA-vq4v-j7r6-jq4m']) {
      expect(advisories).not.toContain(fixed);
    }
  });

  it('applies the real table: picomatch is waived until 2027-02-18, better-auth is not', async () => {
    const { blockingFindings, parseWaivers } = await helper();
    const waivers = parseWaivers(read(DEPENDENCIES_PATH));
    const picomatch = match({
      id: 'GHSA-fc5q-39xc-vjpf',
      severity: 'High',
      state: 'fixed',
      versions: ['4.0.8'],
      name: 'picomatch',
      version: '4.0.7',
    });
    const betterAuth = match({
      id: 'GHSA-965c-763c-88jm',
      severity: 'Critical',
      state: 'fixed',
      versions: ['1.7.7'],
      name: 'better-auth',
      version: '1.7.6',
    });

    expect(blockingFindings(grypeReport([picomatch, betterAuth]), waivers, '2026-12-06')).toEqual([
      expect.objectContaining({ package: 'better-auth', advisory: 'GHSA-965c-763c-88jm' }),
    ]);
    expect(blockingFindings(grypeReport([picomatch]), waivers, '2027-02-19')).toEqual([
      expect.objectContaining({ package: 'picomatch', advisory: 'GHSA-fc5q-39xc-vjpf' }),
    ]);
  });

  it('readWaivers reads the audited table of docs/security/dependencies.md', async () => {
    const { parseWaivers, readWaivers } = await helper();

    expect(readWaivers()).toEqual(parseWaivers(read(DEPENDENCIES_PATH)));
  });
});

describe('image-scan-findings.ts: Go advisories and Go module paths in the waivers table (046 Q105)', () => {
  // Grype reports the Cerbos sidecar's Go findings with Go vulnerability ids, on
  // the Go module path (`golang.org/x/net`) or on `stdlib`.
  const X_NET_HIGH = match({
    id: 'GO-2026-7051',
    severity: 'High',
    state: 'fixed',
    versions: ['0.64.0'],
    name: 'golang.org/x/net',
    version: 'v0.63.0',
  });
  const STDLIB_HIGH = match({
    id: 'GO-2026-7037',
    severity: 'High',
    state: 'fixed',
    versions: ['1.25.9'],
    name: 'stdlib',
    version: 'go1.25.8',
  });
  const X_NET_WAIVER_ROW =
    '| GO-2026-7051 (high, Cerbos sidecar) | `golang.org/x/net` v0.63.0 | A fixture waiver. | `@owner` | 2027-01-31 | `046` |';
  const STDLIB_WAIVER_ROW =
    '| GO-2026-7037 (high, Cerbos sidecar) | `stdlib` go1.25.8 | A fixture waiver. | `@owner` | 2027-01-31 | `046` |';

  it('parses a Go advisory id and a Go module path: GO-2026-7051 on golang.org/x/net', async () => {
    const { parseWaivers } = await helper();

    expect(parseWaivers(waiverDoc([X_NET_WAIVER_ROW]))).toEqual([
      { advisory: 'GO-2026-7051', packages: ['golang.org/x/net'], expiry: '2027-01-31' },
    ]);
  });

  it('the golang.org/x/net waiver waives its Grype finding before the expiry, and not after it', async () => {
    const { assertNoBlockingFindings, blockingFindings, parseWaivers } = await helper();
    const waivers = parseWaivers(waiverDoc([X_NET_WAIVER_ROW]));
    const report = grypeReport([X_NET_HIGH]);

    expect(blockingFindings(report, waivers, '2027-01-31')).toEqual([]);
    expect(() => {
      assertNoBlockingFindings(report, waivers, '2027-01-31');
    }).not.toThrow();
    expect(blockingFindings(report, waivers, '2027-02-01')).toEqual([
      expect.objectContaining({ package: 'golang.org/x/net', advisory: 'GO-2026-7051' }),
    ]);
  });

  it('parses GO-2026-7037 on stdlib', async () => {
    const { parseWaivers } = await helper();

    expect(parseWaivers(waiverDoc([STDLIB_WAIVER_ROW]))).toEqual([
      { advisory: 'GO-2026-7037', packages: ['stdlib'], expiry: '2027-01-31' },
    ]);
  });

  it('the stdlib waiver waives its Grype finding before the expiry, and not after it', async () => {
    const { blockingFindings, parseWaivers } = await helper();
    const waivers = parseWaivers(waiverDoc([STDLIB_WAIVER_ROW]));
    const report = grypeReport([STDLIB_HIGH]);

    expect(blockingFindings(report, waivers, '2027-01-31')).toEqual([]);
    expect(blockingFindings(report, waivers, '2027-02-01')).toEqual([
      expect.objectContaining({ package: 'stdlib', advisory: 'GO-2026-7037' }),
    ]);
  });

  it('a Go waiver waives only its own advisory on its own package', async () => {
    const { blockingFindings, parseWaivers } = await helper();
    const waivers = parseWaivers(waiverDoc([X_NET_WAIVER_ROW]));

    expect(blockingFindings(grypeReport([X_NET_HIGH, STDLIB_HIGH]), waivers, TODAY)).toEqual([
      expect.objectContaining({ package: 'stdlib', advisory: 'GO-2026-7037' }),
    ]);
  });

  it('still refuses a backticked path as a package name', async () => {
    const { parseWaivers } = await helper();

    for (const path of ['/usr/lib/x', './foo', '../foo']) {
      const row = `| GO-2026-7051 (high) | \`${path}\` | A path. | \`@owner\` | 2027-01-31 | \`046\` |`;
      expect(parseWaivers(waiverDoc([row])), path).toEqual([]);
    }
  });

  it('still refuses a backticked span with spaces as a package name', async () => {
    const { parseWaivers } = await helper();

    for (const span of ['golang.org/x/net v0.63.0', 'lodash es']) {
      const row = `| GO-2026-7051 (high) | \`${span}\` | Spaces. | \`@owner\` | 2027-01-31 | \`046\` |`;
      expect(parseWaivers(waiverDoc([row])), span).toEqual([]);
    }
  });

  it('still refuses an advisory id with no number, junk, and a GO id not shaped GO-YYYY-N+', async () => {
    const { parseWaivers } = await helper();

    for (const advisory of [
      'GO-2026-',
      'GO-',
      'GO-2026',
      'CVE-2026-',
      'GHSA-',
      'pending',
      'none yet',
      'GO-26-1',
    ]) {
      const row = `| ${advisory} (high) | \`stdlib\` | Junk. | \`@owner\` | 2027-01-31 | \`046\` |`;
      expect(parseWaivers(waiverDoc([row])), advisory).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// The script, run offline.
// ---------------------------------------------------------------------------

describe('image-scan.sh: A fixable high vulnerability fails the image job (046 task 2.6, design D7)', () => {
  it(
    "WHEN an image's SBOM lists a package with a fixable high vulnerability and no audited waiver THEN the script fails and names the package and the advisory",
    async () => {
      const ws = workspace({ grypeCached: true });
      const api = sbom(ws, 'api', 'clean');
      const sidecar = sbom(ws, 'sidecar', 'fixable-high');

      const run = await runScript(ws, [api, sidecar], { GITHUB_ACTIONS: 'true' });

      expect(run.code, run.output).not.toBe(0);
      expect(run.code, run.output).not.toBe(SKIP_EXIT_CODE);
      expect(namingLine(run.output, 'lodash', 'GHSA-35jh-r3h4-6jhm'), run.output).toBeDefined();
      expectNoSecret(run.output);
    },
    BEHAVIOUR_TIMEOUT,
  );

  it(
    'scans every SBOM it is given, both images, and passes when nothing blocks, with no download once Grype is cached',
    async () => {
      const ws = workspace({ grypeCached: true });
      const api = sbom(ws, 'api', 'clean');
      const sidecar = sbom(ws, 'sidecar', 'clean');

      const run = await runScript(ws, [api, sidecar], { GITHUB_ACTIONS: 'true' });

      expect(run.code, run.output).toBe(0);
      for (const name of ['api.spdx.json', 'sidecar.spdx.json']) {
        expect(
          run.grypeCalls.some((call) => call.includes(name)),
          `Grype scans ${name}: ${run.grypeCalls.join(' | ')}`,
        ).toBe(true);
      }
      // The database is Grype's own update from grype.anchore.io (D7), not a download here.
      expect(run.curlCalls).toEqual([]);
      expectNoSecret(run.output);
    },
    BEHAVIOUR_TIMEOUT,
  );

  it(
    'fails closed with no SBOM to scan',
    async () => {
      const ws = workspace({ grypeCached: true });

      const run = await runScript(ws, [], { GITHUB_ACTIONS: 'true' });

      expect(run.code, run.output).not.toBe(0);
      expect(run.code, run.output).not.toBe(SKIP_EXIT_CODE);
      expect(run.output).not.toMatch(/\bSKIP\b/);
    },
    BEHAVIOUR_TIMEOUT,
  );

  it(
    'fails, with no SKIP, when an SBOM it is given does not exist',
    async () => {
      const ws = workspace({ grypeCached: true });
      const api = sbom(ws, 'api', 'clean');

      const run = await runScript(ws, [api, join(ws.sboms, 'missing.spdx.json')], {
        GITHUB_ACTIONS: 'true',
      });

      expect(run.code, run.output).not.toBe(0);
      expect(run.code, run.output).not.toBe(SKIP_EXIT_CODE);
      expect(run.output).not.toMatch(/\bSKIP\b/);
    },
    BEHAVIOUR_TIMEOUT,
  );
});

describe('image-scan.sh: fails, with no SKIP, in CI when it cannot run (N14)', () => {
  it(
    'in CI, a Grype that cannot be downloaded fails the job with no SKIP',
    async () => {
      const ws = workspace({ grypeCached: false });
      const api = sbom(ws, 'api', 'clean');

      const run = await runScript(ws, [api], { GITHUB_ACTIONS: 'true' });

      expect(run.curlCalls.join('\n'), 'the script tried to download Grype').toContain(
        'anchore/grype/releases/download',
      );
      expect(run.code, run.output).not.toBe(0);
      expect(run.code, run.output).not.toBe(SKIP_EXIT_CODE);
      expect(run.output).not.toMatch(/\bSKIP\b/);
    },
    BEHAVIOUR_TIMEOUT,
  );

  it(
    'locally, a Grype that cannot be downloaded never passes silently',
    async () => {
      const ws = workspace({ grypeCached: false });
      const api = sbom(ws, 'api', 'clean');

      const run = await runScript(ws, [api], {});

      expect(run.curlCalls).not.toEqual([]);
      expect(run.code, run.output).not.toBe(0);
    },
    BEHAVIOUR_TIMEOUT,
  );

  it(
    'in CI, a Grype that cannot load its vulnerability database fails the job with no SKIP',
    async () => {
      const ws = workspace({ grypeCached: true });
      const api = sbom(ws, 'api', 'clean');

      const run = await runScript(ws, [api], { GITHUB_ACTIONS: 'true', FAKE_GRYPE_DB_FAILS: '1' });

      expect(run.grypeCalls, 'the script ran Grype').not.toEqual([]);
      expect(run.code, run.output).not.toBe(0);
      expect(run.code, run.output).not.toBe(SKIP_EXIT_CODE);
      expect(run.output).not.toMatch(/\bSKIP\b/);
    },
    BEHAVIOUR_TIMEOUT,
  );
});

// ---------------------------------------------------------------------------
// The script, read as text.
// ---------------------------------------------------------------------------

describe('image-scan.sh: the shape of a pinned-tool script (046 design D7)', () => {
  it('runs with set -euo pipefail, sources lib.sh, never traces its commands and never lets a failure pass', () => {
    expect(checkShape(script())).toEqual([]);
  });

  it('prints no secret or connection string', () => {
    expect(checkNothingSecretPrinted(script())).toEqual([]);
  });
});

describe('image-scan.sh: Grype 0.122.1 from its checksum-verified release binary (task 1.2)', () => {
  it('pins the Grype version and every archive SHA-256 of dependencies.md, in the script or lib.sh', () => {
    expect(grypeVersion()).toBe('0.122.1');
    expect(checkGrypePin(script(), read(LIB_PATH))).toEqual([]);
  });

  it('verifies each download with verify_sha256 before it is unpacked, over TLS that is never relaxed', () => {
    expect(checkVerifiedBeforeUnpack(script())).toEqual([]);
  });
});

describe('image-scan.sh: the database, the decision and the waivers', () => {
  it('gets its database from grype.anchore.io: no other host, the update and its age check never turned off', () => {
    expect(checkDatabaseSource(script())).toEqual([]);
  });

  it('writes each scan as JSON and lets the helper decide, with no grype --fail-on', () => {
    expect(checkScanDecision(script())).toEqual([]);
  });

  it('reads waivers only from the audited table: no Grype configuration, ignore file or filter', () => {
    expect(checkWaiversOnlyFromTable(script())).toEqual([]);
  });

  it('the repository tracks no Grype configuration or ignore file', () => {
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);

    expect(
      tracked.filter((path) => /(?:^|\/)(?:\.?grype\.ya?ml|\.grype\/|\.grypeignore$)/.test(path)),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Self-tests: each check accepts the D7 shape and rejects its violation.
// ---------------------------------------------------------------------------

const D7_SCRIPT = `#!/usr/bin/env bash
# The D7 image-scan shape, for the self-tests.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./lib.sh
source "$SCRIPT_DIR/lib.sh"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

cannot_run() {
  if [ "\${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "ERROR: image-scan: $*" >&2
    exit 1
  fi
  skip "image-scan: $*"
}

[ "$#" -ge 1 ] || { echo "usage: image-scan.sh <sbom.spdx.json>..." >&2; exit 2; }

VERSION="0.122.1"
OS="$(host_os)"
ARCH="$(host_arch)"
case "$OS-$ARCH" in
  linux-amd64) SHA256="${grypeSha('linux_amd64')}" ;;
  linux-arm64) SHA256="${grypeSha('linux_arm64')}" ;;
  darwin-amd64) SHA256="${grypeSha('darwin_amd64')}" ;;
  darwin-arm64) SHA256="${grypeSha('darwin_arm64')}" ;;
  *) cannot_run "unsupported platform $OS-$ARCH" ;;
esac

BIN_DIR="$CI_TOOLS_CACHE/grype/$VERSION"
BIN="$BIN_DIR/grype"
if [ ! -x "$BIN" ]; then
  mkdir -p "$BIN_DIR"
  TMP="$(mktemp -d)"
  ARCHIVE="$TMP/grype.tar.gz"
  if ! curl -fsSL --proto '=https' --tlsv1.2 -o "$ARCHIVE" \\
    "https://github.com/anchore/grype/releases/download/v\${VERSION}/grype_\${VERSION}_\${OS}_\${ARCH}.tar.gz"; then
    rm -rf "$TMP"
    cannot_run "grype v$VERSION could not be downloaded (network unavailable)"
  fi
  verify_sha256 "$ARCHIVE" "$SHA256"
  tar -xzf "$ARCHIVE" -C "$BIN_DIR" grype
  chmod +x "$BIN"
  rm -rf "$TMP"
fi

RESULTS="$(mktemp -d)"
trap 'rm -rf "$RESULTS"' EXIT
i=0
for sbom in "$@"; do
  [ -f "$sbom" ] || { echo "ERROR: image-scan: $sbom is not a file" >&2; exit 1; }
  i=$((i + 1))
  echo "image-scan: scanning $sbom"
  "$BIN" "sbom:$sbom" -o json --file "$RESULTS/$i.json"
done
pnpm exec tsx scripts/ci/image-scan-findings.ts "$RESULTS"/*.json
`;

function scriptWith(from: string, to: string): string {
  expect(D7_SCRIPT).toContain(from);
  return D7_SCRIPT.replace(from, to);
}

const SCAN_LINE = '"$BIN" "sbom:$sbom" -o json --file "$RESULTS/$i.json"';

describe('the checks, on an inline script', () => {
  it('accept the D7 shape', () => {
    expect(checkShape(D7_SCRIPT)).toEqual([]);
    expect(checkNothingSecretPrinted(D7_SCRIPT)).toEqual([]);
    expect(checkGrypePin(D7_SCRIPT, '')).toEqual([]);
    expect(checkVerifiedBeforeUnpack(D7_SCRIPT)).toEqual([]);
    expect(checkDatabaseSource(D7_SCRIPT)).toEqual([]);
    expect(checkScanDecision(D7_SCRIPT)).toEqual([]);
    expect(checkWaiversOnlyFromTable(D7_SCRIPT)).toEqual([]);
  });

  it('find the Grype calls through the variable holding the binary', () => {
    expect(grypeVariables(D7_SCRIPT)).toEqual(['BIN']);
    expect(grypeCalls(D7_SCRIPT)).toEqual([`  ${SCAN_LINE}`]);
  });

  it('shape: no pipefail, no lib.sh, set -x, set +e or || true', () => {
    expect(checkShape(scriptWith('set -euo pipefail', 'set -eu'))).not.toEqual([]);
    expect(checkShape(scriptWith('source "$SCRIPT_DIR/lib.sh"', ''))).not.toEqual([]);
    expect(checkShape(scriptWith('set -euo pipefail', 'set -euxo pipefail'))).not.toEqual([]);
    expect(checkShape(scriptWith('i=0', 'i=0\nset +e'))).not.toEqual([]);
    expect(checkShape(scriptWith(SCAN_LINE, `${SCAN_LINE} || true`))).not.toEqual([]);
  });

  it('printing: a token, a database URL or the environment', () => {
    expect(
      checkNothingSecretPrinted(scriptWith('i=0', 'i=0\necho "token: $GITHUB_TOKEN"')),
    ).not.toEqual([]);
    expect(
      checkNothingSecretPrinted(scriptWith('i=0', 'i=0\nprintf "%s" "${DATABASE_URL}"')),
    ).not.toEqual([]);
    expect(checkNothingSecretPrinted(scriptWith('i=0', 'i=0\nenv | sort'))).not.toEqual([]);
  });

  it('pin: another version, a missing checksum, a checksum only in lib.sh, a foreign checksum, another source', () => {
    expect(checkGrypePin(scriptWith('VERSION="0.122.1"', 'VERSION="0.122.0"'), '')).not.toEqual([]);
    const sha = grypeSha('darwin_arm64');
    const withoutSha = scriptWith(`SHA256="${sha}"`, 'SHA256="$GRYPE_SHA256_DARWIN_ARM64"');
    expect(checkGrypePin(withoutSha, '')).not.toEqual([]);
    expect(checkGrypePin(withoutSha, `GRYPE_SHA256_DARWIN_ARM64="${sha}"`)).toEqual([]);
    expect(checkGrypePin(scriptWith(sha, 'a'.repeat(64)), `x="${sha}"`)).not.toEqual([]);
    expect(
      checkGrypePin(
        scriptWith(
          'https://github.com/anchore/grype/releases/download/v',
          'https://example.com/g/v',
        ),
        '',
      ),
    ).not.toEqual([]);
  });

  it('download: curl -k, no -o file, no verify_sha256, unpacked before the check', () => {
    expect(checkVerifiedBeforeUnpack(scriptWith('curl -fsSL', 'curl -fsSLk'))).not.toEqual([]);
    expect(checkVerifiedBeforeUnpack(scriptWith('-o "$ARCHIVE" \\\n', '\\\n'))).not.toEqual([]);
    expect(
      checkVerifiedBeforeUnpack(scriptWith('  verify_sha256 "$ARCHIVE" "$SHA256"\n', '')),
    ).not.toEqual([]);
    expect(
      checkVerifiedBeforeUnpack(
        scriptWith(
          '  verify_sha256 "$ARCHIVE" "$SHA256"\n  tar -xzf "$ARCHIVE" -C "$BIN_DIR" grype\n',
          '  tar -xzf "$ARCHIVE" -C "$BIN_DIR" grype\n  verify_sha256 "$ARCHIVE" "$SHA256"\n',
        ),
      ),
    ).not.toEqual([]);
  });

  it('database: another host, the update off without an import, the age check off', () => {
    expect(
      checkDatabaseSource(
        scriptWith('i=0', 'i=0\nexport GRYPE_DB_UPDATE_URL=https://mirror.example/db'),
      ),
    ).not.toEqual([]);
    expect(
      checkDatabaseSource(scriptWith('i=0', 'i=0\nexport GRYPE_DB_AUTO_UPDATE=false')),
    ).not.toEqual([]);
    expect(
      checkDatabaseSource(
        scriptWith('i=0', 'i=0\nexport GRYPE_DB_AUTO_UPDATE=false\n"$BIN" db import "$DB_ARCHIVE"'),
      ),
    ).toEqual([]);
    expect(
      checkDatabaseSource(scriptWith('i=0', 'i=0\nexport GRYPE_DB_VALIDATE_AGE=false')),
    ).not.toEqual([]);
    expect(
      checkDatabaseSource(
        scriptWith('i=0', 'i=0\nexport GRYPE_DB_UPDATE_URL=https://grype.anchore.io/databases'),
      ),
    ).toEqual([]);
  });

  it('decision: table output, grype --fail-on, no helper', () => {
    expect(checkScanDecision(scriptWith(' -o json ', ' -o table '))).not.toEqual([]);
    expect(
      checkScanDecision(scriptWith(' -o json ', ' -o json --only-fixed --fail-on high ')),
    ).not.toEqual([]);
    expect(
      checkScanDecision(scriptWith('pnpm exec tsx scripts/ci/image-scan-findings.ts', 'cat')),
    ).not.toEqual([]);
    expect(
      checkScanDecision(scriptWith(' -o json --file "$RESULTS/$i.json"', ' -o json=x.json')),
    ).toEqual([]);
  });

  it('waivers: a Grype config, an ignore file, a state or path filter', () => {
    expect(
      checkWaiversOnlyFromTable(scriptWith(' -o json ', ' -c "$REPO_ROOT/scan.yaml" -o json ')),
    ).not.toEqual([]);
    expect(
      checkWaiversOnlyFromTable(scriptWith('i=0', 'i=0\nexport GRYPE_CONFIG=.grype.yaml')),
    ).not.toEqual([]);
    expect(
      checkWaiversOnlyFromTable(scriptWith(' -o json ', ' --ignore-states fixed -o json ')),
    ).not.toEqual([]);
    expect(
      checkWaiversOnlyFromTable(
        scriptWith(' -o json ', " --exclude './app/node_modules/**' -o json "),
      ),
    ).not.toEqual([]);
  });
});

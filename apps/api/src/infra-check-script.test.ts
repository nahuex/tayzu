/**
 * `046` task 1.4 (design D2; Resolved decisions Q22, Q24, Q30 and N15):
 * `scripts/ci/infra-check.sh`, the static IaC checks the `infra` job of `ci.yml`
 * and `scripts/ci/local.sh` run. It downloads binaries and runs Docker, so, like
 * `dast-script.test.ts` and `e2e-script.test.ts`, the script is read as text; the
 * task's own Verify runs it on the scaffold.
 *
 * ## Contract (red phase: the script does not exist yet)
 *
 * - `set -euo pipefail` and `source "$SCRIPT_DIR/lib.sh"`, like `gitleaks.sh`.
 * - The pins of task 1.2 recorded in `docs/security/dependencies.md`
 *   ("Infrastructure and CI tools (`046`)"): OpenTofu `1.13.9`, TFLint `0.66.0` and
 *   `tflint-ruleset-azurerm` `0.33.0`. Every SHA-256 of the "Release archive
 *   checksums" table for those three tools is in the script, and no other SHA-256
 *   is. Each `curl -o <file>` download is checked with `verify_sha256 <file>`
 *   (`lib.sh`) before any `tar` or `unzip` of that file. No `curl -k` or
 *   `--insecure`, and nothing piped into a shell.
 * - Checkov runs from the image of the `checkov` stage of
 *   `scripts/ci/Dockerfile.images`, read with `pinned_image checkov` (the helper of
 *   `e2e.sh`, which reads that file) or written as that exact digest reference;
 *   never by tag, never `pip install checkov`.
 * - OpenTofu (`tofu`, or a variable or path naming it): `fmt -check -recursive`
 *   (every `fmt` has `-check`, so nothing is rewritten), `init -backend=false`
 *   (every `init`; no backend, no cloud login), then `validate`.
 * - TFLint runs with the `azurerm` ruleset from `TFLINT_PLUGIN_DIR`, which the
 *   script sets and exports; `--init` (a plugin download) appears nowhere.
 * - Checkov runs over `infra` (`-d`/`--directory`) with
 *   `--external-checks-dir …infra/__fixtures__/checkov` and `--var-file`, inside a
 *   `for` loop over `infra/environments/*.tfvars.json`, so once per environment
 *   variables file, with its built-in checks (no `--check`/`-c` restricting them).
 * - Nothing passes silently: no `|| true`, `|| :`, `set +e`, `--soft-fail`,
 *   `--skip-check`, `--skip-framework` or TFLint `--force`.
 *
 * ## `049` task 2.8 (design D4, Q21): the one policy that reads the switch off
 *
 * `TAYZU_APP_006` can only be graded with `workload_secrets_ready` off, so per
 * environment it runs alone (`--check TAYZU_APP_006`) over a temporary copy of the
 * variables file with the switch off, and every other check (`--skip-check
 * TAYZU_APP_006`) over the committed file. Those two options may name no other id.
 *
 * These cases run the script itself in a temporary repository holding a copy of
 * `infra/` and of the script's own files. No seam is assumed: the script finds its root
 * from its own path, and reuses the `tofu` and `tflint` it finds in `CI_TOOLS_CACHE`,
 * which are stubs here, as `pnpm` is on PATH. `docker` is a stub that records each
 * Checkov run, or the real one (the pinned image, as in every `infra-*.test.ts`).
 */
import { execFile } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT_PATH = join(repoRoot, 'scripts', 'ci', 'infra-check.sh');
const IMAGES_PATH = join(repoRoot, 'scripts', 'ci', 'Dockerfile.images');
const DEPENDENCIES_PATH = join(repoRoot, 'docs', 'security', 'dependencies.md');

/** Reads a file, so a missing one fails each case with its own path. */
function read(path: string): string {
  return readFileSync(path, 'utf8');
}

function script(): string {
  return read(SCRIPT_PATH);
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
// The pins of task 1.2.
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

/** The version a tool row of the main table pins. */
function pinnedVersion(tool: string): string {
  const row = tableRows(toolsSection()).find(([name]) => name === tool);
  const version = /^\d+\.\d+\.\d+/.exec(row?.[1] ?? '')?.[0];
  if (version === undefined) throw new Error(`dependencies.md pins no version for ${tool}`);
  return version;
}

/** The release archives of OpenTofu, TFLint and the azurerm ruleset, with their SHA-256. */
function archiveChecksums(): { archive: string; sha256: string }[] {
  const section = toolsSection();
  const start = section.indexOf('### Release archive checksums');
  if (start === -1) throw new Error('dependencies.md has no "Release archive checksums" table');
  const end = section.indexOf('\n### ', start + 1);
  return tableRows(section.slice(start, end === -1 ? undefined : end))
    .map(([archive, sha256]) => ({ archive, sha256 }))
    .filter(
      ({ archive, sha256 }) =>
        /^(?:tofu_|tflint_|tflint-ruleset-azurerm_)/.test(archive) && /^[0-9a-f]{64}$/.test(sha256),
    );
}

function checkovImage(): string {
  const image = /^FROM\s+(\S+)\s+AS\s+checkov\s*$/m.exec(read(IMAGES_PATH))?.[1];
  if (image === undefined) throw new Error('Dockerfile.images has no checkov stage');
  return image;
}

// ---------------------------------------------------------------------------
// Commands.
// ---------------------------------------------------------------------------

/**
 * A call of a tool binary: its bare name, a path ending in it, or a variable named
 * after it (`$TOFU`, `"${TFLINT_BIN}"`), but never `$TFLINT_PLUGIN_DIR`.
 */
function toolCall(name: string): string {
  const upper = name.toUpperCase();
  return String.raw`(?:^|[\s;&|(])(?:"?\$\{?[A-Z_]*${upper}(?:_BIN|_CMD|_EXE|_PATH)?\}?"?|"?[^\s"]*/${name}"?|${name})(?=\s)`;
}

const TOFU = toolCall('tofu');
const TFLINT = toolCall('tflint');
const TOFU_GLOBAL_OPTIONS = String.raw`(?:\s+-chdir=\S+)*`;

function tofuLines(subcommand: string): { index: number; line: string }[] {
  const pattern = new RegExp(`${TOFU}${TOFU_GLOBAL_OPTIONS}\\s+${subcommand}\\b`);
  return codeLines(script())
    .map((line, index) => ({ index, line }))
    .filter(({ line }) => pattern.test(line));
}

/** The name of the variable assigned from `pinned_image checkov`, if any. */
function checkovImageVariable(): string | undefined {
  return /^\s*(?:readonly\s+|local\s+)?([A-Za-z_][A-Za-z0-9_]*)="?\$\(pinned_image\s+checkov\)"?\s*$/m.exec(
    script(),
  )?.[1];
}

/** The lines that run the pinned Checkov image with `docker run`. */
function checkovRuns(): string[] {
  const variable = checkovImageVariable();
  const image = checkovImage();
  return codeLines(script()).filter(
    (line) =>
      /\bdocker\s+run\b/.test(line) &&
      (line.includes(image) ||
        (variable !== undefined &&
          new RegExp(String.raw`\$\{?${variable}\}?(?![A-Za-z0-9_])`).test(line))),
  );
}

/** The body of a top-level shell function `name() { … }`, up to its closing `}`. */
function shellFunction(text: string, name: string): string | undefined {
  const match = new RegExp(
    String.raw`(?:^|\n)(?:function\s+)?${escapeRegExp(name)}\s*\(\)\s*\{`,
  ).exec(text);
  if (match === null) return undefined;
  const end = text.indexOf('\n}', match.index + 1);
  return text.slice(match.index, end === -1 ? undefined : end);
}

/** The `for <var> in …infra/environments/*.tfvars.json` loop: its variable and body. */
function environmentLoop(): { variable: string; body: string } | undefined {
  const lines = codeLines(script());
  const start = lines.findIndex((line) =>
    /^\s*for\s+[A-Za-z_]\w*\s+in\s+[^;]*infra\/environments\/"?\*\.tfvars\.json/.test(line),
  );
  if (start === -1) return undefined;
  const variable = /^\s*for\s+([A-Za-z_]\w*)\s+in\b/.exec(lines[start] ?? '')?.[1] ?? '';
  let depth = 0;
  const body: string[] = [];
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    body.push(line);
    depth += (line.match(/(?:^|[\s;])do(?=\s|$)/g) ?? []).length;
    depth -= (line.match(/(?:^|[\s;])done(?=\s|;|$)/g) ?? []).length;
    if (depth <= 0 && i > start) break;
  }
  return { variable, body: body.join('\n') };
}

/** The loop body plus the bodies of the script's functions it calls. */
function loopBodyWithCalls(body: string): string {
  const text = script();
  const called = [...body.matchAll(/(?:^|[\s;&|])([A-Za-z_][A-Za-z0-9_]*)(?=\s|$)/gm)]
    .map((match) => match[1] ?? '')
    .map((name) => shellFunction(text, name))
    .filter((fn): fn is string => fn !== undefined);
  return [body, ...called].join('\n');
}

/** 049 Q21: the policy that only a variables file with the switch off can prove. */
const SWITCH_POLICY = 'TAYZU_APP_006';
const SWITCH = 'workload_secrets_ready';

/** Every operand of `option` in the script, a variable resolved to its assigned value. */
function selectedIds(option: '--check' | '--skip-check'): string[] {
  const text = script();
  const operands = codeLines(text).flatMap((line) =>
    [
      ...line.matchAll(new RegExp(String.raw`(?<=^|[\s"'(])${option}(?:[= ]|["']\s+)(\S+)`, 'g')),
    ].map((match) => (match[1] ?? '').replace(/["')]/g, '')),
  );
  return operands.map((operand) => {
    const variable = /^\$\{?([A-Za-z_]\w*)\}?$/.exec(operand)?.[1];
    if (variable === undefined) return operand;
    const assigned = new RegExp(
      String.raw`^\s*(?:readonly\s+|local\s+)?${variable}=["']?([\w,]+)["']?\s*$`,
      'm',
    ).exec(text)?.[1];
    return assigned ?? operand;
  });
}

// ---------------------------------------------------------------------------
// The tests.
// ---------------------------------------------------------------------------

describe('infra-check.sh: the shape of a pinned-tool script (046 task 1.4, design D2)', () => {
  it('runs with set -euo pipefail and sources lib.sh, like gitleaks.sh', () => {
    const text = script();

    expect(text).toMatch(/^#!\/usr\/bin\/env bash$/m);
    expect(text).toMatch(/^set -euo pipefail$/m);
    expect(text).toMatch(/^source "\$SCRIPT_DIR\/lib\.sh"$/m);
  });
});

describe('infra-check.sh: binaries verified by SHA-256 (task 1.2 pins, N15)', () => {
  it('pins the versions of dependencies.md: OpenTofu, TFLint and tflint-ruleset-azurerm', () => {
    const text = script();

    for (const tool of ['OpenTofu', 'TFLint', 'tflint-ruleset-azurerm']) {
      const version = pinnedVersion(tool);
      expect(text, `${tool} ${version}`).toMatch(
        new RegExp(`(?<![0-9.])${escapeRegExp(version)}(?![0-9])`),
      );
    }
  });

  it('holds every SHA-256 of the release archive table for the three tools, and no other', () => {
    const text = script();
    const checksums = archiveChecksums();
    expect(checksums, 'dependencies.md lists the tofu, tflint and ruleset archives').toHaveLength(
      12,
    );

    for (const { archive, sha256 } of checksums) {
      expect(text, `the SHA-256 of ${archive}`).toContain(sha256);
    }
    const known = new Set([
      ...checksums.map((c) => c.sha256),
      /@sha256:([0-9a-f]{64})/.exec(checkovImage())?.[1] ?? '',
    ]);
    const written = codeLines(text).flatMap((line) => line.match(/\b[0-9a-f]{64}\b/g) ?? []);
    expect(written.filter((sha) => !known.has(sha))).toEqual([]);
  });

  it('verifies each download with verify_sha256 before it is unpacked, over TLS that is never relaxed', () => {
    const lines = codeLines(script());
    const downloads = lines
      .map((line, index) => ({ index, line }))
      .filter(({ line }) => /\bcurl\b/.test(line));
    expect(downloads, 'the script downloads the binaries with curl').not.toEqual([]);

    for (const { index, line } of downloads) {
      expect(line).not.toMatch(/\s(?:-k|--insecure)\b|\s-[A-Za-z]*k[A-Za-z]*\s/);
      expect(line, 'no download is piped into a shell').not.toMatch(/\|\s*(?:ba|z)?sh\b/);
      const output = /\s(?:-o|--output)\s+(\S+)/.exec(line)?.[1];
      expect(output, `${line.trim()} writes to a file with -o`).toBeDefined();
      const file = output ?? '';
      const verifyAt = lines.findIndex(
        (l, i) => i > index && /\bverify_sha256\b/.test(l) && l.includes(file),
      );
      expect(verifyAt, `verify_sha256 ${file} after the download`).toBeGreaterThan(index);
      const unpackAt = lines.findIndex(
        (l, i) => i > index && /\b(?:tar|unzip)\b/.test(l) && l.includes(file),
      );
      if (unpackAt !== -1)
        expect(unpackAt, `${file} is verified before it is unpacked`).toBeGreaterThan(verifyAt);
    }
  });
});

describe('infra-check.sh: Checkov from the image pinned by digest', () => {
  it('uses the checkov stage of Dockerfile.images, never a tag or pip', () => {
    const text = script();
    const image = checkovImage();
    expect(image).toMatch(/^bridgecrew\/checkov(?::[\w.-]+)?@sha256:[0-9a-f]{64}$/);

    const byHelper =
      checkovImageVariable() !== undefined &&
      /Dockerfile\.images/.test(shellFunction(text, 'pinned_image') ?? '');
    const literal = text.includes(image);
    expect(
      byHelper || literal,
      'pinned_image checkov (reading Dockerfile.images) or the digest',
    ).toBe(true);
    for (const line of codeLines(text)) {
      for (const ref of line.match(/bridgecrew\/checkov[^\s"']*/g) ?? []) expect(ref).toBe(image);
    }
    expect(codeLines(text).join('\n')).not.toMatch(/\bpip3?\s+install\b|\bpipx\b|\buvx?\s/);
    expect(checkovRuns(), 'a docker run of the pinned Checkov image').not.toEqual([]);
  });
});

describe('infra-check.sh: OpenTofu and TFLint', () => {
  it('runs tofu fmt -check -recursive, and never fmt without -check', () => {
    const fmt = tofuLines('fmt');

    expect(fmt, 'a tofu fmt line').not.toEqual([]);
    for (const { line } of fmt) expect(line).toMatch(/\s-check\b/);
    expect(fmt.some(({ line }) => /\s-recursive\b/.test(line))).toBe(true);
  });

  it('runs tofu init -backend=false, then tofu validate', () => {
    const init = tofuLines('init');
    const validate = tofuLines('validate');

    expect(init, 'a tofu init line').not.toEqual([]);
    for (const { line } of init) expect(line).toMatch(/\s-backend=false\b/);
    expect(validate, 'a tofu validate line').not.toEqual([]);
    expect(validate[0]?.index ?? -1).toBeGreaterThan(init[0]?.index ?? Number.MAX_SAFE_INTEGER);
    expect(codeLines(script()).join('\n'), 'no cloud login').not.toMatch(/\baz\s+login\b/);
  });

  it('runs TFLint with the ruleset from TFLINT_PLUGIN_DIR, never tflint --init', () => {
    const text = script();
    const lines = codeLines(text);

    expect(text).toMatch(/\bTFLINT_PLUGIN_DIR=/);
    expect(
      /^\s*export\s+TFLINT_PLUGIN_DIR\b/m.test(text) ||
        lines.some((line) => new RegExp(`\\bTFLINT_PLUGIN_DIR=\\S+${TFLINT}`).test(line)),
      'TFLINT_PLUGIN_DIR reaches tflint (exported, or set on its command line)',
    ).toBe(true);
    expect(text).toContain('tflint-ruleset-azurerm');
    const runs = lines.filter((line) => new RegExp(TFLINT).test(line) && !/--version\b/.test(line));
    expect(runs, 'a tflint run').not.toEqual([]);
    expect(lines.join('\n'), 'no plugin download').not.toMatch(/--init\b/);
  });
});

describe('infra-check.sh: Checkov once per environment variables file', () => {
  it('loops over infra/environments/*.tfvars.json and runs Checkov with each --var-file', () => {
    const loop = environmentLoop();
    expect(loop, 'a for loop over infra/environments/*.tfvars.json').toBeDefined();
    const variable = loop?.variable ?? '';
    const body = loop?.body ?? '';

    expect(body).toMatch(new RegExp(String.raw`\$\{?${variable}\b`));
    expect(loopBodyWithCalls(body)).toMatch(/--var-file\b/);
  });

  it('runs Checkov over infra with its built-in checks and --external-checks-dir infra/__fixtures__/checkov', () => {
    const runs = checkovRuns();
    expect(runs, 'a docker run of the pinned Checkov image').not.toEqual([]);

    for (const run of runs) {
      expect(run).toMatch(
        /--external-checks-dir[= ]"?[^\s"]*\binfra\/__fixtures__\/checkov\/?"?(?=\s|$)/,
      );
      expect(run).toMatch(/(?:\s-d|\s--directory)[= ]"?[^\s"]*\binfra\/?"?(?=\s|$)/);
      expect(run).toMatch(/--var-file\b/);
      // -c would run only the listed checks; --check may name the switch's policy alone.
      expect(run).not.toMatch(/\s-c[= ]/);
    }
    // 049 Q21: one scan runs only TAYZU_APP_006; no other check is ever singled out.
    expect(selectedIds('--check')).toEqual([SWITCH_POLICY]);
  });
});

describe('infra-check.sh: nothing passes silently', () => {
  it('no || true, set +e, --soft-fail, --skip-check, --skip-framework or tflint --force', () => {
    const code = codeLines(script()).join('\n');

    expect(code).not.toMatch(/\|\|\s*(?:true|:)(?=\s|;|$)/m);
    expect(code).not.toMatch(/\bset\s+\+e\b/);
    expect(code).not.toMatch(/--soft-fail\b/);
    // 049 Q21: the one id left out of a scan is the one that has a scan of its own.
    expect(selectedIds('--skip-check')).toEqual([SWITCH_POLICY]);
    expect(code).not.toMatch(/--skip-framework\b/);
    expect(code).not.toMatch(new RegExp(`${TFLINT}[^\\n]*--force\\b`));
  });
});

// ---------------------------------------------------------------------------
// 049 task 2.8: the script run in a temporary repository.
// ---------------------------------------------------------------------------

/** A real scan starts two containers, about 10 s each. */
const REAL_CHECKOV_TIMEOUT_MS = 180_000;
/** Q21: the inline, justified skips of `infra/`, per environment. */
const SKIPPED_CHECKS = 9;

/**
 * The `docker` stub: `info` succeeds, and each `run` appends one record to `runs.jsonl`:
 * the ids it selects or leaves out, and the variables file it reads, resolved through its
 * mounts. It fails as Checkov does when `TAYZU_APP_006` is selected with the switch on,
 * or when `FAILING_CHECK` is among the checks it would run.
 */
const DOCKER_STUB = String.raw`#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (args[0] !== 'run') process.exit(0);
const values = (...names) =>
  args.flatMap((arg, i) => {
    if (names.includes(arg)) return [args[i + 1]];
    const name = names.find((n) => n.startsWith('--') && arg.startsWith(n + '='));
    return name ? [arg.slice(name.length + 1)] : [];
  });
const ids = (...names) => values(...names).flatMap((v) => v.split(','));
const mounts = values('-v', '--volume')
  .map((v) => v.split(':'))
  .sort((a, b) => b[1].length - a[1].length);
const varFiles = values('--var-file').map((file) => {
  const mount = mounts.find(([, to]) => file === to || file.startsWith(to + '/'));
  if (!mount) throw new Error('docker stub: no mount holds ' + file);
  return mount[0] + file.slice(mount[1].length);
});
const only = ids('--check', '-c');
const without = ids('--skip-check');
const runs = (id) => (only.length === 0 || only.includes(id)) && !without.includes(id);
const content = readFileSync(varFiles[0], 'utf8');
const failed =
  (runs('TAYZU_APP_006') && JSON.parse(content).workload_secrets_ready === true) ||
  (process.env.FAILING_CHECK !== undefined && runs(process.env.FAILING_CHECK));
appendFileSync(
  process.env.STUB_RUNS,
  JSON.stringify({ only, without, varFiles, content, failed }) + '\n',
);
process.exit(failed ? 1 : 0);
`;

interface StubRun {
  readonly only: readonly string[];
  readonly without: readonly string[];
  readonly varFiles: readonly string[];
  readonly content: string;
  readonly failed: boolean;
}

interface Outcome {
  readonly code: number;
  readonly output: string;
  readonly runs: readonly StubRun[];
}

interface Rehearsal {
  readonly root: string;
  readonly environments: string;
  /** The script's TMPDIR, outside the temporary repository. */
  readonly temp: string;
  run(options?: { realDocker?: boolean; failingCheck?: string }): Promise<Outcome>;
}

const scratchDirs: string[] = [];

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeExecutable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** The version the script pins in `name="..."`, which names its cache directory. */
function scriptVersion(name: string): string {
  const version = new RegExp(`^${name}="([^"]+)"$`, 'm').exec(script())?.[1];
  if (version === undefined) throw new Error(`infra-check.sh sets no ${name}`);
  return version;
}

function rehearsal(tflintStub = 'exit 0'): Rehearsal {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tayzu-infra-check-')));
  scratchDirs.push(scratch);
  const root = join(scratch, 'repo');
  const temp = join(scratch, 'tmp');
  const bin = join(scratch, 'bin');
  const dockerBin = join(scratch, 'docker-bin');
  const cache = join(scratch, 'cache');
  const record = join(scratch, 'runs.jsonl');
  const ci = join(root, 'scripts', 'ci');
  for (const dir of [ci, temp, bin, dockerBin]) mkdirSync(dir, { recursive: true });
  for (const file of ['infra-check.sh', 'lib.sh', 'Dockerfile.images'])
    cpSync(join(repoRoot, 'scripts', 'ci', file), join(ci, file));
  cpSync(join(repoRoot, 'infra'), join(root, 'infra'), {
    recursive: true,
    filter: (source) => !source.endsWith('.terraform'),
  });

  writeExecutable(join(bin, 'pnpm'), '#!/bin/sh\nexit 0\n');
  writeExecutable(join(dockerBin, 'docker'), DOCKER_STUB);
  for (const [tool, version, binary, body] of [
    ['opentofu', scriptVersion('TOFU_VERSION'), 'tofu', 'exit 0'],
    ['tflint', scriptVersion('TFLINT_VERSION'), 'tflint', tflintStub],
    [
      'tflint-ruleset-azurerm',
      scriptVersion('TFLINT_AZURERM_VERSION'),
      'tflint-ruleset-azurerm',
      'exit 0',
    ],
  ] as const) {
    const dir = join(cache, tool, version);
    mkdirSync(dir, { recursive: true });
    writeExecutable(join(dir, binary), `#!/bin/sh\n${body}\n`);
  }

  return {
    root,
    temp,
    environments: join(root, 'infra', 'environments'),
    run: ({ realDocker = false, failingCheck } = {}) => {
      const path = [bin, ...(realDocker ? [] : [dockerBin]), process.env.PATH ?? ''];
      return new Promise((resolve) => {
        execFile(
          'bash',
          [join(ci, 'infra-check.sh')],
          {
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
            env: {
              ...process.env,
              PATH: path.join(delimiter),
              CI_TOOLS_CACHE: cache,
              TMPDIR: temp,
              STUB_RUNS: record,
              // As in the `infra` job: a check that cannot run is an error, not a SKIP.
              GITHUB_ACTIONS: 'true',
              ...(failingCheck === undefined ? {} : { FAILING_CHECK: failingCheck }),
            },
          },
          (error, stdout, stderr) => {
            const lines = existsSync(record) ? readFileSync(record, 'utf8').trim().split('\n') : [];
            resolve({
              code: error === null ? 0 : typeof error.code === 'number' ? error.code : -1,
              output: `${stdout}\n${stderr}`,
              runs: lines.map((line) => JSON.parse(line) as StubRun),
            });
          },
        );
      });
    },
  };
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

/** Rewrites an environment's variables file in the temporary repository. */
function editVariables(path: string, edit: (vars: Record<string, unknown>) => void): void {
  const vars = readJson(path);
  edit(vars);
  writeFileSync(path, `${JSON.stringify(vars, null, 2)}\n`);
}

function enableWorkloads({ environments }: Rehearsal, files = readdirSync(environments)): void {
  for (const file of files) {
    editVariables(join(environments, file), (vars) => {
      expect(vars, `${file} sets ${SWITCH}`).toHaveProperty(SWITCH);
      vars[SWITCH] = true;
    });
  }
}

/** Every file under `dir` with its content, to show the script leaves the tree alone. */
function snapshot(dir: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .map((path) => [relative(dir, path), readFileSync(path, 'utf8')]),
  );
}

/** The `Skipped checks: N` and `Failed checks: N` totals over every scan of a real run. */
function total(output: string, kind: 'Failed' | 'Skipped'): number {
  const counts = [...output.matchAll(new RegExp(`${kind} checks: (\\d+)`, 'g'))];
  expect(counts, `the script prints Checkov's "${kind} checks" summary`).not.toEqual([]);
  return counts.reduce((sum, match) => sum + Number(match[1]), 0);
}

/** `<check id> <resource>` of each failed check of a real run. */
function failures(output: string): string[] {
  return [...output.matchAll(/Check: (\w+):[^\n]*\n\s*FAILED for resource: (\S+)/g)].map(
    (match) => `${match[1] ?? ''} ${match[2] ?? ''}`,
  );
}

describe('The static checks pass with the workloads enabled (049 task 2.8, D4, Q21)', () => {
  it.each([
    ['every environment', undefined],
    ['the sandbox only', ['sandbox.tfvars.json']],
    ['no environment', []],
  ])(
    'enabled in %s: TAYZU_APP_006 reads a copy with the switch off, every other check the committed file',
    async (_, enabled) => {
      const repo = rehearsal();
      enableWorkloads(repo, enabled);
      const before = snapshot(repo.root);

      const { code, output, runs } = await repo.run();

      expect(code, output).toBe(0);
      const files = readdirSync(repo.environments).sort();
      expect(files.length).toBeGreaterThan(0);
      expect(runs, 'two scans per environment').toHaveLength(2 * files.length);
      for (const run of runs) expect(run.varFiles).toHaveLength(1);
      for (const file of files) {
        const path = join(repo.environments, file);
        const committed = readJson(path);
        const ofFile = runs.filter(
          (run) =>
            (JSON.parse(run.content) as Record<string, unknown>).environment ===
            committed.environment,
        );
        const own = ofFile.filter((run) => run.only.length > 0);
        const rest = ofFile.filter((run) => run.only.length === 0);

        expect(own, `one scan of the policy alone for ${file}`).toHaveLength(1);
        expect(own[0]?.only).toEqual([SWITCH_POLICY]);
        expect(own[0]?.without).toEqual([]);
        // The copy differs from the committed file in the switch and nothing else.
        expect(JSON.parse(own[0]?.content ?? '')).toEqual({ ...committed, [SWITCH]: false });
        expect(own[0]?.varFiles[0]).not.toBe(path);

        expect(rest, `one scan of every other check for ${file}`).toHaveLength(1);
        expect(rest[0]?.without).toEqual([SWITCH_POLICY]);
        expect(rest[0]?.varFiles).toEqual([path]);
        expect(rest[0]?.content).toBe(before[relative(repo.root, path)]);
      }
      // No copy is left behind, and the repository is as it was.
      expect(readdirSync(repo.temp)).toEqual([]);
      expect(snapshot(repo.root)).toEqual(before);
    },
  );

  it.each([
    ['TAYZU_APP_006, in its own scan', SWITCH_POLICY, [SWITCH_POLICY], []],
    ['any other check, in the scan of the committed file', 'CKV_AZURE_1', [], [SWITCH_POLICY]],
  ])('still fails on a finding of %s', async (_, failingCheck, only, without) => {
    const repo = rehearsal();
    enableWorkloads(repo);

    const { code, output, runs } = await repo.run({ failingCheck });

    expect(code).not.toBe(0);
    expect(output).not.toContain('infra-check: passed');
    const failed = runs.filter((run) => run.failed);
    expect(failed).not.toEqual([]);
    for (const run of failed) {
      expect(run.only).toEqual(only);
      expect(run.without).toEqual(without);
    }
  });

  it('fails closed when a variables file does not set the switch', async () => {
    const repo = rehearsal();
    editVariables(join(repo.environments, 'sandbox.tfvars.json'), (vars) => {
      Reflect.deleteProperty(vars, SWITCH);
    });

    const { code, output } = await repo.run();

    expect(code).not.toBe(0);
    expect(output).not.toContain('infra-check: passed');
    expect(output, 'the error names the missing switch').toContain(SWITCH);
  });

  it('fails closed when the copy cannot be written', async () => {
    // The last tool before Checkov replaces TMPDIR with a file, so nothing can be written
    // there, not even by root.
    const repo = rehearsal('rm -rf "$TMPDIR" && : > "$TMPDIR"');

    const { code, output } = await repo.run();

    expect(code).not.toBe(0);
    expect(output).not.toContain('infra-check: passed');
  });

  it.concurrent(
    'passes the pinned Checkov over infra/ with the workloads enabled, with nine skipped checks',
    async () => {
      const repo = rehearsal();
      rmSync(join(repo.environments, 'production.tfvars.json'));
      enableWorkloads(repo);

      const { code, output } = await repo.run({ realDocker: true });

      expect(failures(output)).toEqual([]);
      expect(code, output.slice(-2000)).toBe(0);
      expect(total(output, 'Failed')).toBe(0);
      expect(total(output, 'Skipped')).toBe(SKIPPED_CHECKS);
    },
    REAL_CHECKOV_TIMEOUT_MS,
  );

  it.concurrent(
    'fails the pinned Checkov for an app no longer counted on the switch, and for that app only',
    async () => {
      const repo = rehearsal();
      rmSync(join(repo.environments, 'production.tfvars.json'));
      enableWorkloads(repo);
      const module = join(repo.root, 'infra', 'modules', 'containers', 'main.tf');
      const source = readFileSync(module, 'utf8');
      const ungated = source.replace(
        /(resource "azurerm_container_app" "api" \{\n\s*count\s*=\s*)var\.workload_secrets_ready \? 1 : 0/,
        '$11',
      );
      expect(ungated, 'the api app is counted on the switch in infra/').not.toBe(source);
      writeFileSync(module, ungated);

      const { code, output } = await repo.run({ realDocker: true });

      expect(code).not.toBe(0);
      expect(failures(output)).toEqual([
        expect.stringMatching(/^TAYZU_APP_006 module\.containers\.azurerm_container_app\.api\b/),
      ]);
    },
    REAL_CHECKOV_TIMEOUT_MS,
  );
});

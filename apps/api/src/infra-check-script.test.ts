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
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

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
      // --check (or -c) would run only the listed checks and drop the built-in ones.
      expect(run).not.toMatch(/\s(?:--check|-c)[= ]/);
    }
  });
});

describe('infra-check.sh: nothing passes silently', () => {
  it('no || true, set +e, --soft-fail, --skip-check, --skip-framework or tflint --force', () => {
    const code = codeLines(script()).join('\n');

    expect(code).not.toMatch(/\|\|\s*(?:true|:)(?=\s|;|$)/m);
    expect(code).not.toMatch(/\bset\s+\+e\b/);
    expect(code).not.toMatch(/--soft-fail\b/);
    expect(code).not.toMatch(/--skip-check\b/);
    expect(code).not.toMatch(/--skip-framework\b/);
    expect(code).not.toMatch(new RegExp(`${TFLINT}[^\\n]*--force\\b`));
  });
});

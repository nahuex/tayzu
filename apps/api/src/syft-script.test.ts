/**
 * `046` task 2.7 (design D7, N14): `scripts/ci/syft.sh` gains a source argument, so the
 * `image` job of `ci.yml` can record a software bill of materials for each built image.
 * The requirement "One image runs the API and every job" (`specs/platform-deployment/spec.md`):
 * "CI MUST build both images, start them against the local stack, record a software bill of
 * materials for each, fail when the bill of materials cannot be produced [...]". D7: "runs
 * Syft over each image (`scripts/ci/syft.sh` gains a source argument, since it scans `dir:.`
 * only), and fails, with no SKIP, when Syft cannot run (N14)".
 *
 * The script runs for real, offline: a stand-in Syft is placed where the script caches the
 * pinned binary (`$CI_TOOLS_CACHE/syft/<version>/syft`), so no download happens, and a
 * `curl` on `PATH` always fails. The stand-in only records its arguments and writes the
 * `spdx-json=<file>` it is asked for. How the job wires the script is in
 * `ci-infra-workflow.test.ts`.
 *
 * ## Contract
 *
 * `syft.sh [output-path] [source]`:
 *
 * - With no argument it scans `dir:.` into its default path outside the repo, and with only
 *   an output path it scans `dir:.` into that path: the repo SBOM job (`sbom`) and the
 *   `local.sh` step are unchanged.
 * - With a second argument it scans exactly that source (`tayzu-api:smoke`,
 *   `docker:tayzu-cerbos-sidecar:smoke`, passed through unchanged), not `dir:.`, into the
 *   output path.
 * - A Syft scan that fails fails the script, never a SKIP.
 * - In GitHub Actions (`GITHUB_ACTIONS=true`) a Syft that cannot run (an unreachable
 *   download, an unsupported platform) fails with no SKIP: a non-zero exit other than 77
 *   and no `SKIP` line (N14, the `cannot_run` pattern of `image-scan.sh`). Locally it stays
 *   the explicit SKIP (exit 77) that `local.sh` reports.
 *
 * ## Why this fails right now
 *
 * The script ignores a second argument and always scans `dir:.`, and it calls `lib.sh`'s
 * `skip` (exit 77, "SKIP: …") in GitHub Actions too.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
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

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT_PATH = join(repoRoot, 'scripts', 'ci', 'syft.sh');

const SKIP_EXIT_CODE = 77;
const RUN_TIMEOUT = 60_000;

/** The pinned Syft version, read from the script (the cache directory is per version). */
function syftVersion(): string {
  const match = /^VERSION="([^"]+)"$/m.exec(readFileSync(SCRIPT_PATH, 'utf8'));
  expect(match, 'syft.sh pins VERSION="<version>"').not.toBeNull();
  return match?.[1] ?? '';
}

const FAKE_SYFT = [
  '#!/usr/bin/env bash',
  '# A stand-in for the pinned Syft binary (syft-script.test.ts): it records its',
  '# arguments and writes the spdx-json=<file> output it is asked for.',
  'set -euo pipefail',
  'printf \'%s\\n\' "$*" >>"$FAKE_SYFT_LOG"',
  'if [ "${FAKE_SYFT_FAILS:-}" = "1" ]; then',
  '  echo "syft: could not read the source" >&2',
  '  exit 1',
  'fi',
  'for arg in "$@"; do',
  '  case "$arg" in',
  '    spdx-json=*) printf \'{"spdxVersion":"SPDX-2.3"}\\n\' >"${arg#spdx-json=}" ;;',
  '  esac',
  'done',
  '',
].join('\n');

const FAILING_CURL = [
  '#!/usr/bin/env bash',
  'echo "curl: (7) Failed to connect: the syft test runs offline" >&2',
  'exit 7',
  '',
].join('\n');

/** A platform syft.sh has no checksum for. */
const FOREIGN_UNAME = [
  '#!/usr/bin/env bash',
  'case "${1:-}" in',
  '  -m) echo sparc64 ;;',
  '  *) echo Plan9 ;;',
  'esac',
  '',
].join('\n');

interface Workspace {
  dir: string;
  cache: string;
  bin: string;
  log: string;
}

interface Run {
  code: number | null;
  output: string;
  /** One line per Syft call: its arguments, space-separated. */
  calls: string[];
}

let workspaces: string[] = [];

afterEach(() => {
  for (const dir of workspaces) rmSync(dir, { recursive: true, force: true });
  workspaces = [];
});

function executable(path: string, content: string): void {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

/** A scratch cache (with or without the stand-in Syft) and a failing `curl` on `PATH`. */
function workspace(options: { syftCached: boolean; foreignPlatform?: boolean }): Workspace {
  const dir = mkdtempSync(join(tmpdir(), 'tayzu-syft-'));
  workspaces.push(dir);
  const cache = join(dir, 'cache');
  const bin = join(dir, 'bin');
  for (const path of [cache, bin]) mkdirSync(path, { recursive: true });
  if (options.syftCached) {
    const syftDir = join(cache, 'syft', syftVersion());
    mkdirSync(syftDir, { recursive: true });
    executable(join(syftDir, 'syft'), FAKE_SYFT);
  }
  executable(join(bin, 'curl'), FAILING_CURL);
  if (options.foreignPlatform === true) executable(join(bin, 'uname'), FOREIGN_UNAME);
  return { dir, cache, bin, log: join(dir, 'syft.log') };
}

function runSyft(ws: Workspace, args: readonly string[], env: Record<string, string> = {}): Run {
  expect(existsSync(SCRIPT_PATH), 'scripts/ci/syft.sh exists').toBe(true);
  // The caller's CI marker never leaks into the run.
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name !== 'GITHUB_ACTIONS'),
  );
  const result = spawnSync('bash', [SCRIPT_PATH, ...args], {
    cwd: repoRoot,
    env: {
      ...base,
      PATH: `${ws.bin}:${process.env.PATH ?? ''}`,
      CI_TOOLS_CACHE: ws.cache,
      FAKE_SYFT_LOG: ws.log,
      ...env,
    },
    encoding: 'utf8',
    timeout: RUN_TIMEOUT,
  });
  const calls = existsSync(ws.log) ? readFileSync(ws.log, 'utf8').split('\n').filter(Boolean) : [];
  return { code: result.status, output: `${result.stdout}${result.stderr}`, calls };
}

function words(call: string | undefined): string[] {
  return (call ?? '').split(/\s+/).filter(Boolean);
}

describe('syft.sh scans the repository by default (046 task 2.7, design D7)', () => {
  it(
    'with no argument it scans dir:. into its default path outside the repo, as local.sh calls it',
    () => {
      const ws = workspace({ syftCached: true });

      const run = runSyft(ws, []);

      expect(run.code, run.output).toBe(0);
      expect(run.calls, run.output).toHaveLength(1);
      expect(words(run.calls[0])).toContain('scan');
      expect(words(run.calls[0])).toContain('dir:.');
      expect(existsSync(join(ws.cache, 'sbom', 'sbom.spdx.json'))).toBe(true);
    },
    RUN_TIMEOUT,
  );

  it(
    'with only an output path it still scans dir:. into that path, as the sbom job calls it',
    () => {
      const ws = workspace({ syftCached: true });
      const out = join(ws.dir, 'out', 'sbom.spdx.json');

      const run = runSyft(ws, [out]);

      expect(run.code, run.output).toBe(0);
      expect(run.calls, run.output).toHaveLength(1);
      expect(words(run.calls[0])).toContain('dir:.');
      expect(existsSync(out)).toBe(true);
    },
    RUN_TIMEOUT,
  );
});

describe('syft.sh records a software bill of materials for each image (046 task 2.7, design D7)', () => {
  for (const source of ['tayzu-api:smoke', 'docker:tayzu-cerbos-sidecar:smoke']) {
    it(
      `with a source argument it scans that source (${source}), not dir:., into the output path`,
      () => {
        const ws = workspace({ syftCached: true });
        const out = join(ws.dir, 'sboms', 'image.spdx.json');

        const run = runSyft(ws, [out, source], { GITHUB_ACTIONS: 'true' });

        expect(run.code, run.output).toBe(0);
        expect(run.calls, run.output).toHaveLength(1);
        const argv = words(run.calls[0]);
        expect(argv).toContain('scan');
        expect(argv, run.calls.join(' | ')).toContain(source);
        expect(argv, run.calls.join(' | ')).not.toContain('dir:.');
        expect(argv).toContain(`spdx-json=${out}`);
        expect(existsSync(out)).toBe(true);
      },
      RUN_TIMEOUT,
    );
  }

  it(
    'a Syft scan that fails fails the script, with no SKIP',
    () => {
      const ws = workspace({ syftCached: true });
      const out = join(ws.dir, 'sboms', 'api.spdx.json');

      const run = runSyft(ws, [out, 'tayzu-api:smoke'], {
        GITHUB_ACTIONS: 'true',
        FAKE_SYFT_FAILS: '1',
      });

      expect(run.code, run.output).not.toBe(0);
      expect(run.code, run.output).not.toBe(SKIP_EXIT_CODE);
    },
    RUN_TIMEOUT,
  );
});

describe('syft.sh fails, with no SKIP, when Syft cannot run in CI (046 task 2.7, design D7, N14)', () => {
  it(
    'in GitHub Actions a Syft that cannot be downloaded fails the job: not exit 77, no SKIP line',
    () => {
      const ws = workspace({ syftCached: false });
      const out = join(ws.dir, 'sboms', 'api.spdx.json');

      const run = runSyft(ws, [out, 'tayzu-api:smoke'], { GITHUB_ACTIONS: 'true' });

      expect(run.code, run.output).not.toBe(0);
      expect(run.code, run.output).not.toBe(SKIP_EXIT_CODE);
      expect(run.output).not.toMatch(/\bSKIP\b/);
      expect(run.calls).toEqual([]);
    },
    RUN_TIMEOUT,
  );

  it(
    'in GitHub Actions an unsupported platform fails the job: not exit 77, no SKIP line',
    () => {
      const ws = workspace({ syftCached: false, foreignPlatform: true });
      const out = join(ws.dir, 'sboms', 'api.spdx.json');

      const run = runSyft(ws, [out, 'tayzu-api:smoke'], { GITHUB_ACTIONS: 'true' });

      expect(run.code, run.output).not.toBe(0);
      expect(run.code, run.output).not.toBe(SKIP_EXIT_CODE);
      expect(run.output).not.toMatch(/\bSKIP\b/);
    },
    RUN_TIMEOUT,
  );

  it(
    'locally a Syft that cannot be downloaded stays an explicit SKIP (exit 77), which local.sh reports',
    () => {
      const ws = workspace({ syftCached: false });

      const run = runSyft(ws, [join(ws.dir, 'sbom.spdx.json'), 'tayzu-api:smoke']);

      expect(run.code, run.output).toBe(SKIP_EXIT_CODE);
      expect(run.output).toMatch(/\bSKIP\b/);
    },
    RUN_TIMEOUT,
  );
});

/**
 * `049` task 4.5 (design D8; gate `G-DAST-ZAP-SANDBOX`, and `044` gate 4): `dast.sh
 * remote-scan`, "the same pinned ZAP image, rules and passive scan against `DAST_REMOTE_URL`,
 * without the local stack, followed by the probe of `044` D17".
 *
 * The script runs for real with a stand-in `docker` and `pnpm` first on `PATH`, which record
 * their calls and reach nothing. The reference for "the same" is `dast.sh scan`, run the same
 * way, not a copy of its command.
 *
 * ## Contract (red phase: `dast.sh` has no `remote-scan`)
 *
 * - `DAST_REMOTE_URL`: an https origin; anything else is refused, naming the variable and not
 *   its value, before any container or probe runs.
 * - `DAST_REMOTE_ENVIRONMENT`: exactly `sandbox` (design Q33), checked before anything runs.
 * - `DAST_REMOTE_ORIGIN`: required (design Q24), the allowed browser origin the probe sends (`ZAP_SEED_ORIGIN`).
 * - `DAST_REMOTE_KNOWN_EMAIL`: required, given to the probe as `ZAP_SEED_ADMIN_EMAIL`
 *   (`dast-probe.ts` falls back to the local seed's address without it); never an argument,
 *   never printed.
 * - The probe is `dast-probe.ts` then `dast-coverage.ts --probe`, as in `dast.sh probe`, so an
 *   unmounted route is no pass.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT = join(REPO_ROOT, 'scripts', 'ci', 'dast.sh');
const REMOTE = 'https://sandbox.tayzu.test';
const ORIGIN = 'https://app.tayzu.test';
const EMAIL = 'dast-known-canary@example.test';
const SESSION = 'dast-session-canary';

const DOCKER_STUB = `#!/usr/bin/env bash
case "$1" in info | pull | image) exit 0 ;; esac
{ printf 'docker'; printf '\\x1f%s' "$@"; printf '\\n'; } >>"$STUB_DIR/calls.log"
if [ "$1" = run ]; then
  printf '%s' "\${ZAP_AUTH_HEADER_VALUE:-}" >"$STUB_DIR/session"
  while [ $# -gt 0 ]; do
    if [ "$1" = -v ]; then cp "\${2%%:*}/.zap/rules.tsv" "$STUB_DIR/rules.tsv"; fi
    shift
  done
  exit "\${STUB_ZAP_EXIT:-0}"
fi
`;
const PNPM_STUB = `#!/usr/bin/env bash
{ printf 'pnpm'; printf '\\x1f%s' "$@"; printf '\\n'; } >>"$STUB_DIR/calls.log"
case "$*" in
  *dast-probe.ts*)
    printf '%s\\n' "$ZAP_TARGET_URL" "$ZAP_SEED_ORIGIN" "\${ZAP_SEED_ADMIN_EMAIL:-}" \\
      "$DAST_PROBE_RESULT_FILE" >"$STUB_DIR/probe.env"
    exit "\${STUB_PROBE_EXIT:-0}" ;;
  *dast-coverage.ts*) exit "\${STUB_COVERAGE_EXIT:-0}" ;;
esac
`;

const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Run {
  readonly status: number | null;
  readonly output: string;
  readonly calls: readonly (readonly string[])[];
  /** A file a stub wrote, or `undefined`. */
  readonly recorded: (name: string) => string | undefined;
}

function dast(
  command: 'scan' | 'remote-scan',
  overrides: NodeJS.ProcessEnv = {},
  seeded = command === 'scan',
): Run {
  const dir = mkdtempSync(join(tmpdir(), 'tayzu-dast-remote-'));
  directories.push(dir);
  const bin = join(dir, 'bin');
  const state = join(dir, 'state');
  mkdirSync(bin);
  mkdirSync(state);
  writeFileSync(join(bin, 'docker'), DOCKER_STUB, { mode: 0o755 });
  writeFileSync(join(bin, 'pnpm'), PNPM_STUB, { mode: 0o755 });
  if (seeded) {
    writeFileSync(
      join(state, 'zap.env'),
      `ZAP_AUTH_HEADER=Cookie\nZAP_AUTH_HEADER_VALUE=${SESSION}\nZAP_TARGET_USER_ID=user\nZAP_TARGET_VIEW_ID=0198c5a2-6f1e-7c3b-9d4a-2b7e5f8a1c60\n`,
    );
  }
  const result = spawnSync('bash', [SCRIPT, command], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      HOME: dir,
      STUB_DIR: dir,
      DAST_STATE_DIR: state,
      DAST_REMOTE_ENVIRONMENT: 'sandbox',
      DAST_REMOTE_URL: REMOTE,
      DAST_REMOTE_ORIGIN: ORIGIN,
      DAST_REMOTE_KNOWN_EMAIL: EMAIL,
      ...overrides,
    },
  });
  const recorded = (name: string): string | undefined =>
    existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined;
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    calls: (recorded('calls.log') ?? '')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.split('\x1f')),
    recorded,
  };
}

/** The image and ZAP's own arguments, with the target and the report names left out. */
function zapCommand(call: readonly string[] | undefined): string[] {
  const args = call ?? [];
  const from = args.findIndex((arg) => /\.py$/.test(arg)) - 1;
  return args
    .slice(Math.max(from, 0))
    .map((arg, index, all) => (/^-[tJwr]$/.test(all[index - 1] ?? '') ? '<value>' : arg));
}

const containers = (run: Run): (readonly string[])[] =>
  run.calls.filter(([tool, verb]) => tool === 'docker' && verb === 'run');
const scripts = (run: Run): string[] =>
  run.calls.flatMap(([tool, ...args]) =>
    tool === 'pnpm' ? [args.find((arg) => arg.endsWith('.ts')) ?? args.join(' ')] : [],
  );

describe('dast.sh remote-scan (049 task 4.5)', () => {
  it('runs the pinned image, the rules and the passive command of `scan`, and nothing else in Docker', () => {
    const local = dast('scan');
    const remote = dast('remote-scan');

    expect(local.status, local.output).toBe(0);
    expect(remote.status, remote.output).toBe(0);
    expect(containers(remote)).toHaveLength(1);
    expect(zapCommand(containers(remote)[0])).toEqual(zapCommand(containers(local)[0]));
    expect(zapCommand(containers(remote)[0])[1]).toBe('zap-baseline.py');
    expect(remote.recorded('rules.tsv')).toBe(
      readFileSync(join(REPO_ROOT, '.zap', 'rules.tsv'), 'utf8'),
    );
  });

  it('scans DAST_REMOTE_URL', () => {
    const call = containers(dast('remote-scan'))[0] ?? [];

    expect(call[call.indexOf('-t') + 1]).toBe(REMOTE);
    expect(call.join(' ')).not.toContain('localhost');
  });

  it('starts no local stack and needs no seeded session', () => {
    const run = dast('remote-scan');

    expect(run.status, run.output).toBe(0);
    expect(run.calls.filter(([tool]) => tool === 'docker')).toHaveLength(1);
    expect(scripts(run)).toEqual(['scripts/ci/dast-probe.ts', 'scripts/ci/dast-coverage.ts']);
  });

  it('sends no session left by a local `up` to the remote target', () => {
    const run = dast('remote-scan', {}, true);

    expect(run.status, run.output).toBe(0);
    expect(run.recorded('session')).toBe('');
    expect(run.calls.flat().join(' ')).not.toContain(SESSION);
  });

  it('then runs the 044 probe against the same target, with the origin and the known address', () => {
    const run = dast('remote-scan');
    const [target, origin, email, result] = (run.recorded('probe.env') ?? '').split('\n');

    expect({ target, origin, email }).toEqual({ target: REMOTE, origin: ORIGIN, email: EMAIL });
    expect(run.calls.map(([tool]) => tool)).toEqual(['docker', 'pnpm', 'pnpm']);
    expect(run.calls[2]?.slice(-2)).toEqual(['--probe', result]);
  });

  it('never prints the known address or passes it as an argument', () => {
    const run = dast('remote-scan');

    expect(run.status, run.output).toBe(0);
    expect(run.output).not.toContain(EMAIL);
    expect(run.calls.flat().join(' ')).not.toContain(EMAIL);
  });

  it.each(['STUB_ZAP_EXIT', 'STUB_PROBE_EXIT', 'STUB_COVERAGE_EXIT'])(
    'fails when a step fails (%s)',
    (step) => {
      const run = dast('remote-scan', { [step]: '1' });

      expect(containers(run)).toHaveLength(1);
      expect(run.status).not.toBe(0);
    },
  );

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['http', 'http://remote-canary.example'],
    ['no scheme', 'remote-canary.example'],
    ['userinfo', 'https://user:remote-canary@host.example'],
    ['a path', 'https://host.example/remote-canary'],
    ['a second argument', 'https://host.example -z remote-canary'],
  ])('refuses a DAST_REMOTE_URL that is not an https origin (%s)', (_label, value) => {
    const run = dast('remote-scan', { DAST_REMOTE_URL: value });

    expect(run.status).not.toBe(0);
    expect(run.calls).toEqual([]);
    expect(run.output).toContain('DAST_REMOTE_URL');
    expect(run.output).not.toContain('remote-canary');
  });

  it.each([undefined, '', 'production', 'Sandbox', 'sandbox ', 'sandbox-production'])(
    'refuses to start unless DAST_REMOTE_ENVIRONMENT is exactly sandbox (%j, Q33)',
    (value) => {
      const run = dast('remote-scan', { DAST_REMOTE_ENVIRONMENT: value });

      expect(run.status).not.toBe(0);
      expect(run.calls).toEqual([]);
      expect(run.output).toContain('DAST_REMOTE_ENVIRONMENT');
    },
  );

  it.each(
    ['DAST_REMOTE_ORIGIN', 'DAST_REMOTE_KNOWN_EMAIL'].flatMap((name) => [
      { name, label: 'unset', value: undefined },
      { name, label: 'empty', value: '' },
    ]),
  )('refuses to run with $name $label, before any container (Q24)', ({ name, value }) => {
    const run = dast('remote-scan', { [name]: value });

    expect(run.status).not.toBe(0);
    expect(run.calls).toEqual([]);
    expect(run.output).toContain(name);
    for (const given of [REMOTE, ORIGIN, EMAIL]) expect(run.output).not.toContain(given);
  });
});

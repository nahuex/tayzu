/**
 * `046` tasks 2.2, 2.4 and 2.5 (design D7): `scripts/ci/image-smoke.sh`, the smoke test the
 * `image` job of `ci.yml` runs against the images it has just built. The script needs
 * Docker, so, like `infra-check-script.test.ts`, `e2e-script.test.ts` and
 * `dast-script.test.ts`, it is read as text here; D7 makes this file the red step of the
 * three tasks, and the script itself is reviewed in the PR (b6). Each task adds its own
 * `describe` blocks; the shared shape (one shebang, `set -euo pipefail`, nothing printed
 * that could carry a secret) is checked once.
 *
 * ## Task 2.2: the Cerbos sidecar image (design D7, J2, N14, Q50)
 *
 * The requirement "One image runs the API and every job" (`specs/platform-deployment/spec.md`):
 * "The authorization-engine sidecar MUST run from an image built in the same pipeline run
 * from the pinned engine image, the reviewed production engine configuration and the
 * policy bundle of the same commit, bound to the loopback interface and running as a
 * non-root user." The build rules of `config/cerbos/Dockerfile` are `dockerfile.test.ts`'s;
 * this file asserts that the script checks the built image's behavior. The checks read
 * what the script runs (comments dropped, `\` continuations joined, simple variables
 * expanded), and accept any of the shapes the design leaves open.
 *
 * - **Built**: a `docker build` (or `docker buildx build`, `docker image build`) with
 *   `-f`/`--file` naming `config/cerbos/Dockerfile`, whose image is named by `-t`/`--tag`
 *   or captured from `-q`/`--quiet` into a variable. Every later check runs **that**
 *   image, or a container started from it (`--name`, or a captured `docker run -d`), never
 *   CI's pinned Cerbos image.
 * - **Compiles the policies**: a `docker run` of the built image, or a `docker exec` in its
 *   container, runs `compile`, with no `-v`, `--volume` or `--mount`, so the bundle that is
 *   compiled is the one baked into the image (J2: no volume).
 * - **Answers a check**: a `CheckResources` request (HTTP `/api/check/resources` or gRPC
 *   `CheckResources`) to the sidecar on a loopback address (`127.0.0.1` or `localhost`) at
 *   its HTTP (3592) or gRPC (3593) port, and the script reads the decision
 *   (`EFFECT_ALLOW` or `EFFECT_DENY`). A health request alone is not a check.
 * - **Runs as non-root**: the script reads the built image's or container's user
 *   (`docker inspect` / `docker image inspect` of `Config.User`, the container's
 *   `State.Pid`, or `docker top`), and rejects root (`root`, or uid `0`).
 * - **Listens on loopback only**: both listeners (3592 and 3593, or their `/proc/net/tcp`
 *   hex `0E08` and `0E09`) are checked, and the script has evidence of a non-loopback
 *   check: a listing of the listening sockets (`/proc/net/tcp`, `ss -l…`, `netstat -l…`,
 *   `lsof -i`) or a probe of the container's non-loopback address (`IPAddress` /
 *   `NetworkSettings` from `docker inspect`, `hostname -i`/`-I`, `ip … addr`).
 *
 * The self-tests at the end prove on an inline script that each check accepts a script
 * of the D7 shape and rejects its violation.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT_PATH = join(repoRoot, 'scripts', 'ci', 'image-smoke.sh');

const SIDECAR_DOCKERFILE = 'config/cerbos/Dockerfile';

/** Reads the script, so a missing one fails each case with its own path. */
function script(): string {
  expect(existsSync(SCRIPT_PATH), 'scripts/ci/image-smoke.sh must exist (046 design D7)').toBe(
    true,
  );
  return readFileSync(SCRIPT_PATH, 'utf8');
}

// ---------------------------------------------------------------------------
// Reading the script.
// ---------------------------------------------------------------------------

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

/** `NAME=value` assignments (plain, `readonly`, `local`, `export`, `declare`): first one wins. */
function assignments(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of codeLines(text)) {
    const match =
      /^\s*(?:(?:readonly|local|export|declare(?:\s+-\w+)?)\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(
        line,
      );
    if (match?.[1] === undefined || values.has(match[1])) continue;
    const value = (match[2] ?? '').trim().replace(/^(["'])(.*)\1$/, '$2');
    // A command substitution is a value only the shell knows: the variable stays `$NAME`.
    if (value.includes('$(') || value.includes('`')) continue;
    values.set(match[1], value);
  }
  return values;
}

/**
 * Expands `$NAME`, `${NAME}` and `${NAME:-default}` from the script's assignments; a
 * variable with no known value is written back as `$NAME`.
 */
function expand(text: string, values: ReadonlyMap<string, string>): string {
  let current = text;
  for (let depth = 0; depth < 5; depth += 1) {
    const next = current.replace(
      /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::?[-=]([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
      (
        _whole,
        braced: string | undefined,
        fallback: string | undefined,
        bare: string | undefined,
      ) => {
        const name = braced ?? bare ?? '';
        return values.get(name) ?? fallback ?? `$${name}`;
      },
    );
    if (next === current) break;
    current = next;
  }
  return current;
}

/** Splits shell words: quotes removed, `$(...)` kept whole. */
function shellWords(text: string): string[] {
  const words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: string | undefined;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (depth > 0) {
      word += ch;
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
    } else if (quote !== undefined) {
      if (ch === quote) quote = undefined;
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (ch === '$' && text.charAt(i + 1) === '(') {
      word += '$(';
      i += 1;
      depth = 1;
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (inWord) words.push(word);
      word = '';
      inWord = false;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (inWord) words.push(word);
  return words;
}

/** The text of one command from `start`: up to an unquoted `&&`, `||`, `;`, `|` or a closing `)`. */
function commandText(line: string, start: number): string {
  let quote: string | undefined;
  let depth = 0;
  for (let i = start; i < line.length; i += 1) {
    const ch = line.charAt(i);
    if (quote !== undefined) {
      if (ch === quote) quote = undefined;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      if (depth === 0) return line.slice(start, i);
      depth -= 1;
    } else if (depth === 0 && (ch === ';' || ch === '|' || (ch === '&' && line[i + 1] === '&'))) {
      return line.slice(start, i);
    }
  }
  return line.slice(start);
}

type DockerSubcommand = 'build' | 'run' | 'exec' | 'inspect' | 'top';

interface DockerCall {
  subcommand: DockerSubcommand;
  /** The words after the subcommand, variables expanded. */
  words: string[];
  /** The variable the call's output is captured into (`VAR=$(docker …)`), if any. */
  capturedBy: string | undefined;
  /** The whole code line, variables expanded. */
  line: string;
}

const DOCKER_CALL = /\bdocker\s+(?:(buildx|image|container)\s+)?(build|run|exec|inspect|top)\b/g;

function dockerCalls(text: string): DockerCall[] {
  const values = assignments(text);
  const calls: DockerCall[] = [];
  for (const raw of codeLines(text)) {
    const line = expand(raw, values);
    // `VAR=$(docker …)` or `VAR="$(docker …)"`: the first docker call's output is captured.
    const captured =
      /^\s*(?:(?:readonly|local|export)\s+)?([A-Za-z_][A-Za-z0-9_]*)="?\$\(\s*docker\s/.exec(
        line,
      )?.[1];
    let first = true;
    for (const match of line.matchAll(DOCKER_CALL)) {
      const subcommand = match[2] as DockerSubcommand;
      if (match[1] === 'buildx' && subcommand !== 'build') continue;
      calls.push({
        subcommand,
        words: shellWords(commandText(line, match.index + match[0].length)),
        capturedBy: first ? captured : undefined,
        line,
      });
      first = false;
    }
  }
  return calls;
}

/** The value of `-x v`, `-x=v`, `--long v` or `--long=v` among `words`. */
function optionValues(words: readonly string[], names: readonly string[]): string[] {
  const values: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i] ?? '';
    for (const name of names) {
      if (word === name) values.push(words[i + 1] ?? '');
      else if (word.startsWith(`${name}=`)) values.push(word.slice(name.length + 1));
    }
  }
  return values;
}

/** How a captured variable reads in an expanded line: `$NAME` (its value is the shell's). */
function capturedReference(name: string): string {
  return `$${name}`;
}

// ---------------------------------------------------------------------------
// The sidecar's image and containers.
// ---------------------------------------------------------------------------

/** The `docker build` calls of `config/cerbos/Dockerfile`. */
function sidecarBuilds(text: string): DockerCall[] {
  return dockerCalls(text).filter(
    (call) =>
      call.subcommand === 'build' &&
      optionValues(call.words, ['-f', '--file']).some((file) =>
        file.replace(/^\.\//, '').endsWith(SIDECAR_DOCKERFILE),
      ),
  );
}

/** The built sidecar image's references: its `-t` tags, or the variable `-q` output went to. */
function sidecarImages(text: string): Set<string> {
  const images = new Set<string>();
  for (const build of sidecarBuilds(text)) {
    for (const tag of optionValues(build.words, ['-t', '--tag'])) images.add(tag);
    const quiet = build.words.includes('-q') || build.words.includes('--quiet');
    if (quiet && build.capturedBy !== undefined) {
      images.add(capturedReference(build.capturedBy));
    }
  }
  images.delete('');
  return images;
}

/** The `docker run` calls of the built sidecar image, with the words after the image. */
function sidecarRuns(text: string): { call: DockerCall; options: string[]; args: string[] }[] {
  const images = sidecarImages(text);
  return dockerCalls(text)
    .filter((call) => call.subcommand === 'run')
    .flatMap((call) => {
      const at = call.words.findIndex((word) => images.has(word));
      return at === -1
        ? []
        : [{ call, options: call.words.slice(0, at), args: call.words.slice(at + 1) }];
    });
}

/** The containers started from the built sidecar image: `--name` values and captured ids. */
function sidecarContainers(text: string): Set<string> {
  const containers = new Set<string>();
  for (const { call, options } of sidecarRuns(text)) {
    for (const name of optionValues(options, ['--name'])) containers.add(name);
    if (call.capturedBy !== undefined) containers.add(capturedReference(call.capturedBy));
  }
  containers.delete('');
  return containers;
}

/** Every reference to the built sidecar: the image and the containers started from it. */
function sidecarReferences(text: string): Set<string> {
  return new Set([...sidecarImages(text), ...sidecarContainers(text)]);
}

function namesSidecar(words: readonly string[], references: ReadonlySet<string>): boolean {
  return words.some((word) => references.has(word));
}

// ---------------------------------------------------------------------------
// Checks: each returns its problems; an empty list is a pass.
// ---------------------------------------------------------------------------

function checkShape(text: string): string[] {
  const problems: string[] = [];
  const code = codeLines(text).join('\n');
  if (!/^#!\/usr\/bin\/env bash$/m.test(text.split('\n')[0] ?? '')) {
    problems.push('the first line is not #!/usr/bin/env bash');
  }
  if (!/^set -euo pipefail$/m.test(text)) problems.push('no set -euo pipefail line');
  if (/\bset\s+-[a-z]*x[a-z]*\b|\bset\s+-o\s+xtrace\b|\bbash\s+-[a-z]*x[a-z]*\b/.test(code)) {
    problems.push('the script traces its commands (set -x), which prints every value');
  }
  if (/\bset\s+\+e\b/.test(code)) problems.push('set +e lets a failed check pass');
  return problems;
}

const SECRET_NAME =
  /\$\{?[A-Za-z_0-9]*(?:DATABASE_URL|SECRET|PASSWORD|PASSWD|TOKEN|CONNECTION_STRING)/;

function checkNothingSecretPrinted(text: string): string[] {
  const problems: string[] = [];
  for (const line of codeLines(text)) {
    if (!/(?:^|[\s;&|(])(?:echo|printf|log|fail|info|warn)\b/.test(line)) continue;
    if (SECRET_NAME.test(line) || /\bpostgres(?:ql)?:\/\//.test(line)) {
      problems.push(`prints a secret or connection string: ${line.trim()}`);
    }
  }
  return problems;
}

function checkBuildsSidecar(text: string): string[] {
  if (sidecarBuilds(text).length === 0) {
    return [`no docker build with -f ${SIDECAR_DOCKERFILE}`];
  }
  if (sidecarImages(text).size === 0) {
    return ['the sidecar build names no image (-t, or -q captured into a variable)'];
  }
  return [];
}

function checkCompilesPolicies(text: string): string[] {
  const references = sidecarReferences(text);
  if (references.size === 0) return ['no built sidecar image to compile the policies in'];
  const viaRun = sidecarRuns(text).filter(({ args }) => args.includes('compile'));
  const viaExec = dockerCalls(text).filter(
    (call) =>
      call.subcommand === 'exec' &&
      namesSidecar(call.words, sidecarContainers(text)) &&
      call.words.includes('compile'),
  );
  if (viaRun.length === 0 && viaExec.length === 0) {
    return ['the built sidecar never runs compile'];
  }
  const problems: string[] = [];
  for (const { call, options } of viaRun) {
    if (
      options.some(
        (word) =>
          word === '-v' ||
          word === '--volume' ||
          word === '--mount' ||
          /^(?:-v|--volume|--mount)=/.test(word),
      )
    ) {
      problems.push(
        `the compile run mounts a volume, so it does not compile the image's bundle: ${call.line.trim()}`,
      );
    }
  }
  return problems;
}

const LOOPBACK_ENGINE = /\b(?:127\.0\.0\.1|localhost):359[23]\b/;

function checkAnswersCheck(text: string): string[] {
  const problems: string[] = [];
  const values = assignments(text);
  const lines = codeLines(text).map((line) => expand(line, values));
  const requests = lines.filter((line) =>
    /\/api\/check\/resources\b|\bCheckResources\b/.test(line),
  );
  if (requests.length === 0) {
    problems.push('no CheckResources request (HTTP /api/check/resources or gRPC CheckResources)');
  } else if (!requests.some((line) => LOOPBACK_ENGINE.test(line))) {
    problems.push(
      'the CheckResources request is not sent to 127.0.0.1 or localhost at 3592 or 3593',
    );
  }
  if (!lines.some((line) => /\bEFFECT_(?:ALLOW|DENY)\b/.test(line))) {
    problems.push('the script never reads the decision (EFFECT_ALLOW or EFFECT_DENY)');
  }
  return problems;
}

function checkRunsAsNonRoot(text: string): string[] {
  const references = sidecarReferences(text);
  const reads = dockerCalls(text).filter(
    (call) =>
      namesSidecar(call.words, references) &&
      ((call.subcommand === 'inspect' && /\bConfig\.User\b|\bState\.Pid\b/.test(call.line)) ||
        call.subcommand === 'top'),
  );
  const problems: string[] = [];
  if (reads.length === 0) {
    problems.push(
      "the script never reads the built sidecar's user (inspect Config.User or State.Pid, or docker top)",
    );
  }
  const code = codeLines(text).join('\n');
  const rejectsRoot =
    /\broot\b/.test(code) ||
    /(?:-eq|-ne|==|!=|=)\s*["']?0\b(?!:)/.test(code) ||
    /(?:^|[\s|(])["']?0["']?\s*[|)]/m.test(code);
  if (!rejectsRoot) {
    problems.push('the script never rejects root (root, or uid 0)');
  }
  return problems;
}

function checkLoopbackOnly(text: string): string[] {
  const problems: string[] = [];
  const values = assignments(text);
  const code = codeLines(text)
    .map((line) => expand(line, values))
    .join('\n');
  const http = /\b3592\b/.test(code) || /\b0E08\b/i.test(code);
  const grpc = /\b3593\b/.test(code) || /\b0E09\b/i.test(code);
  if (!http || !grpc) {
    problems.push('the loopback check does not cover both listeners (3592 and 3593)');
  }
  const listing =
    /\/proc\/net\/tcp6?\b|\bss\s+-[A-Za-z]*l|\bnetstat\s+-[A-Za-z]*l|\blsof\s+-[A-Za-z]*i/.test(
      code,
    );
  const nonLoopbackProbe =
    /\bIPAddress\b|\bNetworkSettings\b|\bhostname\s+-[iI]\b|\bip\s+(?:-\S+\s+)*addr/.test(code);
  if (!listing && !nonLoopbackProbe) {
    problems.push(
      'no evidence of a non-loopback check (a listening-socket listing or a probe of a non-loopback address)',
    );
  }
  return problems;
}

// ---------------------------------------------------------------------------
// The tests.
// ---------------------------------------------------------------------------

describe('image-smoke.sh: the shape of a CI script (046 design D7)', () => {
  it('runs with set -euo pipefail, never traces its commands and never lets a check pass with set +e', () => {
    expect(checkShape(script())).toEqual([]);
  });

  it('prints no secret or connection string', () => {
    expect(checkNothingSecretPrinted(script())).toEqual([]);
  });
});

describe('image-smoke.sh: the Cerbos sidecar image (046 task 2.2, design D7, J2, N14, Q50)', () => {
  it('builds the sidecar image from config/cerbos/Dockerfile', () => {
    expect(checkBuildsSidecar(script())).toEqual([]);
  });

  it('checks that the built sidecar compiles the policy bundle baked into it, with no volume', () => {
    expect(checkCompilesPolicies(script())).toEqual([]);
  });

  it('checks that the sidecar answers a CheckResources request on loopback with a decision', () => {
    expect(checkAnswersCheck(script())).toEqual([]);
  });

  it('checks that the built sidecar runs as a non-root user', () => {
    expect(checkRunsAsNonRoot(script())).toEqual([]);
  });

  it('checks that the sidecar listens on loopback only, for both of its listeners', () => {
    expect(checkLoopbackOnly(script())).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Self-tests: the checks accept a script of D7's shape and reject each violation.
// ---------------------------------------------------------------------------

const D7_SCRIPT = `#!/usr/bin/env bash
# The D7 sidecar smoke shape, for the self-tests.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
SIDECAR_IMAGE="\${SMOKE_SIDECAR_IMAGE:-tayzu-cerbos-sidecar:smoke}"
SIDECAR="tayzu-smoke-cerbos"

fail() { echo "image-smoke: $*" >&2; exit 1; }
cleanup() { docker rm -f "$SIDECAR" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker build -f "$REPO_ROOT/config/cerbos/Dockerfile" \\
  -t "$SIDECAR_IMAGE" "$REPO_ROOT"

docker run --rm "$SIDECAR_IMAGE" compile /policies

user="$(docker image inspect --format '{{.Config.User}}' "$SIDECAR_IMAGE")"
case "$user" in
  "" | 0 | 0:* | root | root:*) fail "the sidecar runs as root" ;;
esac

docker run -d --name "$SIDECAR" --network host "$SIDECAR_IMAGE"
listeners="$(docker run --rm --network host busybox cat /proc/net/tcp)"
for port in 0E08 0E09; do
  grep -Eq "^ *[0-9]+: 0100007F:$port 00000000:0000 0A" <<<"$listeners" || fail "port $port"
  ! grep -Eq "^ *[0-9]+: 00000000:$port " <<<"$listeners" || fail "port $port on every address"
done
effect="$(curl -sf http://127.0.0.1:3592/api/check/resources -d @"$SCRIPT_DIR/check.json" | jq -r '.results[0].actions.read')"
[ "$effect" = EFFECT_ALLOW ] || fail "unexpected decision"
`;

function scriptWith(from: string, to: string): string {
  expect(D7_SCRIPT).toContain(from);
  return D7_SCRIPT.replace(from, to);
}

describe('the script reader', () => {
  it('expands variables, keeps $(...) whole and finds the sidecar image and container', () => {
    expect(expand('"$A" ${B:-x} ${C}', new Map([['A', '1']]))).toBe('"1" x $C');
    expect(shellWords('a "b c" $(d "e f") \'g\'')).toEqual(['a', 'b c', '$(d "e f")', 'g']);
    expect([...sidecarImages(D7_SCRIPT)]).toEqual(['tayzu-cerbos-sidecar:smoke']);
    expect([...sidecarContainers(D7_SCRIPT)]).toEqual(['tayzu-smoke-cerbos']);
  });

  it('reads an image id captured from docker build -q and a container id captured from docker run -d', () => {
    const captured = scriptWith(
      'docker build -f "$REPO_ROOT/config/cerbos/Dockerfile" \\\n  -t "$SIDECAR_IMAGE" "$REPO_ROOT"',
      'SIDECAR_IMAGE="$(docker build -q -f "$REPO_ROOT/config/cerbos/Dockerfile" "$REPO_ROOT")"',
    ).replace('SIDECAR_IMAGE="${SMOKE_SIDECAR_IMAGE:-tayzu-cerbos-sidecar:smoke}"\n', '');
    expect(sidecarImages(captured).size).toBe(1);
    expect(checkBuildsSidecar(captured)).toEqual([]);
    expect(checkCompilesPolicies(captured)).toEqual([]);
    expect(checkRunsAsNonRoot(captured)).toEqual([]);
  });
});

describe('the smoke checks accept D7 and reject each violation', () => {
  it('accepts the D7 shape', () => {
    expect(checkShape(D7_SCRIPT)).toEqual([]);
    expect(checkNothingSecretPrinted(D7_SCRIPT)).toEqual([]);
    expect(checkBuildsSidecar(D7_SCRIPT)).toEqual([]);
    expect(checkCompilesPolicies(D7_SCRIPT)).toEqual([]);
    expect(checkAnswersCheck(D7_SCRIPT)).toEqual([]);
    expect(checkRunsAsNonRoot(D7_SCRIPT)).toEqual([]);
    expect(checkLoopbackOnly(D7_SCRIPT)).toEqual([]);
  });

  it('shape: no pipefail, set -x or set +e', () => {
    expect(checkShape(scriptWith('set -euo pipefail', 'set -eu'))).not.toEqual([]);
    expect(
      checkShape(scriptWith('set -euo pipefail', 'set -euxo pipefail\nset -euo pipefail')),
    ).not.toEqual([]);
    expect(checkShape(scriptWith('trap cleanup EXIT', 'trap cleanup EXIT\nset +e'))).not.toEqual(
      [],
    );
  });

  it('printing: a database URL, a secret or a postgres:// string', () => {
    const url = scriptWith('trap cleanup EXIT', 'trap cleanup EXIT\necho "url: $DATABASE_URL"');
    expect(checkNothingSecretPrinted(url)).not.toEqual([]);
    const secret = scriptWith(
      'trap cleanup EXIT',
      'trap cleanup EXIT\nprintf "%s" "${API_SECRET}"',
    );
    expect(checkNothingSecretPrinted(secret)).not.toEqual([]);
    const literal = scriptWith(
      'trap cleanup EXIT',
      'trap cleanup EXIT\nfail "postgres://u:p@h/db"',
    );
    expect(checkNothingSecretPrinted(literal)).not.toEqual([]);
  });

  it('build: another Dockerfile, or no image name', () => {
    expect(checkBuildsSidecar(scriptWith('config/cerbos/Dockerfile', 'Dockerfile'))).not.toEqual(
      [],
    );
    expect(checkBuildsSidecar(scriptWith('-t "$SIDECAR_IMAGE" ', ''))).not.toEqual([]);
  });

  it("compile: none, CI's pinned image instead of the built one, or the repository's policies mounted", () => {
    expect(
      checkCompilesPolicies(scriptWith('docker run --rm "$SIDECAR_IMAGE" compile /policies', '')),
    ).not.toEqual([]);
    const pinned = scriptWith(
      'docker run --rm "$SIDECAR_IMAGE" compile /policies',
      `docker run --rm ghcr.io/cerbos/cerbos@sha256:${'c'.repeat(64)} compile /policies`,
    );
    expect(checkCompilesPolicies(pinned)).not.toEqual([]);
    const mounted = scriptWith(
      'docker run --rm "$SIDECAR_IMAGE" compile',
      'docker run --rm -v "$REPO_ROOT/policies:/policies:ro" "$SIDECAR_IMAGE" compile',
    );
    expect(checkCompilesPolicies(mounted)).not.toEqual([]);
  });

  it('check: a health request only, a non-loopback address, or no decision read', () => {
    const health = scriptWith('/api/check/resources', '/_cerbos/health');
    expect(checkAnswersCheck(health)).not.toEqual([]);
    const remote = scriptWith('http://127.0.0.1:3592/api', 'http://cerbos.example:3592/api');
    expect(checkAnswersCheck(remote)).not.toEqual([]);
    const noDecision = scriptWith(
      '[ "$effect" = EFFECT_ALLOW ] || fail "unexpected decision"',
      '[ -n "$effect" ]',
    );
    expect(checkAnswersCheck(noDecision)).not.toEqual([]);
  });

  it('user: never read, read from another image, or root never rejected', () => {
    const unread = scriptWith(
      `user="$(docker image inspect --format '{{.Config.User}}' "$SIDECAR_IMAGE")"`,
      'user="65532"',
    );
    expect(checkRunsAsNonRoot(unread)).not.toEqual([]);
    const other = scriptWith(
      `--format '{{.Config.User}}' "$SIDECAR_IMAGE"`,
      `--format '{{.Config.User}}' ghcr.io/cerbos/cerbos@sha256:${'c'.repeat(64)}`,
    );
    expect(checkRunsAsNonRoot(other)).not.toEqual([]);
    const accepted = scriptWith(
      '  "" | 0 | 0:* | root | root:*) fail "the sidecar runs as root" ;;',
      '  "") fail "no user" ;;',
    );
    expect(checkRunsAsNonRoot(accepted)).not.toEqual([]);
  });

  it('loopback: one listener only, or no non-loopback evidence', () => {
    expect(
      checkLoopbackOnly(scriptWith('for port in 0E08 0E09; do', 'for port in 0E08; do')),
    ).not.toEqual([]);
    const noListing = scriptWith(
      'listeners="$(docker run --rm --network host busybox cat /proc/net/tcp)"',
      'listeners="$(curl -sf http://127.0.0.1:3593/)"',
    );
    expect(checkLoopbackOnly(noListing)).not.toEqual([]);
  });
});

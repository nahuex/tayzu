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
 * ## Task 2.4: the image serves the API and the web app (design D7)
 *
 * The scenario "The image serves the API and the web app" (`specs/platform-deployment/spec.md`):
 * "GIVEN the image built in CI, started against the local database and the sidecar image,
 * WHEN the health route, an app page and an API route are requested, THEN the health route
 * answers 200, the app page is served with the strict security headers, and the API answers
 * as it does from source." Task 2.4 adds: both images run against the local PostgreSQL with
 * `NODE_ENV=production` and the e2e script's local values, and the script prints no
 * connection string. The checks:
 *
 * - **Built**: a `docker build` of the root `Dockerfile` (`-f` naming it, or no `-f`), with
 *   its image named by `-t` or captured from `-q`, as for the sidecar.
 * - **Run next to the sidecar**: a `docker run` of **that** image with its default command
 *   (no arguments after the image, or `src/main.ts`; job commands are task 2.5's). The API
 *   reaches the built sidecar on loopback: the API joins a sidecar container's network
 *   namespace (`--network container:<sidecar>`), the sidecar joins the API's, or both run
 *   on `--network host`; and the API's `CERBOS_ADDRESS` is `127.0.0.1`, `localhost` or
 *   `[::1]` at the gRPC port 3593.
 * - **Production configuration with the e2e values**: the API run passes `NODE_ENV=production`
 *   and every variable `scripts/ci/e2e.sh` exports before it starts `apps/api`, except the
 *   harness-only ones (`E2E_*`, `NODE_OPTIONS` with its test stub, `NODE_EXTRA_CA_CERTS`,
 *   `MIGRATION_DATABASE_URL`, and the listener's `PORT` and `HOST`, which are transport);
 *   where the e2e value is a literal (no `$`), the smoke value is the same literal.
 *   Variables are read from `-e`/`--env` (`NAME=value`, or `NAME` with the script's
 *   assignment of it, or none when it comes from the job's environment) and, with
 *   `--env-file`, from the script's `NAME=value` lines.
 * - **The image's own web build**: the API run mounts nothing (`-v`, `--volume`, `--mount`)
 *   and does not override `WEB_DIST_DIR`, so the page served is the one baked into the image.
 * - **Requests**: a request is an `http(s)://` URL of the API (a loopback host, or a host the
 *   shell computes, `$NAME`; never the sidecar's ports 3592 and 3593). Its checks are the
 *   code lines from the request up to the next URL (at most eight), plus the bodies of the
 *   shell functions and the multi-line quoted values those lines name.
 *   - `/healthz`: the checks compare against `200`.
 *   - An app page (a path `isSpaPath` of `spa-paths.ts` accepts): the checks compare against
 *     `200`, read `Content-Security-Policy` and `Strict-Transport-Security`, and require the
 *     strict self-only policy (`default-src 'self'`, `003` D10).
 *   - An API route: anonymous `GET /v1/blueprints` (or `/v1/me`, the same uniform answer),
 *     which from source answers `401` with the code `CATALOG_CONTEXT_REQUIRED`
 *     (`headers.int.test.ts`, `me-route.http.int.test.ts`); the checks compare against both.
 * - **No connection string printed**: besides the shared check, the API container's
 *   environment is never dumped (`docker inspect` of the API image or container without
 *   `--format`, or with a format reading `.Config.Env`; `env` or `printenv` in it).
 * - **Docker missing**: the script checks Docker (`docker info`, `docker version` or
 *   `command -v docker`) before it builds anything, and that check fails the run, with no
 *   SKIP, under `GITHUB_ACTIONS=true` (the `cannot_run` pattern).
 *
 * The self-tests at the end prove on an inline script that each check accepts a script
 * of the D7 shape and rejects its violation.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { isSpaPath } from './spa-paths.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT_PATH = join(repoRoot, 'scripts', 'ci', 'image-smoke.sh');
const E2E_SCRIPT_PATH = join(repoRoot, 'scripts', 'ci', 'e2e.sh');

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
// Task 2.4: the application image and its containers.
// ---------------------------------------------------------------------------

/** A `-f` value as a path from the repository root: `$REPO_ROOT/` and `./` dropped. */
function fromRepoRoot(file: string): string {
  return file.replace(/^\$\{?REPO_ROOT\}?\//, '').replace(/^\.\//, '');
}

/** The `docker build` calls of the root `Dockerfile`: `-f` naming it, or no `-f` at all. */
function apiBuilds(text: string): DockerCall[] {
  return dockerCalls(text).filter((call) => {
    if (call.subcommand !== 'build') return false;
    const files = optionValues(call.words, ['-f', '--file']);
    return files.length === 0 || files.some((file) => fromRepoRoot(file) === 'Dockerfile');
  });
}

/** The built application image's references: its `-t` tags, or the variable `-q` output went to. */
function apiImages(text: string): Set<string> {
  const images = new Set<string>();
  for (const build of apiBuilds(text)) {
    for (const tag of optionValues(build.words, ['-t', '--tag'])) images.add(tag);
    const quiet = build.words.includes('-q') || build.words.includes('--quiet');
    if (quiet && build.capturedBy !== undefined) images.add(capturedReference(build.capturedBy));
  }
  images.delete('');
  return images;
}

interface ImageRun {
  call: DockerCall;
  options: string[];
  args: string[];
}

/**
 * The `docker run` calls of the built application image with its default command: nothing
 * after the image, or `src/main.ts`. A job command (task 2.5) is not the API.
 */
function apiServerRuns(text: string): ImageRun[] {
  const images = apiImages(text);
  return dockerCalls(text)
    .filter((call) => call.subcommand === 'run')
    .flatMap((call) => {
      const at = call.words.findIndex((word) => images.has(word));
      if (at === -1) return [];
      // Redirections (`>/dev/null`, `2>&1`) are the shell's, not the container's arguments.
      const args = call.words.slice(at + 1).filter((word) => !/^(?:\d*[<>]|&>)/.test(word));
      return args.length === 0 || args.includes('src/main.ts')
        ? [{ call, options: call.words.slice(0, at), args }]
        : [];
    });
}

/** The containers started from the built application image: `--name` values and captured ids. */
function apiContainers(text: string): Set<string> {
  const containers = new Set<string>();
  for (const { call, options } of apiServerRuns(text)) {
    for (const name of optionValues(options, ['--name'])) containers.add(name);
    if (call.capturedBy !== undefined) containers.add(capturedReference(call.capturedBy));
  }
  containers.delete('');
  return containers;
}

function networksOf(options: readonly string[]): string[] {
  return optionValues(options, ['--network', '--net']);
}

/**
 * The environment an API run passes: `-e`/`--env NAME=value`, `-e NAME` (the script's
 * assignment of NAME, or `undefined` when it comes from the job's environment) and, with
 * `--env-file`, the script's `NAME=value` lines. A name maps to its expanded value.
 */
function apiRunEnv(text: string, run: ImageRun): Map<string, string | undefined> {
  const values = assignments(text);
  const env = new Map<string, string | undefined>();
  const fromScript = (name: string): string | undefined => {
    const value = values.get(name);
    return value === undefined ? undefined : expand(value, values);
  };
  for (const entry of optionValues(run.options, ['-e', '--env'])) {
    const eq = entry.indexOf('=');
    if (eq === -1) env.set(entry, fromScript(entry));
    else env.set(entry.slice(0, eq), entry.slice(eq + 1));
  }
  if (optionValues(run.options, ['--env-file']).length > 0) {
    for (const name of values.keys()) {
      if (!env.has(name)) env.set(name, fromScript(name));
    }
  }
  return env;
}

/**
 * The variables `scripts/ci/e2e.sh` exports before it starts `apps/api`, without the
 * harness-only ones, with their value when it is a literal (no `$`).
 */
const E2E_HARNESS_ONLY = new Set([
  'NODE_OPTIONS',
  'NODE_EXTRA_CA_CERTS',
  'MIGRATION_DATABASE_URL',
  'PORT',
  'HOST',
  'WEB_DIST_DIR',
]);

function e2eApiValues(e2e: string): Map<string, string | undefined> {
  const lines = codeLines(e2e);
  const start = lines.findIndex((line) => /--filter\s+@tayzu\/api\s+start\b/.test(line));
  expect(start, 'scripts/ci/e2e.sh starts apps/api with pnpm --filter @tayzu/api start').not.toBe(
    -1,
  );
  const values = assignments(e2e);
  const result = new Map<string, string | undefined>();
  for (const line of lines.slice(0, start)) {
    const match = /^\s*export\s+([A-Za-z_][A-Za-z0-9_]*)(?:=(.*))?$/.exec(line);
    const name = match?.[1];
    if (name === undefined || name.startsWith('E2E_') || E2E_HARNESS_ONLY.has(name)) continue;
    if (result.has(name)) continue;
    const raw =
      match?.[2] === undefined ? values.get(name) : match[2].trim().replace(/^(["'])(.*)\1$/, '$2');
    result.set(name, raw === undefined || raw.includes('$') ? undefined : raw);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Task 2.4: the requests the script sends to the API, and what it checks.
// ---------------------------------------------------------------------------

/** The shell functions the script defines, by name, with their bodies. */
function functionBodies(text: string): Map<string, string> {
  const code = codeLines(text).join('\n');
  const bodies = new Map<string, string>();
  for (const match of code.matchAll(/^\s*(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\)\s*\{/gm)) {
    const name = match[1];
    if (name === undefined) continue;
    const open = match.index + match[0].length - 1;
    let depth = 0;
    let end = code.length;
    for (let i = open; i < code.length; i += 1) {
      if (code.charAt(i) === '{') depth += 1;
      else if (code.charAt(i) === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    bodies.set(name, code.slice(open + 1, end));
  }
  return bodies;
}

/** The quoted value of `NAME='…'` or `NAME="…"`, across lines, if the script assigns one. */
function quotedValue(text: string, name: string): string | undefined {
  const match = new RegExp(
    `(?:^|\\n)\\s*(?:(?:readonly|local|export)\\s+)?${name}=(['"])([\\s\\S]*?)\\1`,
  ).exec(text);
  return match?.[2];
}

/**
 * A snippet with what it names: the bodies of the shell functions it calls and the quoted
 * values of the variables it reads, followed twice (a helper that calls a helper).
 */
function withDefinitions(text: string, snippet: string): string {
  const bodies = functionBodies(text);
  let result = snippet;
  const seen = new Set<string>();
  for (let depth = 0; depth < 3; depth += 1) {
    let added = '';
    for (const [name, body] of bodies) {
      if (seen.has(`f:${name}`) || !new RegExp(`(?:^|[^\\w-])${name}(?![\\w-])`).test(result)) {
        continue;
      }
      seen.add(`f:${name}`);
      added += `\n${body}`;
    }
    for (const match of result.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)) {
      const name = match[1] ?? '';
      if (seen.has(`v:${name}`)) continue;
      seen.add(`v:${name}`);
      const value = quotedValue(text, name);
      if (value !== undefined) added += `\n${value}`;
    }
    if (added === '') break;
    result += added;
  }
  return result;
}

const URL_PATTERN = /https?:\/\/([^\s"'/]+)(\/[^\s"'?#)]*)?/g;
const SIDECAR_PORTS = new Set(['3592', '3593']);

/** A URL authority of the API: a loopback host or one the shell computes, never the sidecar's ports. */
function isApiAuthority(authority: string): boolean {
  const match = /^(\[[^\]]*\]|[^:]+)(?::(.+))?$/.exec(authority);
  const host = match?.[1] ?? '';
  const port = match?.[2];
  if (port !== undefined && SIDECAR_PORTS.has(port)) return false;
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host.startsWith('$');
}

interface ApiRequest {
  /** The request's path (`/` when the URL has none). */
  path: string;
  /** The code lines from the request up to the next URL (at most eight), with their definitions. */
  checks: string;
}

function apiRequests(text: string): ApiRequest[] {
  const values = assignments(text);
  const lines = codeLines(text).map((line) => expand(line, values));
  const urls = lines.map((line) => [...line.matchAll(URL_PATTERN)]);
  const requests: ApiRequest[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    let end = i + 1;
    while (end < lines.length && end < i + 8 && (urls[end] ?? []).length === 0) end += 1;
    const checks = withDefinitions(text, lines.slice(i, end).join('\n'));
    for (const url of urls[i] ?? []) {
      if (!isApiAuthority(url[1] ?? '')) continue;
      requests.push({ path: url[2] ?? '/', checks });
    }
  }
  return requests;
}

const API_ROUTE_PATHS = new Set(['/v1/blueprints', '/v1/me']);

// ---------------------------------------------------------------------------
// Task 2.4: checks, each returning its problems.
// ---------------------------------------------------------------------------

function checkBuildsApi(text: string): string[] {
  if (apiBuilds(text).length === 0) return ['no docker build of the root Dockerfile'];
  if (apiImages(text).size === 0) {
    return ['the application build names no image (-t, or -q captured into a variable)'];
  }
  return [];
}

function checkRunsApiNextToSidecar(text: string): string[] {
  const runs = apiServerRuns(text);
  if (runs.length === 0) {
    return ['the built application image is never run with its default command'];
  }
  const sidecars = sidecarContainers(text);
  const apis = apiContainers(text);
  const sidecarNetworks = sidecarRuns(text).flatMap(({ options }) => networksOf(options));
  const problems: string[] = [];
  const shared = runs.some(({ options }) => {
    const networks = networksOf(options);
    return (
      networks.some(
        (network) => network.startsWith('container:') && sidecars.has(network.slice(10)),
      ) ||
      sidecarNetworks.some(
        (network) => network.startsWith('container:') && apis.has(network.slice(10)),
      ) ||
      (networks.includes('host') && sidecarNetworks.includes('host'))
    );
  });
  if (!shared) {
    problems.push(
      "the API does not share the built sidecar's network namespace (--network container:<sidecar>, the sidecar in the API's, or both on host)",
    );
  }
  const loopback = runs.some((run) =>
    /^(?:127\.0\.0\.1|localhost|\[::1\]):3593$/.test(
      apiRunEnv(text, run).get('CERBOS_ADDRESS') ?? '',
    ),
  );
  if (!loopback) {
    problems.push("the API's CERBOS_ADDRESS is not the sidecar on loopback at 3593");
  }
  return problems;
}

function checkProductionWithE2eValues(text: string, e2e: string): string[] {
  const runs = apiServerRuns(text);
  if (runs.length === 0) return ['the built application image is never run'];
  const expected = e2eApiValues(e2e);
  const problemsOf = (run: ImageRun): string[] => {
    const env = apiRunEnv(text, run);
    const problems: string[] = [];
    if (env.get('NODE_ENV') !== 'production') problems.push('NODE_ENV is not production');
    for (const [name, value] of expected) {
      if (!env.has(name)) problems.push(`${name} is not passed to the API`);
      else if (value !== undefined && env.get(name) !== value) {
        problems.push(`${name} is not the e2e script's value ${value}`);
      }
    }
    return problems;
  };
  const all = runs.map(problemsOf);
  return all.some((problems) => problems.length === 0) ? [] : (all[0] ?? []);
}

function checksServeBakedWebBuild(text: string): string[] {
  const problems: string[] = [];
  for (const run of apiServerRuns(text)) {
    if (
      run.options.some(
        (word) =>
          word === '-v' ||
          word === '--volume' ||
          word === '--mount' ||
          /^(?:-v|--volume|--mount)=/.test(word),
      )
    ) {
      problems.push(`the API run mounts a volume: ${run.call.line.trim()}`);
    }
    if (apiRunEnv(text, run).has('WEB_DIST_DIR')) {
      problems.push("the API run overrides the image's WEB_DIST_DIR");
    }
  }
  return problems;
}

function checkHealthz(text: string): string[] {
  const requests = apiRequests(text).filter((request) => request.path === '/healthz');
  if (requests.length === 0) return ['no request to the API at /healthz'];
  return requests.some((request) => /\b200\b/.test(request.checks))
    ? []
    : ['the /healthz answer is never compared against 200'];
}

function checkAppPage(text: string): string[] {
  const requests = apiRequests(text).filter((request) => isSpaPath(request.path));
  if (requests.length === 0) return ['no request to the API for an app page'];
  const problemsOf = (checks: string): string[] => {
    const problems: string[] = [];
    if (!/\b200\b/.test(checks)) problems.push('the app page answer is never compared against 200');
    if (!/content-security-policy/i.test(checks)) {
      problems.push('the app page is not checked for Content-Security-Policy');
    }
    if (!/default-src 'self'/.test(checks)) {
      problems.push("the app page's policy is not checked as the strict default-src 'self'");
    }
    if (!/strict-transport-security/i.test(checks)) {
      problems.push('the app page is not checked for Strict-Transport-Security');
    }
    return problems;
  };
  const all = requests.map((request) => problemsOf(request.checks));
  return all.some((problems) => problems.length === 0) ? [] : (all[0] ?? []);
}

function checkApiRoute(text: string): string[] {
  const requests = apiRequests(text).filter((request) => API_ROUTE_PATHS.has(request.path));
  if (requests.length === 0) return ['no request to the API at /v1/blueprints or /v1/me'];
  return requests.some(
    (request) =>
      /\b401\b/.test(request.checks) && /\bCATALOG_CONTEXT_REQUIRED\b/.test(request.checks),
  )
    ? []
    : ['the API route answer is not compared against 401 CATALOG_CONTEXT_REQUIRED, as from source'];
}

function checkNoApiEnvironmentDump(text: string): string[] {
  const references = new Set([...apiImages(text), ...apiContainers(text)]);
  const problems: string[] = [];
  for (const call of dockerCalls(text)) {
    if (!call.words.some((word) => references.has(word))) continue;
    if (call.subcommand === 'inspect') {
      const formats = optionValues(call.words, ['-f', '--format']);
      if (formats.length === 0 || formats.some((format) => /\bEnv\b/.test(format))) {
        problems.push(`dumps the API's environment: ${call.line.trim()}`);
      }
    }
    if (
      (call.subcommand === 'exec' || call.subcommand === 'run') &&
      call.words.some((word) => word === 'env' || word === 'printenv')
    ) {
      problems.push(`prints the API's environment: ${call.line.trim()}`);
    }
  }
  return problems;
}

const SKIPS = /\bskip\b|\bexit\s+(?:77|"?\$\{?SKIP_EXIT_CODE\}?"?)/;
const FAILS = /(?:^|[^\w-])fail(?![\w-])|\bexit\s+(?!0\b|77\b)[1-9]\d*\b/;

function checkDockerMissingFailsInCi(text: string): string[] {
  const lines = codeLines(text);
  const guard = lines.findIndex((line) =>
    /\bdocker\s+(?:info|version)\b|\bcommand\s+-v\s+docker\b/.test(line),
  );
  if (guard === -1) return ['the script never checks that Docker is available'];
  const problems: string[] = [];
  const firstBuild = lines.findIndex((line) =>
    /\bdocker\s+(?:buildx\s+|image\s+)?build\b/.test(line),
  );
  if (firstBuild !== -1 && firstBuild < guard) {
    problems.push('the Docker check comes after a docker build');
  }
  const consequence = withDefinitions(text, lines.slice(guard, guard + 3).join('\n'));
  if (!SKIPS.test(consequence)) {
    if (!FAILS.test(consequence)) problems.push('a missing Docker does not fail the run');
    return problems;
  }
  const bodies = [lines.slice(guard, guard + 3).join('\n'), ...functionBodies(text).values()];
  const ciFails = bodies.some((body) => {
    if (!consequence.includes(body)) return false;
    const at = body.indexOf('GITHUB_ACTIONS');
    // A SKIP before the CI test happens in CI too.
    if (at === -1 || SKIPS.test(body.slice(0, at))) return false;
    const rest = body.slice(at);
    const skipAt = rest.search(SKIPS);
    return FAILS.test(skipAt === -1 ? rest : rest.slice(0, skipAt));
  });
  if (!ciFails) {
    problems.push('a missing Docker is a SKIP in CI: it must fail under GITHUB_ACTIONS=true');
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

describe('image-smoke.sh: The image serves the API and the web app (046 task 2.4, design D7)', () => {
  function e2e(): string {
    return readFileSync(E2E_SCRIPT_PATH, 'utf8');
  }

  it('GIVEN the image built in CI: builds the application image from the root Dockerfile', () => {
    expect(checkBuildsApi(script())).toEqual([]);
  });

  it('GIVEN it is started against the sidecar image: the built API runs with its default command in the network namespace of the built sidecar, reaching it on loopback', () => {
    expect(checkRunsApiNextToSidecar(script())).toEqual([]);
  });

  it("GIVEN it is started against the local database: the API runs with NODE_ENV=production and the e2e script's local values", () => {
    const expected = e2eApiValues(e2e());
    // Guards that the e2e script was read: its API configuration, not an empty list.
    expect(expected.get('NODE_ENV')).toBe('production');
    for (const name of [
      'DATABASE_URL',
      'AUTH_DATABASE_URL',
      'CERBOS_ADDRESS',
      'BETTER_AUTH_SECRETS',
    ]) {
      expect(expected.has(name), name).toBe(true);
    }
    expect(checkProductionWithE2eValues(script(), e2e())).toEqual([]);
  });

  it("the web app served is the image's own build: no volume and no WEB_DIST_DIR override", () => {
    expect(apiServerRuns(script()).length).toBeGreaterThan(0);
    expect(checksServeBakedWebBuild(script())).toEqual([]);
  });

  it('WHEN the health route is requested THEN it answers 200', () => {
    expect(checkHealthz(script())).toEqual([]);
  });

  it('WHEN an app page is requested THEN it is served (200) with the strict security headers: the self-only CSP and HSTS', () => {
    expect(checkAppPage(script())).toEqual([]);
  });

  it('WHEN an API route is requested THEN it answers as it does from source: anonymous GET /v1/blueprints is the uniform 401 CATALOG_CONTEXT_REQUIRED', () => {
    expect(checkApiRoute(script())).toEqual([]);
  });

  it("prints no connection string: the API container's environment is never dumped", () => {
    expect(apiServerRuns(script()).length).toBeGreaterThan(0);
    expect(checkNothingSecretPrinted(script())).toEqual([]);
    expect(checkNoApiEnvironmentDump(script())).toEqual([]);
  });

  it('fails, with no SKIP, in CI when Docker is missing, before it builds anything', () => {
    expect(checkDockerMissingFailsInCi(script())).toEqual([]);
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

// ---------------------------------------------------------------------------
// Self-tests of task 2.4: the D7 script with an API section.
// ---------------------------------------------------------------------------

const DOCKER_GUARD = `cannot_run() {
  if [ "\${GITHUB_ACTIONS:-}" = "true" ]; then
    fail "$*"
  fi
  skip "image-smoke: $*"
}
if ! docker info >/dev/null 2>&1; then
  cannot_run "docker is not available"
fi
`;

const API_SECTION = `
API_IMAGE="\${SMOKE_API_IMAGE:-tayzu-api:smoke}"
API="tayzu-smoke-api"
API_PORT=3000
API_URL="http://127.0.0.1:\${API_PORT}"

docker build -f "$REPO_ROOT/Dockerfile" -t "$API_IMAGE" "$REPO_ROOT"

docker run -d --name "$API" --network "container:$SIDECAR" \\
  -e NODE_ENV=production \\
  -e DATABASE_URL -e AUTH_DATABASE_URL \\
  -e CERBOS_ADDRESS="127.0.0.1:3593" \\
  -e BETTER_AUTH_SECRETS -e IDENTITY_TOKEN_HMAC_SECRET \\
  -e BETTER_AUTH_URL="https://localhost:8443" -e ALLOWED_ORIGINS="https://localhost:8443" \\
  -e TRUST_PROXY_HOPS=1 -e TRUST_PROXY_CIDRS="127.0.0.1/32,::1/128" \\
  -e INVITATION_LINK_BASE_URL="https://localhost:8443" \\
  -e PASSWORD_RESET_LINK_BASE_URL="https://localhost:8443" \\
  -e MOUNT_IDENTITY_ROUTES=true -e EMAIL_PROVIDER=none \\
  -e VISMA_CONNECT_DISCOVERY_URL="https://127.0.0.1:8444/.well-known/openid-configuration" \\
  -e VISMA_CONNECT_CLIENT_ID=tayzu-e2e -e VISMA_CONNECT_CLIENT_SECRET \\
  -e TAYZU_TELEMETRY_DISABLED=true -e PORT="$API_PORT" -e HOST=127.0.0.1 \\
  "$API_IMAGE" >/dev/null

in_api_netns() { docker run --rm --network "container:$SIDECAR" curlimages/curl "$@"; }

status="$(in_api_netns -s -o /dev/null -w '%{http_code}' "$API_URL/healthz")"
[ "$status" = 200 ] || fail "/healthz answered $status"

headers="$(in_api_netns -s -D - -o /dev/null "$API_URL/catalog")"
grep -q '^HTTP/1.1 200' <<<"$headers" || fail "the app page did not answer 200"
grep -qi "^content-security-policy: default-src 'self';" <<<"$headers" || fail "no strict CSP"
grep -qi '^strict-transport-security: max-age=' <<<"$headers" || fail "no HSTS"

answer="$(in_api_netns -s -w '\\n%{http_code}' "$API_URL/v1/blueprints")"
[ "$(tail -n 1 <<<"$answer")" = 401 ] || fail "GET /v1/blueprints is not 401"
grep -q '"code":"CATALOG_CONTEXT_REQUIRED"' <<<"$answer" || fail "not CATALOG_CONTEXT_REQUIRED"
`;

const D7_API_SCRIPT =
  D7_SCRIPT.replace('trap cleanup EXIT\n', `trap cleanup EXIT\n${DOCKER_GUARD}`) + API_SECTION;

function apiScriptWith(from: string, to: string): string {
  expect(D7_API_SCRIPT).toContain(from);
  return D7_API_SCRIPT.replace(from, to);
}

describe('the API section reader', () => {
  it('finds the application image, its server run and container, and the e2e values', () => {
    expect([...apiImages(D7_API_SCRIPT)]).toEqual(['tayzu-api:smoke']);
    expect(apiServerRuns(D7_API_SCRIPT)).toHaveLength(1);
    expect([...apiContainers(D7_API_SCRIPT)]).toEqual(['tayzu-smoke-api']);
    const run = apiServerRuns(D7_API_SCRIPT)[0];
    expect(run).toBeDefined();
    if (run === undefined) return;
    const env = apiRunEnv(D7_API_SCRIPT, run);
    expect(env.get('NODE_ENV')).toBe('production');
    expect(env.get('CERBOS_ADDRESS')).toBe('127.0.0.1:3593');
    expect(env.has('DATABASE_URL')).toBe(true);
    expect(env.get('DATABASE_URL')).toBeUndefined();
    const e2e = e2eApiValues(readFileSync(E2E_SCRIPT_PATH, 'utf8'));
    expect(e2e.get('TRUST_PROXY_CIDRS')).toBe('127.0.0.1/32,::1/128');
    expect(e2e.has('PORT') || e2e.has('HOST') || e2e.has('WEB_DIST_DIR')).toBe(false);
    expect([...e2e.keys()].some((name) => name.startsWith('E2E_'))).toBe(false);
  });

  it('reads the requests the script sends to the API, never the sidecar', () => {
    const paths = apiRequests(D7_API_SCRIPT).map((request) => request.path);
    expect(paths).toContain('/healthz');
    expect(paths).toContain('/catalog');
    expect(paths).toContain('/v1/blueprints');
    expect(paths).not.toContain('/api/check/resources');
  });

  it('accepts a sidecar in the API namespace, both on host, an --env-file and a captured -q build', () => {
    const reversed = apiScriptWith(
      ' --network "container:$SIDECAR" \\\n  -e NODE_ENV',
      ' \\\n  -e NODE_ENV',
    ).replace(
      'docker run -d --name "$SIDECAR" --network host "$SIDECAR_IMAGE"',
      'docker run -d --name "$SIDECAR" --network "container:$API" "$SIDECAR_IMAGE"',
    );
    expect(checkRunsApiNextToSidecar(reversed)).toEqual([]);
    const host = apiScriptWith(
      '--network "container:$SIDECAR" \\\n  -e NODE_ENV',
      '--network host \\\n  -e NODE_ENV',
    );
    expect(checkRunsApiNextToSidecar(host)).toEqual([]);
    const envFile = apiScriptWith(
      '  -e NODE_ENV=production \\\n',
      '  --env-file "$SCRIPT_DIR/api.env" \\\n',
    ).replace(
      'API_PORT=3000\n',
      'API_PORT=3000\ncat >"$SCRIPT_DIR/api.env" <<ENV\nNODE_ENV=production\nENV\n',
    );
    expect(checkProductionWithE2eValues(envFile, readFileSync(E2E_SCRIPT_PATH, 'utf8'))).toEqual(
      [],
    );
    const quiet = apiScriptWith(
      'docker build -f "$REPO_ROOT/Dockerfile" -t "$API_IMAGE" "$REPO_ROOT"',
      'API_IMAGE="$(docker build -q "$REPO_ROOT")"',
    ).replace('API_IMAGE="${SMOKE_API_IMAGE:-tayzu-api:smoke}"\n', '');
    expect(checkBuildsApi(quiet)).toEqual([]);
    expect(apiServerRuns(quiet)).toHaveLength(1);
  });
});

describe('the task 2.4 checks accept D7 and reject each violation', () => {
  const e2e = (): string => readFileSync(E2E_SCRIPT_PATH, 'utf8');

  it('accepts the D7 shape with its API section', () => {
    expect(checkShape(D7_API_SCRIPT)).toEqual([]);
    expect(checkNothingSecretPrinted(D7_API_SCRIPT)).toEqual([]);
    expect(checkBuildsSidecar(D7_API_SCRIPT)).toEqual([]);
    expect(checkBuildsApi(D7_API_SCRIPT)).toEqual([]);
    expect(checkRunsApiNextToSidecar(D7_API_SCRIPT)).toEqual([]);
    expect(checkProductionWithE2eValues(D7_API_SCRIPT, e2e())).toEqual([]);
    expect(checksServeBakedWebBuild(D7_API_SCRIPT)).toEqual([]);
    expect(checkHealthz(D7_API_SCRIPT)).toEqual([]);
    expect(checkAppPage(D7_API_SCRIPT)).toEqual([]);
    expect(checkApiRoute(D7_API_SCRIPT)).toEqual([]);
    expect(checkNoApiEnvironmentDump(D7_API_SCRIPT)).toEqual([]);
    expect(checkDockerMissingFailsInCi(D7_API_SCRIPT)).toEqual([]);
  });

  it('rejects the D7 sidecar-only script on every API check', () => {
    expect(checkBuildsApi(D7_SCRIPT)).not.toEqual([]);
    expect(checkRunsApiNextToSidecar(D7_SCRIPT)).not.toEqual([]);
    expect(checkProductionWithE2eValues(D7_SCRIPT, e2e())).not.toEqual([]);
    expect(checkHealthz(D7_SCRIPT)).not.toEqual([]);
    expect(checkAppPage(D7_SCRIPT)).not.toEqual([]);
    expect(checkApiRoute(D7_SCRIPT)).not.toEqual([]);
    expect(checkDockerMissingFailsInCi(D7_SCRIPT)).not.toEqual([]);
  });

  it('build: only the sidecar Dockerfile, or no image name', () => {
    expect(
      checkBuildsApi(
        apiScriptWith('docker build -f "$REPO_ROOT/Dockerfile" -t "$API_IMAGE" "$REPO_ROOT"', ''),
      ),
    ).not.toEqual([]);
    expect(
      checkBuildsApi(apiScriptWith('-t "$API_IMAGE" "$REPO_ROOT"', '"$REPO_ROOT"')),
    ).not.toEqual([]);
  });

  it('run: a job command only, its own namespace, another container, or Cerbos off loopback', () => {
    const job = apiScriptWith(
      '"$API_IMAGE" >/dev/null',
      '"$API_IMAGE" --import tsx scripts/purge.ts',
    );
    expect(checkRunsApiNextToSidecar(job)).not.toEqual([]);
    const own = apiScriptWith(
      '--network "container:$SIDECAR" \\\n  -e NODE_ENV',
      '\\\n  -e NODE_ENV',
    );
    expect(checkRunsApiNextToSidecar(own)).not.toEqual([]);
    const other = apiScriptWith(
      '--network "container:$SIDECAR" \\\n  -e NODE_ENV',
      '--network "container:tayzu-ci-cerbos" \\\n  -e NODE_ENV',
    );
    expect(checkRunsApiNextToSidecar(other)).not.toEqual([]);
    const remote = apiScriptWith('CERBOS_ADDRESS="127.0.0.1:3593"', 'CERBOS_ADDRESS="cerbos:3593"');
    expect(checkRunsApiNextToSidecar(remote)).not.toEqual([]);
  });

  it("configuration: not production, a variable missing, or a literal other than the e2e script's", () => {
    expect(
      checkProductionWithE2eValues(
        apiScriptWith('-e NODE_ENV=production', '-e NODE_ENV=development'),
        e2e(),
      ),
    ).not.toEqual([]);
    expect(
      checkProductionWithE2eValues(apiScriptWith('-e BETTER_AUTH_SECRETS ', ''), e2e()),
    ).not.toEqual([]);
    expect(
      checkProductionWithE2eValues(apiScriptWith('-e AUTH_DATABASE_URL', ''), e2e()),
    ).not.toEqual([]);
    expect(
      checkProductionWithE2eValues(
        apiScriptWith('TRUST_PROXY_HOPS=1', 'TRUST_PROXY_HOPS=2'),
        e2e(),
      ),
    ).not.toEqual([]);
  });

  it('web build: a mounted dist, or WEB_DIST_DIR overridden', () => {
    const mounted = apiScriptWith(
      '-e NODE_ENV=production',
      '-v "$REPO_ROOT/apps/web/dist:/app/web-dist:ro" -e NODE_ENV=production',
    );
    expect(checksServeBakedWebBuild(mounted)).not.toEqual([]);
    const overridden = apiScriptWith(
      '-e NODE_ENV=production',
      '-e WEB_DIST_DIR=/tmp/dist -e NODE_ENV=production',
    );
    expect(checksServeBakedWebBuild(overridden)).not.toEqual([]);
  });

  it('health: never compared against 200, or only the sidecar health route', () => {
    const unchecked = apiScriptWith(
      '[ "$status" = 200 ] || fail "/healthz answered $status"',
      '[ -n "$status" ]',
    );
    expect(checkHealthz(unchecked)).not.toEqual([]);
    const sidecar = apiScriptWith('"$API_URL/healthz"', '"http://127.0.0.1:3592/_cerbos/health"');
    expect(checkHealthz(sidecar)).not.toEqual([]);
  });

  it('app page: no CSP, a CSP that is not self-only, no HSTS, no 200, or a non-app path', () => {
    const noCsp = apiScriptWith(
      `grep -qi "^content-security-policy: default-src 'self';" <<<"$headers" || fail "no strict CSP"\n`,
      '',
    );
    expect(checkAppPage(noCsp)).not.toEqual([]);
    const loose = apiScriptWith(
      `"^content-security-policy: default-src 'self';"`,
      '"^content-security-policy: "',
    );
    expect(checkAppPage(loose)).not.toEqual([]);
    const noHsts = apiScriptWith(
      `grep -qi '^strict-transport-security: max-age=' <<<"$headers" || fail "no HSTS"\n`,
      '',
    );
    expect(checkAppPage(noHsts)).not.toEqual([]);
    const no200 = apiScriptWith(
      `grep -q '^HTTP/1.1 200' <<<"$headers" || fail "the app page did not answer 200"\n`,
      '',
    );
    expect(checkAppPage(no200)).not.toEqual([]);
    // The sidecar section's URLs are on the sidecar's ports, so the app page is the only one.
    const asset = apiScriptWith('"$API_URL/catalog"', '"$API_URL/assets/index.js"');
    expect(checkAppPage(asset)).not.toEqual([]);
  });

  it('API route: another status, or the code never compared', () => {
    const status = apiScriptWith('= 401 ] || fail "GET /v1/blueprints is not 401"', '= 200 ]');
    expect(checkApiRoute(status)).not.toEqual([]);
    const code = apiScriptWith(
      `grep -q '"code":"CATALOG_CONTEXT_REQUIRED"' <<<"$answer" || fail "not CATALOG_CONTEXT_REQUIRED"\n`,
      '',
    );
    expect(checkApiRoute(code)).not.toEqual([]);
  });

  it("printing: the database URL echoed, or the API container's environment dumped", () => {
    const echoed = apiScriptWith('API_PORT=3000\n', 'API_PORT=3000\nlog "db: $DATABASE_URL"\n');
    expect(checkNothingSecretPrinted(echoed)).not.toEqual([]);
    const inspected = apiScriptWith('in_api_netns() {', 'docker inspect "$API"\nin_api_netns() {');
    expect(checkNoApiEnvironmentDump(inspected)).not.toEqual([]);
    const env = apiScriptWith(
      'in_api_netns() {',
      `docker inspect --format '{{json .Config.Env}}' "$API_IMAGE"\nin_api_netns() {`,
    );
    expect(checkNoApiEnvironmentDump(env)).not.toEqual([]);
    const printenv = apiScriptWith(
      'in_api_netns() {',
      'docker exec "$API" printenv\nin_api_netns() {',
    );
    expect(checkNoApiEnvironmentDump(printenv)).not.toEqual([]);
    const state = apiScriptWith(
      'in_api_netns() {',
      `docker inspect --format '{{.State.Running}}' "$API"\nin_api_netns() {`,
    );
    expect(checkNoApiEnvironmentDump(state)).toEqual([]);
  });

  it('Docker missing: no check, a SKIP in CI, an exit 77, or the check after a build', () => {
    expect(checkDockerMissingFailsInCi(apiScriptWith(DOCKER_GUARD, ''))).not.toEqual([]);
    const skipped = apiScriptWith(
      '  cannot_run "docker is not available"',
      '  skip "docker is not available"',
    );
    expect(checkDockerMissingFailsInCi(skipped)).not.toEqual([]);
    const exit77 = apiScriptWith('  cannot_run "docker is not available"', '  exit 77');
    expect(checkDockerMissingFailsInCi(exit77)).not.toEqual([]);
    const skipFirst = apiScriptWith(
      '  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then\n    fail "$*"\n  fi\n  skip "image-smoke: $*"',
      '  skip "image-smoke: $*"\n  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then\n    fail "$*"\n  fi',
    );
    expect(checkDockerMissingFailsInCi(skipFirst)).not.toEqual([]);
    const late = apiScriptWith(DOCKER_GUARD, '') + DOCKER_GUARD;
    expect(checkDockerMissingFailsInCi(late)).not.toEqual([]);
    const direct = apiScriptWith('  cannot_run "docker is not available"', '  fail "no docker"');
    expect(checkDockerMissingFailsInCi(direct)).toEqual([]);
  });
});

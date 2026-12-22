/**
 * `046` task 2.1 (design D7; Resolved decisions Q10 and Q27; task 1.2's facts in the
 * Context of `design.md`): the build rules of the application image, the root
 * `Dockerfile` and `.dockerignore`. Scenario "The image does not run as root"
 * (`specs/platform-deployment/spec.md`):
 *
 * - **WHEN** the image's configuration is inspected
 * - **THEN** its user is not root, its base images are pinned by digest, and it holds
 *   no secret value or development dependency
 *
 * Both files are outside every package, so, like `ci-infra-workflow.test.ts`, this text
 * test lives in `apps/api/src`. No Docker is needed: the Dockerfile is read with the small
 * reader below (line continuations, comment lines, heredocs, multi-stage `AS` names), and
 * the `.dockerignore` with a matcher of Docker's pattern rules (`**`, `*`, `?`, `!`, a
 * match on a parent directory excludes what is under it). The runtime behavior (the image
 * serves the API, every job command resolves) is `image-smoke-script.test.ts`'s.
 *
 * ## Contract (red phase: neither `Dockerfile` nor `.dockerignore` exists yet)
 *
 * The **build stage** is the one stage that runs `pnpm deploy`; the **final stage** is the
 * last `FROM`.
 *
 * - Pins: every `FROM` names a literal image pinned by `@sha256:<64 hex>` (no `$`
 *   substitution), or an earlier stage by its `AS` name. The build stage's root image is
 *   task 1.2's Node build image and the final stage's `FROM` is task 1.2's distroless
 *   runtime image, same repository, same digest, and the recorded tag when a tag is
 *   written. A `# syntax=` directive, if any, is pinned by digest too.
 * - User: the final stage declares `USER`; the last one is `nonroot` or a non-zero number,
 *   and so is its group when one is written (never `root` or `0`).
 * - pnpm: provisioned from the pinned `packageManager` of the root `package.json`, through
 *   corepack (`corepack enable`, `corepack install`, or `corepack prepare` of exactly that
 *   pin) or `npm install -g pnpm@<that exact version>`, before the install. Never an
 *   unversioned or other-version `pnpm` from npm, npx or yarn, `pnpm@latest`, or the
 *   `get.pnpm.io` script.
 * - Build stage, in this order: `pnpm install --frozen-lockfile`, then
 *   `pnpm --filter @tayzu/web build` (`-F`, `--filter=` and `run build` are accepted), and
 *   `pnpm deploy --legacy --filter @tayzu/api --prod <dir>` (flags in any order, one
 *   filter only, no `--dev`). D7 and task 1.2 name `<dir>` `/out`; any absolute or
 *   workdir-relative path is accepted, and the copies below must use it.
 * - Final stage: it declares a `WORKDIR`, and its only file instructions are two `COPY
 *   --from=<build stage>` (no `ADD`, nothing from the build context, no other source, so no
 *   development dependency and no workspace `node_modules` reach the image):
 *   - the deploy directory into the final `WORKDIR`;
 *   - the web build (`apps/web/dist` under the build stage's workdir of the web build) to
 *     an absolute directory, and the last `ENV WEB_DIST_DIR` of the final stage is that
 *     absolute path (literal, no `$`).
 * - Default command, decided from D7: relative `src/main.ts` from the `WORKDIR` that holds
 *   the deploy directory, because `--import tsx` resolves `tsx` from the working directory
 *   (the deployed `node_modules`). The effective argv (the final stage's last `ENTRYPOINT`,
 *   or the distroless base's `/nodejs/bin/node` when none is declared, followed by its last
 *   `CMD`) is exactly `<node> --import tsx src/main.ts`, every `ENTRYPOINT` and `CMD` of the
 *   final stage is exec form (JSON), and `<node>` is `/nodejs/bin/node`, or `node` only
 *   when the final stage's `ENV PATH` lists `/nodejs/bin` (task 1.2: the base has no shell
 *   and its entry point is `/nodejs/bin/node`). So `CMD ["--import","tsx","src/main.ts"]`
 *   on the inherited entry point is one valid shape.
 * - No secret baked in: no `ENV` or `ARG` (any stage, before the first `FROM` included)
 *   named after a Secret-class variable of `docs/security/secrets.md`: the rows of the
 *   Inventory whose Class is `Secret` (brace lists such as
 *   `OTEL_EXPORTER_OTLP_{TRACES,METRICS,LOGS}_HEADERS` expanded), plus every name of the
 *   "Owner and rotation of the identity secrets" table (the jobs' database URLs).
 * - `.dockerignore` excludes, at every depth (the `.gitignore` excludes `.env*` and
 *   `node_modules/` at every depth too), `.env*`, `node_modules` and `.git`, and the tests
 *   and fixtures (`*.test.ts`, `*.int.test.ts`, `__fixtures__/`), which task 1.2 trims
 *   through `.dockerignore` because `pnpm deploy` copies a package with no `files` field
 *   whole. It keeps the build's inputs (manifests, lockfile, sources, migrations).
 *
 * Each check returns the list of its problems, so the self-tests at the end prove on
 * inline Dockerfiles that every check accepts the D7 shape and rejects its violation.
 *
 * ## The Cerbos sidecar image (`046` task 2.2; design D7, J2, N14, Q50)
 *
 * The requirement "One image runs the API and every job"
 * (`specs/platform-deployment/spec.md`): "The authorization-engine sidecar MUST run from
 * an image built in the same pipeline run from the pinned engine image, the reviewed
 * production engine configuration and the policy bundle of the same commit, bound to the
 * loopback interface and running as a non-root user." This file covers the build rules
 * of `config/cerbos/Dockerfile`; the built image's behavior (it compiles the policies,
 * answers a check, runs as non-root, listens on loopback only) is
 * `image-smoke-script.test.ts`'s.
 *
 * - Pins: every `FROM` is a literal image pinned by `@sha256:<64 hex>` (or an earlier
 *   stage), a `# syntax=` directive is pinned too, and the final stage is built on
 *   `ghcr.io/cerbos/cerbos` at the one digest `.github/workflows/ci.yml` pins. The digest
 *   is read from `ci.yml`, never written a second time here.
 * - Files: the final stage copies, from the build context, `policies/` into the directory
 *   that `config/cerbos.production.yaml`'s `storage.disk.directory` names (so the engine
 *   loads the bundle of the same commit with no volume, J2), and
 *   `config/cerbos.production.yaml` itself.
 * - Command: every `ENTRYPOINT` and `CMD` of the final stage is exec form, and the
 *   effective argv (the last `ENTRYPOINT`, or the base image's `/cerbos` when none is
 *   declared, then the last `CMD`) is `/cerbos server` with one `--config` naming the
 *   path where the production file was copied, and no `--set` override of it.
 * - User: the last `USER` of the final stage is `nonroot` or a non-zero id, and so is its
 *   group when one is written (N14). The pinned Cerbos image declares no user (it runs as
 *   root), so the sidecar's Dockerfile must set one.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const DOCKERFILE_PATH = join(repoRoot, 'Dockerfile');
const DOCKERIGNORE_PATH = join(repoRoot, '.dockerignore');
const SECRETS_DOC_PATH = join(repoRoot, 'docs', 'security', 'secrets.md');
const ROOT_PACKAGE_JSON_PATH = join(repoRoot, 'package.json');

interface ImagePin {
  repository: string;
  tag: string;
  digest: string;
}

/**
 * Task 1.2's pins, recorded in the Context of
 * `openspec/changes/archive/2026-12-21-046-azure-deployment-and-first-release/design.md` ("Node images for
 * task 2.1"). Hard-coded so the test survives the change's archive.
 */
const BUILD_IMAGE: ImagePin = {
  repository: 'node',
  tag: '22.23.5-trixie-slim',
  digest: 'sha256:68c76cfad89921b927eae28ba21407475e29d0ce450afcdbe70c1532db042b64',
};
const RUNTIME_IMAGE: ImagePin = {
  repository: 'gcr.io/distroless/nodejs22-debian13',
  tag: 'nonroot',
  digest: 'sha256:df9874dc88ade797f8d64afe03815591fc71eb3d8d4a86bf2bda04275b21dab1',
};
/** The runtime base's entry point (same Context line: "entry point `/nodejs/bin/node`"). */
const RUNTIME_BASE_ENTRYPOINT: readonly string[] = ['/nodejs/bin/node'];
const NODE_BINARY = '/nodejs/bin/node';

const API_PACKAGE = '@tayzu/api';
const WEB_PACKAGE = '@tayzu/web';
const WEB_DIST_RELATIVE = 'apps/web/dist';
const MAIN_ARGS: readonly string[] = ['--import', 'tsx', 'src/main.ts'];

const DIGEST = /^sha256:[0-9a-f]{64}$/;

// ---------------------------------------------------------------------------
// Dockerfile reader
// ---------------------------------------------------------------------------

interface Instruction {
  /** Upper-cased keyword (`FROM`, `RUN`, `COPY`, ...). */
  keyword: string;
  /** Everything after the keyword, continuations joined with a space. */
  args: string;
  /** Bodies of the heredocs the instruction opens, in order. */
  heredocs: string[];
  /** 1-based line where the instruction starts. */
  line: number;
  /** Working directory in effect for this instruction (after it, for `WORKDIR`). */
  workdir: string;
}

interface Stage {
  index: number;
  /** The `AS` name, lower-cased; `undefined` when unnamed. */
  name: string | undefined;
  /** The image (or earlier stage name) after `FROM`, flags and `AS` removed. */
  base: string;
  instructions: Instruction[];
}

interface Dockerfile {
  /** Parser directives (`# syntax=...`, `# escape=...`), keys lower-cased. */
  directives: Map<string, string>;
  /** Instructions before the first `FROM` (global `ARG`s). */
  preamble: Instruction[];
  stages: Stage[];
}

const HEREDOC = /<<(-?)(["']?)([A-Za-z_][A-Za-z0-9_]*)\2/g;

function parseDockerfile(text: string): Dockerfile {
  const lines = text.split(/\r?\n/);
  const directives = new Map<string, string>();
  let i = 0;
  // Parser directives: only at the very top, before any comment, blank line or instruction.
  for (; i < lines.length; i += 1) {
    const match = /^#\s*([A-Za-z]+)\s*=\s*(.*?)\s*$/.exec(lines[i] ?? '');
    if (match?.[1] === undefined || match[2] === undefined) break;
    directives.set(match[1].toLowerCase(), match[2]);
  }

  const preamble: Instruction[] = [];
  const stages: Stage[] = [];
  let workdir = '/';

  while (i < lines.length) {
    const raw = lines[i] ?? '';
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }
    const startLine = i + 1;
    let logical = '';
    let current = raw;
    for (;;) {
      const continued = /\\\s*$/.test(current);
      logical += `${continued ? current.replace(/\\\s*$/, '') : current} `;
      i += 1;
      if (!continued) break;
      // Comment and blank lines inside a continuation are dropped, as Docker does.
      while (i < lines.length && /^\s*(#.*)?$/.test(lines[i] ?? '')) i += 1;
      if (i >= lines.length) break;
      current = lines[i] ?? '';
    }
    logical = logical.trim();
    const keywordMatch = /^(\S+)\s*(.*)$/.exec(logical);
    const keyword = (keywordMatch?.[1] ?? '').toUpperCase();
    const args = (keywordMatch?.[2] ?? '').trim();

    const heredocs: string[] = [];
    if (keyword === 'RUN' || keyword === 'COPY' || keyword === 'ADD') {
      for (const match of args.matchAll(HEREDOC)) {
        const stripTabs = match[1] === '-';
        const delimiter = match[3] ?? '';
        const body: string[] = [];
        while (i < lines.length) {
          const bodyLine = lines[i] ?? '';
          i += 1;
          const compared = stripTabs ? bodyLine.replace(/^\t+/, '') : bodyLine;
          if (compared.trim() === delimiter) break;
          body.push(compared);
        }
        heredocs.push(body.join('\n'));
      }
    }

    if (keyword === 'FROM') {
      const words = splitWords(args).filter((word) => !word.startsWith('--'));
      const base = words[0] ?? '';
      const name = words[1]?.toLowerCase() === 'as' ? words[2]?.toLowerCase() : undefined;
      const parent = stages.find((stage) => stage.name !== undefined && stage.name === base);
      workdir = parent?.instructions.at(-1)?.workdir ?? '/';
      stages.push({ index: stages.length, name, base, instructions: [] });
    }
    if (keyword === 'WORKDIR') {
      workdir = posix.resolve(workdir, unquoteWord(args));
    }

    const instruction: Instruction = { keyword, args, heredocs, line: startLine, workdir };
    const stage = stages.at(-1);
    if (stage === undefined) preamble.push(instruction);
    else stage.instructions.push(instruction);
  }
  return { directives, preamble, stages };
}

/** Splits on whitespace outside quotes; quotes are removed, `\x` keeps `x`. */
function splitWords(text: string): string[] {
  const words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: string | undefined;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (quote !== undefined) {
      if (ch === quote) quote = undefined;
      else if (ch === '\\' && quote === '"' && i + 1 < text.length) {
        i += 1;
        word += text.charAt(i);
      } else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (ch === '\\' && i + 1 < text.length) {
      i += 1;
      word += text.charAt(i);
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

function unquoteWord(text: string): string {
  return splitWords(text).join(' ');
}

/** The JSON array of an exec-form instruction; `undefined` for shell form. */
function execForm(args: string): string[] | undefined {
  if (!args.startsWith('[')) return undefined;
  try {
    const parsed: unknown = JSON.parse(args);
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
      return parsed;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

interface Flagged {
  flags: Map<string, string>;
  rest: string;
}

/** Leading `--name[=value]` flags of `COPY`, `ADD` and `FROM`. */
function leadingFlags(args: string): Flagged {
  const flags = new Map<string, string>();
  let rest = args;
  for (;;) {
    const match = /^--([A-Za-z-]+)(?:=(\S*))?\s*/.exec(rest);
    if (match?.[1] === undefined) break;
    flags.set(match[1].toLowerCase(), match[2] ?? '');
    rest = rest.slice(match[0].length);
  }
  return { flags, rest: rest.trim() };
}

interface CopyInstruction {
  instruction: Instruction;
  from: string | undefined;
  sources: string[];
  destination: string;
}

function parseCopy(instruction: Instruction): CopyInstruction {
  const { flags, rest } = leadingFlags(instruction.args);
  const operands = execForm(rest) ?? splitWords(rest);
  return {
    instruction,
    from: flags.get('from'),
    sources: operands.slice(0, -1),
    destination: operands.at(-1) ?? '',
  };
}

/** `ENV a=1 b=2` and the legacy `ENV a 1`. */
function parseEnv(args: string): [string, string][] {
  const words = splitWords(args);
  const first = words[0] ?? '';
  if (!first.includes('=')) {
    const legacy = /^\S+\s+(.*)$/.exec(args.trim());
    return [[first, unquoteWord(legacy?.[1] ?? '')]];
  }
  return words.map((word) => {
    const at = word.indexOf('=');
    return at === -1 ? [word, ''] : [word.slice(0, at), word.slice(at + 1)];
  });
}

/** `ARG a`, `ARG a=1 b`. */
function parseArgNames(args: string): string[] {
  return splitWords(args).map((word) => word.split('=')[0] ?? '');
}

interface ImageReference {
  repository: string;
  tag: string | undefined;
  digest: string | undefined;
}

function parseImage(reference: string): ImageReference {
  const at = reference.indexOf('@');
  const name = at === -1 ? reference : reference.slice(0, at);
  const digest = at === -1 ? undefined : reference.slice(at + 1);
  const colon = name.lastIndexOf(':');
  const hasTag = colon > name.lastIndexOf('/');
  let repository = hasTag ? name.slice(0, colon) : name;
  repository = repository.replace(/^docker\.io\//, '').replace(/^library\//, '');
  return { repository, tag: hasTag ? name.slice(colon + 1) : undefined, digest };
}

/** Simple commands of a `RUN`: shell text split on `&&`, `||`, `;`, `|` and newlines. */
function runCommands(instruction: Instruction): string[][] {
  const exec = execForm(instruction.args);
  const shellTexts: string[] = [];
  const commands: string[][] = [];
  if (exec !== undefined) {
    const [program, flag, script] = exec;
    if (program !== undefined && /(^|\/)(ba|da)?sh$/.test(program) && flag === '-c') {
      shellTexts.push(script ?? '');
    } else {
      commands.push(exec);
    }
  } else {
    const { rest } = leadingFlags(instruction.args);
    shellTexts.push(rest.replace(HEREDOC, ' '), ...instruction.heredocs);
  }
  for (const text of shellTexts) {
    for (const piece of text.split(/&&|\|\||;|\||\n/)) {
      const words = splitWords(piece);
      // Leading `NAME=value` assignments are environment, not the program.
      while (words[0] !== undefined && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
      if (words.length > 0) commands.push(words);
    }
  }
  return commands;
}

interface StageCommand {
  stage: Stage;
  instruction: Instruction;
  /** Position across the whole stage, for ordering. */
  order: number;
  words: string[];
}

function stageCommands(stage: Stage): StageCommand[] {
  const commands: StageCommand[] = [];
  for (const instruction of stage.instructions) {
    if (instruction.keyword !== 'RUN') continue;
    for (const words of runCommands(instruction)) {
      commands.push({ stage, instruction, order: commands.length, words });
    }
  }
  return commands;
}

interface PnpmCommand {
  flags: Set<string>;
  filters: string[];
  positionals: string[];
}

/** A `pnpm ...` command split into flags, filters and positionals. */
function parsePnpm(words: readonly string[]): PnpmCommand | undefined {
  if (words[0] !== 'pnpm') return undefined;
  const flags = new Set<string>();
  const filters: string[] = [];
  const positionals: string[] = [];
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i] ?? '';
    if (word === '--filter' || word === '-F') {
      filters.push(words[i + 1] ?? '');
      i += 1;
    } else if (word.startsWith('--filter=')) {
      filters.push(word.slice('--filter='.length));
    } else if (word.startsWith('-')) {
      flags.add(word);
    } else {
      positionals.push(word);
    }
  }
  return { flags, filters, positionals };
}

function stageOf(dockerfile: Dockerfile, reference: string | undefined): Stage | undefined {
  if (reference === undefined) return undefined;
  if (/^\d+$/.test(reference)) return dockerfile.stages[Number(reference)];
  return dockerfile.stages.find((stage) => stage.name === reference.toLowerCase());
}

/** Follows `FROM <earlier stage>` back to the image a stage is built on. */
function rootImage(dockerfile: Dockerfile, stage: Stage): string {
  let current: Stage = stage;
  for (;;) {
    const parent = dockerfile.stages.find(
      (candidate) => candidate.index < current.index && candidate.name === current.base,
    );
    if (parent === undefined) return current.base;
    current = parent;
  }
}

function normalizeDir(path: string): string {
  const normalized = posix.normalize(path);
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
}

function last<T>(items: readonly T[], predicate: (item: T) => boolean): T | undefined {
  return items.filter(predicate).at(-1);
}

// ---------------------------------------------------------------------------
// The build stage's facts
// ---------------------------------------------------------------------------

interface BuildFacts {
  stage: Stage;
  /** Absolute path of `pnpm deploy`'s output in the build stage. */
  deployDir: string;
  /** Absolute path of the web build in the build stage. */
  webDistDir: string | undefined;
  installOrder: number | undefined;
  webBuildOrder: number | undefined;
  deployOrder: number;
}

function isDeploy(words: readonly string[]): boolean {
  return parsePnpm(words)?.positionals[0] === 'deploy';
}

function isWebBuild(pnpm: PnpmCommand): boolean {
  const script = pnpm.positionals.join(' ');
  return (
    pnpm.filters.length === 1 &&
    pnpm.filters[0] === WEB_PACKAGE &&
    (script === 'build' || script === 'run build')
  );
}

function isFrozenInstall(pnpm: PnpmCommand): boolean {
  return (
    pnpm.positionals.length === 1 &&
    (pnpm.positionals[0] === 'install' || pnpm.positionals[0] === 'i') &&
    pnpm.flags.has('--frozen-lockfile')
  );
}

function buildFacts(dockerfile: Dockerfile): BuildFacts | string {
  const deploys = dockerfile.stages.flatMap((stage) =>
    stageCommands(stage).filter((command) => isDeploy(command.words)),
  );
  const deploy = deploys[0];
  if (deploy === undefined || deploys.length !== 1) {
    return `expected exactly one \`pnpm deploy\` command, found ${String(deploys.length)}`;
  }
  const pnpm = parsePnpm(deploy.words);
  const dir = pnpm?.positionals[1];
  if (dir === undefined) return '`pnpm deploy` names no target directory';
  const commands = stageCommands(deploy.stage);
  const webBuild = commands.find((command) => {
    const parsed = parsePnpm(command.words);
    return parsed !== undefined && isWebBuild(parsed);
  });
  const install = commands.find((command) => {
    const parsed = parsePnpm(command.words);
    return parsed !== undefined && isFrozenInstall(parsed);
  });
  return {
    stage: deploy.stage,
    deployDir: normalizeDir(posix.resolve(deploy.instruction.workdir, dir)),
    webDistDir:
      webBuild === undefined
        ? undefined
        : normalizeDir(posix.join(webBuild.instruction.workdir, WEB_DIST_RELATIVE)),
    installOrder: install?.order,
    webBuildOrder: webBuild?.order,
    deployOrder: deploy.order,
  };
}

function finalStage(dockerfile: Dockerfile): Stage | undefined {
  return dockerfile.stages.at(-1);
}

// ---------------------------------------------------------------------------
// Checks: each returns its problems; an empty list is a pass.
// ---------------------------------------------------------------------------

function pinProblem(reference: string, pin: ImagePin, role: string): string | undefined {
  const image = parseImage(reference);
  if (image.repository !== pin.repository) {
    return `the ${role} image is ${image.repository}, expected ${pin.repository}`;
  }
  if (image.digest !== pin.digest) {
    return `the ${role} image is not pinned to ${pin.digest} (task 1.2)`;
  }
  if (image.tag !== undefined && image.tag !== pin.tag) {
    return `the ${role} image's tag is ${image.tag}, expected ${pin.tag} or none`;
  }
  return undefined;
}

function checkPins(dockerfile: Dockerfile): string[] {
  const problems: string[] = [];
  if (dockerfile.stages.length === 0) return ['no FROM instruction'];
  const syntax = dockerfile.directives.get('syntax');
  if (syntax !== undefined && !DIGEST.test(parseImage(syntax).digest ?? '')) {
    problems.push(`the # syntax= frontend ${syntax} is not pinned by digest`);
  }
  for (const stage of dockerfile.stages) {
    const fromEarlierStage = dockerfile.stages.some(
      (other) => other.index < stage.index && other.name === stage.base,
    );
    if (fromEarlierStage) continue;
    if (stage.base.includes('$')) {
      problems.push(`stage ${String(stage.index)}: FROM ${stage.base} is not a literal image`);
    } else if (!DIGEST.test(parseImage(stage.base).digest ?? '')) {
      problems.push(`stage ${String(stage.index)}: FROM ${stage.base} is not pinned by digest`);
    }
  }
  const facts = buildFacts(dockerfile);
  if (typeof facts === 'string') {
    problems.push(`cannot find the build stage: ${facts}`);
  } else {
    const problem = pinProblem(rootImage(dockerfile, facts.stage), BUILD_IMAGE, 'build');
    if (problem !== undefined) problems.push(problem);
  }
  const final = finalStage(dockerfile);
  if (final !== undefined) {
    const problem = pinProblem(final.base, RUNTIME_IMAGE, 'runtime (final stage)');
    if (problem !== undefined) problems.push(problem);
  }
  return problems;
}

const NON_ROOT_ID = /^(nonroot|[1-9][0-9]*)$/;

function checkUser(dockerfile: Dockerfile): string[] {
  const final = finalStage(dockerfile);
  if (final === undefined) return ['no final stage'];
  const user = last(final.instructions, (instruction) => instruction.keyword === 'USER');
  if (user === undefined) return ['the final stage declares no USER'];
  const value = unquoteWord(user.args);
  const [name, group, ...extra] = value.split(':');
  if (name === undefined || !NON_ROOT_ID.test(name) || extra.length > 0) {
    return [`the final stage's USER is ${value}, not nonroot or a non-zero id`];
  }
  if (group !== undefined && !NON_ROOT_ID.test(group)) {
    return [`the final stage's USER group is ${group}, not nonroot or a non-zero id`];
  }
  return [];
}

function packageManagerPin(): { version: string; full: string } {
  const manifest = JSON.parse(readFileSync(ROOT_PACKAGE_JSON_PATH, 'utf8')) as {
    packageManager?: unknown;
  };
  const value = manifest.packageManager;
  if (typeof value !== 'string' || !/^pnpm@\d+\.\d+\.\d+\+sha512\.[0-9a-f]{128}$/.test(value)) {
    throw new Error('the root package.json no longer pins pnpm with its sha512 hash');
  }
  const full = value.slice('pnpm@'.length);
  return { version: full.split('+')[0] ?? '', full };
}

function checkPnpmProvisioning(
  dockerfile: Dockerfile,
  pin: { version: string; full: string },
): string[] {
  const problems: string[] = [];
  const allowedSpecs = new Set([`pnpm@${pin.version}`, `pnpm@${pin.full}`]);
  const everyCommand = dockerfile.stages.flatMap(stageCommands);
  for (const command of everyCommand) {
    const text = command.words.join(' ');
    if (text.includes('get.pnpm.io')) {
      problems.push(`line ${String(command.instruction.line)}: installs pnpm from get.pnpm.io`);
    }
    for (const word of command.words) {
      if (/^pnpm@/.test(word) && !allowedSpecs.has(word)) {
        problems.push(`line ${String(command.instruction.line)}: ${word} is not the pinned pnpm`);
      }
    }
    const program = command.words[0];
    const installsPackage =
      (program === 'npm' && /^(i|install|add)$/.test(command.words[1] ?? '')) ||
      program === 'npx' ||
      (program === 'yarn' && /^(add|global|dlx)$/.test(command.words[1] ?? ''));
    if (installsPackage && command.words.includes('pnpm')) {
      problems.push(`line ${String(command.instruction.line)}: unpinned pnpm from ${program}`);
    }
  }

  const facts = buildFacts(dockerfile);
  if (typeof facts === 'string') return [...problems, `cannot find the build stage: ${facts}`];
  const provisions = stageCommands(facts.stage).filter((command) => {
    const [program, sub, spec] = command.words;
    if (program === 'corepack') {
      return (
        sub === 'enable' || sub === 'install' || (sub === 'prepare' && allowedSpecs.has(spec ?? ''))
      );
    }
    return (
      program === 'npm' &&
      /^(i|install)$/.test(sub ?? '') &&
      (command.words.includes('-g') || command.words.includes('--global')) &&
      command.words.some((word) => allowedSpecs.has(word))
    );
  });
  const firstProvision = provisions[0];
  if (firstProvision === undefined) {
    problems.push('the build stage does not provision the pinned pnpm (corepack or pnpm@<pin>)');
  } else if (facts.installOrder !== undefined && firstProvision.order > facts.installOrder) {
    problems.push('the build stage provisions pnpm after `pnpm install`');
  }
  return problems;
}

function checkBuildStage(dockerfile: Dockerfile): string[] {
  const facts = buildFacts(dockerfile);
  if (typeof facts === 'string') return [facts];
  const problems: string[] = [];
  const deploy = stageCommands(facts.stage).find((command) => isDeploy(command.words));
  const pnpm = deploy === undefined ? undefined : parsePnpm(deploy.words);
  if (pnpm === undefined) return ['no pnpm deploy'];
  if (!pnpm.flags.has('--legacy')) problems.push('`pnpm deploy` lacks --legacy (task 1.2)');
  if (!pnpm.flags.has('--prod')) problems.push('`pnpm deploy` lacks --prod');
  if (pnpm.flags.has('--dev') || pnpm.flags.has('-D')) problems.push('`pnpm deploy` has --dev');
  if (pnpm.filters.length !== 1 || pnpm.filters[0] !== API_PACKAGE) {
    problems.push(`\`pnpm deploy\` filters ${JSON.stringify(pnpm.filters)}, not ${API_PACKAGE}`);
  }
  if (pnpm.positionals.length !== 2) {
    problems.push('`pnpm deploy` takes exactly one target directory');
  }
  if (facts.installOrder === undefined) {
    problems.push('the build stage does not run `pnpm install --frozen-lockfile`');
  }
  if (facts.webBuildOrder === undefined) {
    problems.push(`the build stage does not run \`pnpm --filter ${WEB_PACKAGE} build\``);
  }
  if (facts.installOrder !== undefined) {
    if (facts.webBuildOrder !== undefined && facts.webBuildOrder < facts.installOrder) {
      problems.push('the web build runs before `pnpm install`');
    }
    if (facts.deployOrder < facts.installOrder) {
      problems.push('`pnpm deploy` runs before `pnpm install`');
    }
  }
  return problems;
}

interface RuntimeFacts {
  workdir: string | undefined;
  copies: CopyInstruction[];
  webDistEnv: string | undefined;
  path: string | undefined;
}

function runtimeFacts(final: Stage): RuntimeFacts {
  const hasWorkdir = final.instructions.some((instruction) => instruction.keyword === 'WORKDIR');
  const envs = final.instructions
    .filter((instruction) => instruction.keyword === 'ENV')
    .flatMap((instruction) => parseEnv(instruction.args));
  return {
    workdir: hasWorkdir ? normalizeDir(final.instructions.at(-1)?.workdir ?? '/') : undefined,
    copies: final.instructions
      .filter((instruction) => instruction.keyword === 'COPY')
      .map(parseCopy),
    webDistEnv: last(envs, ([name]) => name === 'WEB_DIST_DIR')?.[1],
    path: last(envs, ([name]) => name === 'PATH')?.[1],
  };
}

function checkRuntimeFiles(dockerfile: Dockerfile): string[] {
  const final = finalStage(dockerfile);
  const facts = buildFacts(dockerfile);
  if (final === undefined) return ['no final stage'];
  if (typeof facts === 'string') return [facts];
  if (final === facts.stage) return ['the final stage is the build stage'];
  const problems: string[] = [];
  const runtime = runtimeFacts(final);
  if (runtime.workdir === undefined) problems.push('the final stage declares no WORKDIR');

  for (const instruction of final.instructions) {
    if (instruction.keyword === 'ADD') {
      problems.push(`line ${String(instruction.line)}: ADD in the final stage`);
    }
  }
  let deployCopies = 0;
  let webCopy: CopyInstruction | undefined;
  for (const copy of runtime.copies) {
    const line = String(copy.instruction.line);
    if (stageOf(dockerfile, copy.from) !== facts.stage) {
      problems.push(`line ${line}: the final stage copies from outside the build stage`);
      continue;
    }
    const sources = copy.sources.map((source) => normalizeDir(posix.resolve('/', source)));
    const destination = normalizeDir(posix.resolve(copy.instruction.workdir, copy.destination));
    if (sources.length !== 1) {
      problems.push(`line ${line}: copy exactly one source per COPY`);
    } else if (sources[0] === facts.deployDir) {
      deployCopies += 1;
      if (runtime.workdir !== undefined && destination !== runtime.workdir) {
        problems.push(`line ${line}: the deploy directory goes to ${destination}, not WORKDIR`);
      }
    } else if (facts.webDistDir !== undefined && sources[0] === facts.webDistDir) {
      webCopy = copy;
    } else {
      problems.push(`line ${line}: the final stage copies ${sources.join(', ')}`);
    }
  }
  if (deployCopies !== 1) {
    problems.push(
      `the deploy directory ${facts.deployDir} is copied ${String(deployCopies)} times`,
    );
  }
  if (webCopy === undefined) {
    problems.push(`the web build ${facts.webDistDir ?? WEB_DIST_RELATIVE} is not copied`);
  } else {
    const destination = normalizeDir(
      posix.resolve(webCopy.instruction.workdir, webCopy.destination),
    );
    const env = runtime.webDistEnv;
    if (env === undefined) {
      problems.push('the final stage does not set WEB_DIST_DIR');
    } else if (env.includes('$') || !posix.isAbsolute(env)) {
      problems.push(`WEB_DIST_DIR is ${env}, not a literal absolute path`);
    } else if (normalizeDir(env) !== destination) {
      problems.push(`WEB_DIST_DIR is ${env}, but the web build is copied to ${destination}`);
    }
  }
  return problems;
}

function checkDefaultCommand(dockerfile: Dockerfile): string[] {
  const final = finalStage(dockerfile);
  if (final === undefined) return ['no final stage'];
  const problems: string[] = [];
  let entrypoint: readonly string[] = RUNTIME_BASE_ENTRYPOINT;
  let cmd: readonly string[] = [];
  for (const instruction of final.instructions) {
    if (instruction.keyword !== 'ENTRYPOINT' && instruction.keyword !== 'CMD') continue;
    const exec = execForm(instruction.args);
    if (exec === undefined) {
      problems.push(`line ${String(instruction.line)}: ${instruction.keyword} is not exec form`);
      continue;
    }
    if (instruction.keyword === 'ENTRYPOINT') entrypoint = exec;
    else cmd = exec;
  }
  const argv = [...entrypoint, ...cmd];
  const program = argv[0];
  const path = runtimeFacts(final).path ?? '';
  const nodeOnPath = path.split(':').some((entry) => normalizeDir(entry) === '/nodejs/bin');
  if (program !== NODE_BINARY && !(program === 'node' && nodeOnPath)) {
    problems.push(`the default command starts ${program ?? 'nothing'}, not ${NODE_BINARY}`);
  }
  if (JSON.stringify(argv.slice(1)) !== JSON.stringify(MAIN_ARGS)) {
    problems.push(`the default command is ${JSON.stringify(argv)}`);
  }
  return problems;
}

function checkNoSecretNames(dockerfile: Dockerfile, secretNames: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const instructions = [
    ...dockerfile.preamble,
    ...dockerfile.stages.flatMap((stage) => stage.instructions),
  ];
  for (const instruction of instructions) {
    let names: string[] = [];
    if (instruction.keyword === 'ENV') names = parseEnv(instruction.args).map(([name]) => name);
    if (instruction.keyword === 'ARG') names = parseArgNames(instruction.args);
    for (const name of names) {
      if (secretNames.has(name.toUpperCase())) {
        problems.push(`line ${String(instruction.line)}: ${instruction.keyword} ${name}`);
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// docs/security/secrets.md: the Secret-class names
// ---------------------------------------------------------------------------

function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`\n## ${heading}\n`);
  if (start === -1) throw new Error(`secrets.md has no "## ${heading}" section`);
  const end = markdown.indexOf('\n## ', start + 1);
  return markdown.slice(start, end === -1 ? undefined : end);
}

function tableRows(text: string): string[][] {
  return text
    .split('\n')
    .filter((line) => line.trim().startsWith('|'))
    .map((line) =>
      line
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((cell) => cell.trim()),
    );
}

/** Backticked names of a cell, `A_{X,Y}_B` expanded to `A_X_B` and `A_Y_B`. */
function namesIn(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].flatMap((match) => {
    const name = match[1] ?? '';
    const brace = /^(.*)\{([^}]+)\}(.*)$/.exec(name);
    if (brace === null) return [name];
    return (brace[2] ?? '').split(',').map((part) => `${brace[1] ?? ''}${part}${brace[3] ?? ''}`);
  });
}

function secretClassNames(): Set<string> {
  const markdown = readFileSync(SECRETS_DOC_PATH, 'utf8');
  const names = new Set<string>();

  const inventory = tableRows(section(markdown, 'Inventory'));
  const header = inventory[0] ?? [];
  const variableColumn = header.indexOf('Variable');
  const classColumn = header.indexOf('Class');
  if (variableColumn === -1 || classColumn === -1) {
    throw new Error('secrets.md Inventory has no Variable and Class columns');
  }
  for (const row of inventory.slice(2)) {
    if (row[classColumn] === 'Secret') {
      for (const name of namesIn(row[variableColumn] ?? '')) names.add(name.toUpperCase());
    }
  }

  const rotation = tableRows(section(markdown, 'Owner and rotation of the identity secrets'));
  if ((rotation[0] ?? [])[0] !== 'Secret') {
    throw new Error('secrets.md rotation table no longer starts with a Secret column');
  }
  for (const row of rotation.slice(2)) {
    for (const name of namesIn(row[0] ?? '')) names.add(name.toUpperCase());
  }
  return names;
}

// ---------------------------------------------------------------------------
// .dockerignore matcher
// ---------------------------------------------------------------------------

interface IgnorePattern {
  negated: boolean;
  regexp: RegExp;
}

function escapeRegExp(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

function patternToRegExp(pattern: string): RegExp {
  let source = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern.charAt(i);
    if (ch === '*') {
      if (pattern.charAt(i + 1) === '*') {
        i += 1;
        if (pattern.charAt(i + 1) === '/') {
          i += 1;
          source += '(?:.*/)?';
        } else {
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
    } else if (ch === '?') {
      source += '[^/]';
    } else if (ch === '\\' && i + 1 < pattern.length) {
      i += 1;
      source += escapeRegExp(pattern.charAt(i));
    } else if (ch === '[') {
      const close = pattern.indexOf(']', i + 1);
      if (close === -1) {
        source += '\\[';
      } else {
        const body = pattern.slice(i + 1, close).replace(/^!/, '^');
        source += `[${body}]`;
        i = close;
      }
    } else {
      source += escapeRegExp(ch);
    }
  }
  return new RegExp(`^${source}$`);
}

function parseDockerignore(text: string): IgnorePattern[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => {
      const negated = line.startsWith('!');
      const body = (negated ? line.slice(1) : line).trim().replace(/^\/+/, '');
      const cleaned = posix.normalize(body).replace(/\/+$/, '');
      return { negated, regexp: patternToRegExp(cleaned) };
    });
}

/** Docker's rule: the last pattern that matches the path or one of its parents wins. */
function isExcluded(patterns: readonly IgnorePattern[], path: string): boolean {
  const segments = path.split('/');
  const candidates = segments.map((_, index) => segments.slice(0, index + 1).join('/'));
  let excluded = false;
  for (const pattern of patterns) {
    if (candidates.some((candidate) => pattern.regexp.test(candidate))) {
      excluded = !pattern.negated;
    }
  }
  return excluded;
}

const MUST_EXCLUDE: Record<string, readonly string[]> = {
  '.env*': [
    '.env',
    '.env.local',
    '.env.production',
    'apps/api/.env',
    'apps/web/.env.local',
    'packages/db/.env.test',
  ],
  '.git': ['.git', '.git/HEAD', '.git/objects/ab/cdef0123'],
  node_modules: [
    'node_modules',
    'node_modules/.pnpm/lock.yaml',
    'apps/api/node_modules/tsx/package.json',
    'apps/web/node_modules/vite/package.json',
    'packages/db/node_modules/pg/package.json',
  ],
  'tests and fixtures (task 1.2)': [
    'apps/api/src/config.test.ts',
    'apps/api/src/account-linking.int.test.ts',
    'apps/api/src/__fixtures__/csrf.ts',
    'apps/api/src/__fixtures__/web-dist/index.html',
    'packages/catalog/src/domain/context.test.ts',
    'packages/catalog/src/service/__fixtures__/registered-harness.ts',
    'packages/db/src/harness.int.test.ts',
  ],
};

const MUST_KEEP: readonly string[] = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.base.json',
  'apps/api/package.json',
  'apps/api/src/main.ts',
  'apps/api/src/server.ts',
  'apps/api/scripts/purge-job.ts',
  'apps/web/package.json',
  'apps/web/index.html',
  'apps/web/src/app.tsx',
  'packages/db/package.json',
  'packages/db/src/harness.ts',
  'packages/db/migrations/0000_catalog_core.sql',
  'packages/catalog/src/domain/context.ts',
];

function checkDockerignore(text: string): string[] {
  const patterns = parseDockerignore(text);
  const problems: string[] = [];
  for (const [what, paths] of Object.entries(MUST_EXCLUDE)) {
    for (const path of paths) {
      if (!isExcluded(patterns, path)) problems.push(`${what}: ${path} is not excluded`);
    }
  }
  for (const path of MUST_KEEP) {
    if (isExcluded(patterns, path)) problems.push(`build input ${path} is excluded`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// The real files
// ---------------------------------------------------------------------------

function readRepoFile(path: string, name: string): string {
  expect(existsSync(path), `${name} must exist at the repository root`).toBe(true);
  return readFileSync(path, 'utf8');
}

function realDockerfile(): Dockerfile {
  return parseDockerfile(readRepoFile(DOCKERFILE_PATH, 'Dockerfile'));
}

describe('The image does not run as root (046 task 2.1, design D7)', () => {
  it('pins every FROM by digest, on the Node build and distroless runtime digests of task 1.2', () => {
    expect(checkPins(realDockerfile())).toEqual([]);
  });

  it('runs the final stage as a non-root USER', () => {
    expect(checkUser(realDockerfile())).toEqual([]);
  });

  it("provisions the pinned packageManager's pnpm, never an unpinned global install", () => {
    expect(checkPnpmProvisioning(realDockerfile(), packageManagerPin())).toEqual([]);
  });

  it('installs frozen, builds @tayzu/web and runs pnpm deploy --legacy --filter @tayzu/api --prod', () => {
    expect(checkBuildStage(realDockerfile())).toEqual([]);
  });

  it('copies only the deploy directory and the web dist into the runtime, with WEB_DIST_DIR set', () => {
    expect(checkRuntimeFiles(realDockerfile())).toEqual([]);
  });

  it('starts node --import tsx src/main.ts in exec form', () => {
    expect(checkDefaultCommand(realDockerfile())).toEqual([]);
  });

  it('declares no ENV or ARG named after a Secret-class variable of secrets.md', () => {
    expect(checkNoSecretNames(realDockerfile(), secretClassNames())).toEqual([]);
  });

  it('.dockerignore excludes .env*, .git, node_modules and the tests, and keeps the build inputs', () => {
    expect(checkDockerignore(readRepoFile(DOCKERIGNORE_PATH, '.dockerignore'))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Self-tests: the checks accept D7's shape and reject each violation.
// ---------------------------------------------------------------------------

const D7_DOCKERFILE = `# escape=\\
# The D7 shape, for the self-tests.
ARG NODE_ENV_DEFAULT=production

FROM node:${BUILD_IMAGE.tag}@${BUILD_IMAGE.digest} AS build
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile \\
    # the web build feeds WEB_DIST_DIR
 && pnpm --filter ${WEB_PACKAGE} build \\
 && pnpm deploy --legacy --filter ${API_PACKAGE} --prod /out

FROM ${RUNTIME_IMAGE.repository}:${RUNTIME_IMAGE.tag}@${RUNTIME_IMAGE.digest} AS runtime
WORKDIR /app
COPY --from=build /out ./
COPY --from=build /repo/apps/web/dist /app/web-dist
ENV NODE_ENV=production \\
    WEB_DIST_DIR=/app/web-dist
USER nonroot
CMD ["--import", "tsx", "src/main.ts"]
`;

const D7_DOCKERIGNORE = `# Build context of the application image
**/.env*
.git
**/node_modules
**/*.test.ts
**/__fixtures__
!apps/web/.env.example.not-a-match
`;

const TEST_PNPM_PIN = { version: '10.34.9', full: `10.34.9+sha512.${'a'.repeat(128)}` };
const TEST_SECRETS: ReadonlySet<string> = new Set(['DATABASE_URL', 'BETTER_AUTH_SECRETS']);

function mutated(from: string, to: string): Dockerfile {
  expect(D7_DOCKERFILE).toContain(from);
  return parseDockerfile(D7_DOCKERFILE.replace(from, to));
}

describe('the Dockerfile reader', () => {
  it('joins continuations, drops comment lines inside them and keeps stage names', () => {
    const dockerfile = parseDockerfile(D7_DOCKERFILE);

    expect(dockerfile.directives.get('escape')).toBe('\\');
    expect(dockerfile.preamble.map((instruction) => instruction.keyword)).toEqual(['ARG']);
    expect(dockerfile.stages.map((stage) => stage.name)).toEqual(['build', 'runtime']);
    const run = dockerfile.stages[0]?.instructions.find((instruction) =>
      instruction.args.includes('install'),
    );
    expect(run === undefined ? [] : runCommands(run)).toEqual([
      ['pnpm', 'install', '--frozen-lockfile'],
      ['pnpm', '--filter', WEB_PACKAGE, 'build'],
      ['pnpm', 'deploy', '--legacy', '--filter', API_PACKAGE, '--prod', '/out'],
    ]);
    expect(dockerfile.stages[1]?.instructions.at(-1)?.workdir).toBe('/app');
  });

  it('reads heredoc bodies as commands and both ENV forms', () => {
    const dockerfile = parseDockerfile(
      'FROM scratch AS a\nRUN <<EOF\ncorepack enable\npnpm install --frozen-lockfile\nEOF\nENV A 1 2\nENV B="x y" C=z\n',
    );
    const instructions = dockerfile.stages[0]?.instructions ?? [];
    const run = instructions.find((instruction) => instruction.keyword === 'RUN');

    expect(run === undefined ? [] : runCommands(run)).toEqual([
      ['corepack', 'enable'],
      ['pnpm', 'install', '--frozen-lockfile'],
    ]);
    expect(
      instructions
        .filter((instruction) => instruction.keyword === 'ENV')
        .flatMap((instruction) => parseEnv(instruction.args)),
    ).toEqual([
      ['A', '1 2'],
      ['B', 'x y'],
      ['C', 'z'],
    ]);
  });

  it('reads the Secret-class names of secrets.md, braces expanded, and no Setting', () => {
    const names = secretClassNames();

    for (const name of [
      'DATABASE_URL',
      'AUTH_DATABASE_URL',
      'BETTER_AUTH_SECRETS',
      'VISMA_CONNECT_CLIENT_SECRET',
      // The SMTP relay credential (`050` design D3, Q26).
      'SMTP_USERNAME',
      'SMTP_PASSWORD',
      'IDENTITY_TOKEN_HMAC_SECRET',
      'OTEL_EXPORTER_OTLP_HEADERS',
      'OTEL_EXPORTER_OTLP_TRACES_HEADERS',
      'OTEL_EXPORTER_OTLP_METRICS_HEADERS',
      'OTEL_EXPORTER_OTLP_LOGS_HEADERS',
      'PURGE_DATABASE_URL',
      'REVERSAL_DATABASE_URL',
      'PURGE_WARNING_DATABASE_URL',
    ]) {
      expect(names, name).toContain(name);
    }
    for (const name of ['WEB_DIST_DIR', 'NODE_ENV', 'EMAIL_PROVIDER', 'PORT']) {
      expect(names, name).not.toContain(name);
    }
  });

  it("reads the root package.json's pinned pnpm", () => {
    expect(packageManagerPin().version).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('the checks accept D7 and reject each violation', () => {
  const good = parseDockerfile(D7_DOCKERFILE);

  it('accepts the D7 shape', () => {
    expect(checkPins(good)).toEqual([]);
    expect(checkUser(good)).toEqual([]);
    expect(checkPnpmProvisioning(good, TEST_PNPM_PIN)).toEqual([]);
    expect(checkBuildStage(good)).toEqual([]);
    expect(checkRuntimeFiles(good)).toEqual([]);
    expect(checkDefaultCommand(good)).toEqual([]);
    expect(checkNoSecretNames(good, TEST_SECRETS)).toEqual([]);
    expect(checkDockerignore(D7_DOCKERIGNORE)).toEqual([]);
  });

  it('pins: a tag without digest, another digest, an ARG image or an unpinned syntax', () => {
    expect(checkPins(mutated(`@${BUILD_IMAGE.digest} AS build`, ' AS build'))).not.toEqual([]);
    expect(checkPins(mutated(`@${RUNTIME_IMAGE.digest}`, `@sha256:${'0'.repeat(64)}`))).not.toEqual(
      [],
    );
    expect(
      checkPins(mutated(`FROM node:${BUILD_IMAGE.tag}@${BUILD_IMAGE.digest}`, 'FROM ${NODE}')),
    ).not.toEqual([]);
    expect(
      checkPins(parseDockerfile(`# syntax=docker/dockerfile:1\n${D7_DOCKERFILE}`)),
    ).not.toEqual([]);
  });

  it('user: root, 0, a root group or none', () => {
    expect(checkUser(mutated('USER nonroot', 'USER root'))).not.toEqual([]);
    expect(checkUser(mutated('USER nonroot', 'USER 0'))).not.toEqual([]);
    expect(checkUser(mutated('USER nonroot', 'USER 65532:0'))).not.toEqual([]);
    expect(checkUser(mutated('USER nonroot', ''))).not.toEqual([]);
    expect(checkUser(mutated('USER nonroot', 'USER 65532:65532'))).toEqual([]);
  });

  it('pnpm: an unpinned or other global install, latest, or none', () => {
    const unpinned = mutated('RUN corepack enable', 'RUN npm i -g pnpm');
    expect(checkPnpmProvisioning(unpinned, TEST_PNPM_PIN)).not.toEqual([]);
    const other = mutated('RUN corepack enable', 'RUN npm install -g pnpm@9.0.0');
    expect(checkPnpmProvisioning(other, TEST_PNPM_PIN)).not.toEqual([]);
    const latest = mutated('RUN corepack enable', 'RUN corepack prepare pnpm@latest --activate');
    expect(checkPnpmProvisioning(latest, TEST_PNPM_PIN)).not.toEqual([]);
    expect(checkPnpmProvisioning(mutated('RUN corepack enable', ''), TEST_PNPM_PIN)).not.toEqual(
      [],
    );
    const pinned = mutated('RUN corepack enable', 'RUN npm install -g pnpm@10.34.9');
    expect(checkPnpmProvisioning(pinned, TEST_PNPM_PIN)).toEqual([]);
  });

  it('build: no --legacy, no --prod, no frozen install, no web build', () => {
    expect(checkBuildStage(mutated('deploy --legacy', 'deploy'))).not.toEqual([]);
    expect(checkBuildStage(mutated(' --prod /out', ' /out'))).not.toEqual([]);
    expect(checkBuildStage(mutated('install --frozen-lockfile', 'install'))).not.toEqual([]);
    expect(checkBuildStage(mutated(`--filter ${WEB_PACKAGE} build`, 'turbo build'))).not.toEqual(
      [],
    );
  });

  it('runtime files: no WEB_DIST_DIR, a wrong one, node_modules or the context copied', () => {
    expect(
      checkRuntimeFiles(mutated('WEB_DIST_DIR=/app/web-dist', 'OTHER=/app/web-dist')),
    ).not.toEqual([]);
    expect(
      checkRuntimeFiles(mutated('WEB_DIST_DIR=/app/web-dist', 'WEB_DIST_DIR=/app/dist')),
    ).not.toEqual([]);
    expect(
      checkRuntimeFiles(
        mutated('USER nonroot', 'COPY --from=build /repo/node_modules /app/node_modules'),
      ),
    ).not.toEqual([]);
    expect(checkRuntimeFiles(mutated('USER nonroot', 'COPY . /app'))).not.toEqual([]);
    expect(checkRuntimeFiles(mutated('COPY --from=build /out ./', ''))).not.toEqual([]);
  });

  it('default command: shell form, another program or another script', () => {
    const shell = mutated(
      'CMD ["--import", "tsx", "src/main.ts"]',
      'CMD node --import tsx src/main.ts',
    );
    expect(checkDefaultCommand(shell)).not.toEqual([]);
    const nodeOffPath = mutated(
      'CMD ["--import", "tsx", "src/main.ts"]',
      'ENTRYPOINT []\nCMD ["node", "--import", "tsx", "src/main.ts"]',
    );
    expect(checkDefaultCommand(nodeOffPath)).not.toEqual([]);
    const other = mutated('"src/main.ts"', '"scripts/purge-job.ts"');
    expect(checkDefaultCommand(other)).not.toEqual([]);
    const explicit = mutated(
      'CMD ["--import", "tsx", "src/main.ts"]',
      'ENTRYPOINT ["/nodejs/bin/node"]\nCMD ["--import", "tsx", "src/main.ts"]',
    );
    expect(checkDefaultCommand(explicit)).toEqual([]);
  });

  it('secrets: an ENV or ARG named after a secret, in a stage or before the first FROM', () => {
    const env = mutated('ENV NODE_ENV=production', 'ENV NODE_ENV=production DATABASE_URL=x');
    expect(checkNoSecretNames(env, TEST_SECRETS)).not.toEqual([]);
    const arg = mutated('ARG NODE_ENV_DEFAULT=production', 'ARG BETTER_AUTH_SECRETS');
    expect(checkNoSecretNames(arg, TEST_SECRETS)).not.toEqual([]);
    const legacy = mutated('WORKDIR /repo', 'WORKDIR /repo\nENV DATABASE_URL postgres://x');
    expect(checkNoSecretNames(legacy, TEST_SECRETS)).not.toEqual([]);
  });

  it('.dockerignore: root-only patterns, an exception or excluding everything', () => {
    expect(checkDockerignore(D7_DOCKERIGNORE.replace('**/.env*', '.env*'))).not.toEqual([]);
    expect(
      checkDockerignore(D7_DOCKERIGNORE.replace('**/node_modules', 'node_modules')),
    ).not.toEqual([]);
    expect(checkDockerignore(`${D7_DOCKERIGNORE}!**/.env.local\n`)).not.toEqual([]);
    expect(checkDockerignore(`${D7_DOCKERIGNORE}*\n`)).not.toEqual([]);
    expect(checkDockerignore(D7_DOCKERIGNORE.replace('**/__fixtures__\n', ''))).not.toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The Cerbos sidecar image (046 task 2.2; design D7, J2, N14, Q50)
// ---------------------------------------------------------------------------

const CERBOS_DOCKERFILE_PATH = join(repoRoot, 'config', 'cerbos', 'Dockerfile');
const CI_WORKFLOW_PATH = join(repoRoot, '.github', 'workflows', 'ci.yml');
const CERBOS_PRODUCTION_CONFIG_PATH = join(repoRoot, 'config', 'cerbos.production.yaml');

const CERBOS_REPOSITORY = 'ghcr.io/cerbos/cerbos';
/** The pinned Cerbos image's own entry point (`docker image inspect`: `["/cerbos"]`). */
const CERBOS_BASE_ENTRYPOINT: readonly string[] = ['/cerbos'];
/** The pinned Cerbos image's own default command (`docker image inspect`: `["server"]`). */
const CERBOS_BASE_CMD: readonly string[] = ['server'];
const CERBOS_BINARY = '/cerbos';
const POLICIES_SOURCE = 'policies';
const PRODUCTION_CONFIG_SOURCE = 'config/cerbos.production.yaml';

/** The one Cerbos digest `ci.yml` pins (every `docker run` of the engine uses it). */
function ciCerbosDigest(workflow: string): string {
  const digests = new Set(
    [...workflow.matchAll(/ghcr\.io\/cerbos\/cerbos(?::[\w.-]+)?@(sha256:[0-9a-f]{64})/g)].map(
      (match) => match[1] ?? '',
    ),
  );
  const [digest, ...others] = [...digests];
  if (digest === undefined || others.length > 0) {
    throw new Error(
      `ci.yml pins ${String(digests.size)} Cerbos digests, expected exactly one (design D7)`,
    );
  }
  return digest;
}

/** `storage.disk.directory` of a Cerbos configuration: where the engine reads the policies. */
function policiesDirectory(config: string): string {
  const storage = /^storage:[^\n]*\n((?:[ \t]+[^\n]*\n|[ \t]*\n)*)/m.exec(config)?.[1] ?? '';
  const directory = /^[ \t]+directory:[ \t]*['"]?([^'"\s#]+)/m.exec(storage)?.[1];
  if (directory === undefined) {
    throw new Error('the Cerbos configuration names no storage.disk.directory');
  }
  return normalizeDir(directory);
}

/** A build-context source path as Docker reads it: no leading `./`, no trailing `/`. */
function normalizeSource(source: string): string {
  return posix.normalize(source).replace(/^\.\//, '').replace(/\/+$/, '');
}

/** Where `source` lands in the image for this `COPY`. */
function copiedTo(copy: CopyInstruction, source: string, isDirectory: boolean): string {
  const destination = posix.resolve(copy.instruction.workdir, copy.destination);
  if (isDirectory) return normalizeDir(destination);
  const intoDirectory = copy.destination.endsWith('/') || copy.sources.length > 1;
  return normalizeDir(
    intoDirectory ? posix.join(destination, posix.basename(source)) : destination,
  );
}

/** The final stage's `COPY` instructions from the build context (no `--from`). */
function contextCopies(dockerfile: Dockerfile): CopyInstruction[] {
  return (finalStage(dockerfile)?.instructions ?? [])
    .filter((instruction) => instruction.keyword === 'COPY')
    .map(parseCopy)
    .filter((copy) => copy.from === undefined);
}

/** Where the final stage copies `config/cerbos.production.yaml`; `undefined` when it does not. */
function productionConfigInImage(dockerfile: Dockerfile): string | undefined {
  for (const copy of contextCopies(dockerfile)) {
    const source = copy.sources.find((s) => normalizeSource(s) === PRODUCTION_CONFIG_SOURCE);
    if (source !== undefined) return copiedTo(copy, PRODUCTION_CONFIG_SOURCE, false);
  }
  return undefined;
}

function checkCerbosPins(dockerfile: Dockerfile, digest: string): string[] {
  const problems: string[] = [];
  if (dockerfile.stages.length === 0) return ['no FROM instruction'];
  const syntax = dockerfile.directives.get('syntax');
  if (syntax !== undefined && !DIGEST.test(parseImage(syntax).digest ?? '')) {
    problems.push(`the # syntax= frontend ${syntax} is not pinned by digest`);
  }
  for (const stage of dockerfile.stages) {
    const fromEarlierStage = dockerfile.stages.some(
      (other) => other.index < stage.index && other.name === stage.base,
    );
    if (fromEarlierStage) continue;
    if (stage.base.includes('$')) {
      problems.push(`stage ${String(stage.index)}: FROM ${stage.base} is not a literal image`);
    } else if (!DIGEST.test(parseImage(stage.base).digest ?? '')) {
      problems.push(`stage ${String(stage.index)}: FROM ${stage.base} is not pinned by digest`);
    }
  }
  const final = finalStage(dockerfile);
  if (final !== undefined) {
    const image = parseImage(rootImage(dockerfile, final));
    if (image.repository !== CERBOS_REPOSITORY) {
      problems.push(`the sidecar is built on ${image.repository}, not ${CERBOS_REPOSITORY}`);
    } else if (image.digest !== digest) {
      problems.push(`the sidecar's Cerbos image is not ci.yml's digest ${digest}`);
    }
  }
  return problems;
}

function checkCerbosFiles(dockerfile: Dockerfile, enginePoliciesDir: string): string[] {
  const problems: string[] = [];
  const copies = contextCopies(dockerfile);
  const policies = copies.filter((copy) =>
    copy.sources.some((source) => normalizeSource(source) === POLICIES_SOURCE),
  );
  if (policies.length === 0) {
    problems.push('the final stage does not copy policies/ from the build context');
  }
  for (const copy of policies) {
    const landed = copiedTo(copy, POLICIES_SOURCE, true);
    if (copy.sources.length !== 1) {
      problems.push(
        `line ${String(copy.instruction.line)}: policies/ is copied with other sources, so its files do not land in one directory`,
      );
    } else if (landed !== enginePoliciesDir) {
      problems.push(
        `line ${String(copy.instruction.line)}: policies/ lands in ${landed}, but the production configuration reads ${enginePoliciesDir}`,
      );
    }
  }
  if (productionConfigInImage(dockerfile) === undefined) {
    problems.push(
      `the final stage does not copy ${PRODUCTION_CONFIG_SOURCE} from the build context`,
    );
  }
  return problems;
}

/** The value of each `--config=<path>` or `--config <path>` of an argv. */
function configFlags(argv: readonly string[]): string[] {
  const values: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const word = argv[i] ?? '';
    if (word === '--config') values.push(argv[i + 1] ?? '');
    else if (word.startsWith('--config=')) values.push(word.slice('--config='.length));
  }
  return values;
}

function checkCerbosCommand(dockerfile: Dockerfile): string[] {
  const final = finalStage(dockerfile);
  if (final === undefined) return ['no final stage'];
  const problems: string[] = [];
  let entrypoint: readonly string[] | undefined;
  let cmd: readonly string[] | undefined;
  for (const instruction of final.instructions) {
    if (instruction.keyword !== 'ENTRYPOINT' && instruction.keyword !== 'CMD') continue;
    const exec = execForm(instruction.args);
    if (exec === undefined) {
      problems.push(`line ${String(instruction.line)}: ${instruction.keyword} is not exec form`);
      continue;
    }
    if (instruction.keyword === 'ENTRYPOINT') entrypoint = exec;
    else cmd = exec;
  }
  // A declared ENTRYPOINT resets the CMD inherited from the base image.
  const argv = [
    ...(entrypoint ?? CERBOS_BASE_ENTRYPOINT),
    ...(cmd ?? (entrypoint === undefined ? CERBOS_BASE_CMD : [])),
  ];
  if (argv[0] !== CERBOS_BINARY || argv[1] !== 'server') {
    problems.push(`the default command is ${JSON.stringify(argv)}, not ${CERBOS_BINARY} server`);
  }
  const configInImage = productionConfigInImage(dockerfile);
  const configs = configFlags(argv).map((path) => normalizeDir(path));
  if (configInImage === undefined) {
    problems.push(`${PRODUCTION_CONFIG_SOURCE} is not copied, so no command can name it`);
  } else if (configs.length !== 1 || configs[0] !== configInImage) {
    problems.push(
      `the default command names --config ${JSON.stringify(configs)}, not the production file at ${configInImage}`,
    );
  }
  if (argv.some((word) => word === '--set' || word.startsWith('--set='))) {
    problems.push('the default command overrides the production configuration with --set');
  }
  return problems;
}

function realCerbosDockerfile(): Dockerfile {
  expect(
    existsSync(CERBOS_DOCKERFILE_PATH),
    'config/cerbos/Dockerfile must exist (046 task 2.2)',
  ).toBe(true);
  return parseDockerfile(readFileSync(CERBOS_DOCKERFILE_PATH, 'utf8'));
}

describe('The Cerbos sidecar image is built from the pinned engine, the production configuration and the policies (046 task 2.2, design D7, J2, N14)', () => {
  it('builds FROM the Cerbos digest that ci.yml pins, with every FROM pinned by digest', () => {
    const digest = ciCerbosDigest(readFileSync(CI_WORKFLOW_PATH, 'utf8'));
    expect(checkCerbosPins(realCerbosDockerfile(), digest)).toEqual([]);
  });

  it('copies policies/ into the directory the production configuration reads, and config/cerbos.production.yaml', () => {
    const directory = policiesDirectory(readFileSync(CERBOS_PRODUCTION_CONFIG_PATH, 'utf8'));
    expect(checkCerbosFiles(realCerbosDockerfile(), directory)).toEqual([]);
  });

  it('starts cerbos server with the production configuration file, in exec form', () => {
    expect(checkCerbosCommand(realCerbosDockerfile())).toEqual([]);
  });

  it('runs the final stage as a non-root USER', () => {
    expect(checkUser(realCerbosDockerfile())).toEqual([]);
  });
});

const TEST_CERBOS_DIGEST = `sha256:${'c'.repeat(64)}`;

const D7_CERBOS_DOCKERFILE = `# The D7 sidecar shape, for the self-tests.
FROM ${CERBOS_REPOSITORY}:0.55.0@${TEST_CERBOS_DIGEST}
COPY policies/ /policies/
COPY config/cerbos.production.yaml /config/cerbos.production.yaml
USER 65532:65532
CMD ["server", "--config=/config/cerbos.production.yaml"]
`;

function cerbosMutated(from: string, to: string): Dockerfile {
  expect(D7_CERBOS_DOCKERFILE).toContain(from);
  return parseDockerfile(D7_CERBOS_DOCKERFILE.replace(from, to));
}

describe('the sidecar checks accept D7 and reject each violation', () => {
  const good = parseDockerfile(D7_CERBOS_DOCKERFILE);

  it("reads the one Cerbos digest of ci.yml, and the production configuration's policies directory", () => {
    expect(ciCerbosDigest(readFileSync(CI_WORKFLOW_PATH, 'utf8'))).toMatch(DIGEST);
    expect(() =>
      ciCerbosDigest(
        `${CERBOS_REPOSITORY}@sha256:${'a'.repeat(64)}\n${CERBOS_REPOSITORY}@sha256:${'b'.repeat(64)}\n`,
      ),
    ).toThrow();
    expect(() => ciCerbosDigest('image: ghcr.io/cerbos/cerbos:0.55.0\n')).toThrow();
    expect(policiesDirectory(readFileSync(CERBOS_PRODUCTION_CONFIG_PATH, 'utf8'))).toMatch(
      /^\/\S+$/,
    );
    expect(
      policiesDirectory(
        'server:\n  httpListenAddr: x\nstorage:\n  driver: disk\n  disk:\n    watchForChanges: false\n    directory: /srv/p/\nengine: {}\n',
      ),
    ).toBe('/srv/p');
  });

  it('accepts the D7 shape, and an ENTRYPOINT that names the file or a COPY into a directory', () => {
    expect(checkCerbosPins(good, TEST_CERBOS_DIGEST)).toEqual([]);
    expect(checkCerbosFiles(good, '/policies')).toEqual([]);
    expect(checkCerbosCommand(good)).toEqual([]);
    expect(checkUser(good)).toEqual([]);

    const entrypoint = cerbosMutated(
      'CMD ["server", "--config=/config/cerbos.production.yaml"]',
      'ENTRYPOINT ["/cerbos", "server", "--config", "/config/cerbos.production.yaml"]',
    );
    expect(checkCerbosCommand(entrypoint)).toEqual([]);
    const intoDirectory = parseDockerfile(
      D7_CERBOS_DOCKERFILE.replace(
        'COPY config/cerbos.production.yaml /config/cerbos.production.yaml',
        'WORKDIR /etc\nCOPY ./config/cerbos.production.yaml cerbos/',
      ).replace(
        '--config=/config/cerbos.production.yaml',
        '--config=/etc/cerbos/cerbos.production.yaml',
      ),
    );
    expect(checkCerbosFiles(intoDirectory, '/policies')).toEqual([]);
    expect(checkCerbosCommand(intoDirectory)).toEqual([]);
  });

  it('pins: another digest, another repository, a tag without digest or an ARG image', () => {
    const other = cerbosMutated(`@${TEST_CERBOS_DIGEST}`, `@sha256:${'0'.repeat(64)}`);
    expect(checkCerbosPins(other, TEST_CERBOS_DIGEST)).not.toEqual([]);
    const repository = cerbosMutated(`FROM ${CERBOS_REPOSITORY}:`, 'FROM docker.io/cerbos/cerbos:');
    expect(checkCerbosPins(repository, TEST_CERBOS_DIGEST)).not.toEqual([]);
    expect(
      checkCerbosPins(cerbosMutated(`@${TEST_CERBOS_DIGEST}`, ''), TEST_CERBOS_DIGEST),
    ).not.toEqual([]);
    const arg = cerbosMutated(
      `FROM ${CERBOS_REPOSITORY}:0.55.0@${TEST_CERBOS_DIGEST}`,
      'FROM ${CERBOS}',
    );
    expect(checkCerbosPins(arg, TEST_CERBOS_DIGEST)).not.toEqual([]);
  });

  it('files: no policies/, policies/ elsewhere or from another stage, no production configuration', () => {
    expect(
      checkCerbosFiles(cerbosMutated('COPY policies/ /policies/', ''), '/policies'),
    ).not.toEqual([]);
    expect(
      checkCerbosFiles(
        cerbosMutated('COPY policies/ /policies/', 'COPY policies /srv/policies'),
        '/policies',
      ),
    ).not.toEqual([]);
    expect(
      checkCerbosFiles(
        cerbosMutated('COPY policies/ /policies/', 'COPY --from=other /policies /policies'),
        '/policies',
      ),
    ).not.toEqual([]);
    const noConfig = cerbosMutated(
      'COPY config/cerbos.production.yaml /config/cerbos.production.yaml',
      'COPY config/cerbos.yaml /config/cerbos.production.yaml',
    );
    expect(checkCerbosFiles(noConfig, '/policies')).not.toEqual([]);
  });

  it('command: shell form, the development file, no --config, a --set override or another program', () => {
    const shell = cerbosMutated(
      'CMD ["server", "--config=/config/cerbos.production.yaml"]',
      'CMD server --config=/config/cerbos.production.yaml',
    );
    expect(checkCerbosCommand(shell)).not.toEqual([]);
    const development = cerbosMutated(
      '--config=/config/cerbos.production.yaml',
      '--config=/config/cerbos.yaml',
    );
    expect(checkCerbosCommand(development)).not.toEqual([]);
    const inherited = cerbosMutated(
      'CMD ["server", "--config=/config/cerbos.production.yaml"]',
      '',
    );
    expect(checkCerbosCommand(inherited)).not.toEqual([]);
    const override = cerbosMutated(
      '"--config=/config/cerbos.production.yaml"]',
      '"--config=/config/cerbos.production.yaml", "--set=server.httpListenAddr=:3592"]',
    );
    expect(checkCerbosCommand(override)).not.toEqual([]);
    const program = cerbosMutated(
      'CMD ["server", "--config=/config/cerbos.production.yaml"]',
      'ENTRYPOINT ["/bin/sh"]\nCMD ["server", "--config=/config/cerbos.production.yaml"]',
    );
    expect(checkCerbosCommand(program)).not.toEqual([]);
  });

  it('user: root, 0, a root group or none', () => {
    expect(checkUser(cerbosMutated('USER 65532:65532', 'USER root'))).not.toEqual([]);
    expect(checkUser(cerbosMutated('USER 65532:65532', 'USER 0'))).not.toEqual([]);
    expect(checkUser(cerbosMutated('USER 65532:65532', 'USER 65532:0'))).not.toEqual([]);
    expect(checkUser(cerbosMutated('USER 65532:65532', ''))).not.toEqual([]);
  });
});

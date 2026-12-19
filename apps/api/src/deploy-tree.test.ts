/**
 * `046` task 2.1a (design D7, Resolved decisions Q10 and Q58): no test tooling in the
 * deployed tree. Scenario "The image does not run as root"
 * (`specs/platform-deployment/spec.md`), its "no development dependency" clause:
 *
 * - **WHEN** the image's configuration is inspected
 * - **THEN** its user is not root, its base images are pinned by digest, and it holds
 *   no secret value or development dependency
 *
 * The image's `node_modules` is the output of
 * `pnpm deploy --legacy --filter @tayzu/api --prod /out` (D7). Q58 found that this
 * command keeps the optional peers that the lockfile resolved: `better-auth@1.7.7`
 * declares `vitest` as an optional peer, which pnpm resolves to the root's `vitest`
 * (pulling `vite`, `esbuild` and `@vitest/*`), and `drizzle-orm` likewise pulls
 * `@types/pg`. The fix is a pnpm setting in `pnpm-workspace.yaml` plus the reviewed
 * lockfile diff; this test is the guard, whichever setting is chosen.
 *
 * ## Why the lockfile, not `pnpm list`
 *
 * `pnpm deploy` installs exactly what the committed `pnpm-lock.yaml` resolves, so the
 * production dependency closure of `@tayzu/api` is a pure function of that file. Reading
 * it is deterministic and offline: no store, no network, no installed `node_modules`
 * whose state depends on the last `pnpm install`, and no Docker. `pnpm list --prod`
 * reads the installed tree instead, and its JSON shape changes between pnpm releases.
 * The image itself (`/app/node_modules/.pnpm` holds none of these packages) is checked
 * in CI by the `image` job, not here.
 *
 * ## The walk (pnpm lockfile v9)
 *
 * - `importers.<path>` is a workspace package; its `dependencies` and
 *   `optionalDependencies` are production edges, its `devDependencies` are not. A
 *   `link:<relative path>` version is another importer (a workspace package), whose own
 *   production edges are followed in turn.
 * - Any other version `v` of a dependency `n` names the snapshot `n@v` (or `v` itself for
 *   an `npm:` alias). Snapshot keys carry the resolved peers as a suffix, for example
 *   `better-auth@1.7.7(...)(vitest@5.0.2)`.
 * - `snapshots.<key>.dependencies` holds the regular dependencies and the required peers;
 *   `snapshots.<key>.optionalDependencies` holds the optional dependencies **and the
 *   optional peers the lockfile resolved**, which is where Q58's `vitest` sits. Both are
 *   followed: `pnpm deploy --prod` installs them. `packages.<name@version>` (no peer
 *   suffix) only labels an edge as a peer through `peerDependencies` and
 *   `peerDependenciesMeta`.
 * - A dependency that resolves to neither an importer nor a snapshot fails the test, so
 *   a misread lockfile cannot shrink the closure and pass vacuously.
 *
 * The lockfile is read with the small line reader below, not a YAML library: `yaml` is not
 * a dependency of `@tayzu/api`, and the v9 layout is fixed indentation (two spaces per
 * level, single-quoted keys with `''` escapes, `{}` for an empty entry).
 *
 * ## What the closure must not hold
 *
 * - Test tooling by name: `vitest`, `@vitest/*`, `vite`, `esbuild`, `@types/*`,
 *   `playwright`, `playwright-core`, `@playwright/*`, `jsdom`, `happy-dom` and
 *   `@testing-library/*`.
 * - Any package the workspace declares only as a development dependency: a name in some
 *   importer's `devDependencies` that no importer in the closure declares as a
 *   production dependency (for example `drizzle-kit`, a development dependency of
 *   `@tayzu/db`, or `tsx` if `@tayzu/api` ever dropped it).
 * - The reviewed exceptions of `ALLOWED_EDGES`, each an exact edge `parent > child`:
 *   - Q60 (from D7 and Q10): `tsx` is an exact runtime dependency of `@tayzu/api`
 *     (`node --import tsx`), and `tsx` cannot run without `esbuild`, whose install script
 *     stays blocked in `pnpm-workspace.yaml`. So the single edge `tsx > esbuild` is
 *     allowed. `esbuild` reached through any other parent (for example `vite`) still fails.
 *   - Q59: the hard (non-peer) typings dependencies of runtime libraries, which no pnpm
 *     peer setting removes: `@opentelemetry/instrumentation-pg > @types/pg`,
 *     `@opentelemetry/instrumentation-pg > @types/pg-pool`, `protobufjs > @types/node`,
 *     `@types/pg-pool > @types/pg`, and the `@types/node` that those `@types/pg` and
 *     `@types/pg-pool` pull in. A
 *     `@types/*` reached through any other edge, in particular `drizzle-orm > @types/pg`
 *     as an optional peer, still fails.
 *   An allowed edge counts only from a parent that is not itself a violation, so nothing
 *   below a forbidden package that entered another way is ever allowed.
 *
 * Each violation is reported once per package snapshot, with its shortest path from
 * `@tayzu/api` and the kind of its last edge, for example
 * `vitest@5.0.2: @tayzu/api > @tayzu/auth > better-auth > vitest [optional peer]`.
 *
 * ## Not tested here: `pnpm install --frozen-lockfile`
 *
 * The fix must keep `pnpm install --frozen-lockfile` succeeding with the updated lockfile
 * (task 2.1a) and every unit and integration suite green. Both are CI facts: the `ci`
 * workflow and the image's build stage run `pnpm install --frozen-lockfile`, which fails
 * when `pnpm-lock.yaml` and the settings of `pnpm-workspace.yaml` or `package.json`
 * disagree. This test only reads the committed lockfile; it does not run pnpm.
 */
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const LOCKFILE_PATH = join(repoRoot, 'pnpm-lock.yaml');

const API_IMPORTER = 'apps/api';
const API_NAME = '@tayzu/api';

/** Test tooling, by package name. */
const TEST_TOOLING: readonly RegExp[] = [
  /^vitest$/u,
  /^@vitest\//u,
  /^vite$/u,
  /^esbuild$/u,
  /^@types\//u,
  /^playwright$/u,
  /^playwright-core$/u,
  /^@playwright\//u,
  /^jsdom$/u,
  /^happy-dom$/u,
  /^@testing-library\//u,
];

/**
 * The reviewed exceptions: the only edges into a forbidden package that do not fail. Each
 * is an exact edge, parent name > child name. An entry with a `kind` matches only that
 * kind of edge. An allowed edge counts only from a parent that is not itself a violation,
 * so nothing below a forbidden package that entered any other way is ever allowed.
 */
interface AllowedEdge {
  readonly parent: string;
  readonly child: string;
  readonly kind?: EdgeKind;
}

const ALLOWED_EDGES: readonly AllowedEdge[] = [
  // Q60 (D7, Q10): `tsx` is an exact runtime dependency of `@tayzu/api`, and it needs
  // `esbuild` at runtime; `esbuild`'s install script stays blocked in `pnpm-workspace.yaml`.
  { parent: 'tsx', child: 'esbuild' },
  // Q59: `@opentelemetry/instrumentation-pg` declares the `pg` typings as hard
  // dependencies (not peers), which no pnpm peer setting removes. Accepted as reviewed.
  { parent: '@opentelemetry/instrumentation-pg', child: '@types/pg', kind: 'dependency' },
  // Q59: as above, for the `pg-pool` typings.
  { parent: '@opentelemetry/instrumentation-pg', child: '@types/pg-pool', kind: 'dependency' },
  // Q59: `protobufjs` (under `@grpc/proto-loader`, from the OTLP gRPC exporter and the
  // Cerbos gRPC client) declares `@types/node` as a hard dependency. Accepted as reviewed.
  { parent: 'protobufjs', child: '@types/node', kind: 'dependency' },
  // Q59: the `@types/node` that the two allowed typings above pull in themselves. Allowed
  // only below an allowed `@types/pg` or `@types/pg-pool`, never below a peer-pulled one.
  { parent: '@types/pg', child: '@types/node', kind: 'dependency' },
  // Q59: as above, below `@types/pg-pool`.
  { parent: '@types/pg-pool', child: '@types/node', kind: 'dependency' },
  // Q59: `@types/pg-pool` hard-depends on `@types/pg`, a type-declaration edge inside the
  // same `@opentelemetry/instrumentation-pg` hard subtree. Allowed only below an allowed
  // `@types/pg-pool`, never below a peer-pulled one.
  { parent: '@types/pg-pool', child: '@types/pg', kind: 'dependency' },
];

// --- Lockfile reader -------------------------------------------------------------------

type DependencyField = 'dependencies' | 'optionalDependencies' | 'devDependencies';

interface Importer {
  readonly dependencies: Map<string, string>;
  readonly optionalDependencies: Map<string, string>;
  readonly devDependencies: Map<string, string>;
}

interface Snapshot {
  readonly dependencies: Map<string, string>;
  readonly optionalDependencies: Map<string, string>;
}

interface PackageMeta {
  readonly peers: Set<string>;
  readonly optionalPeers: Set<string>;
}

interface Lockfile {
  lockfileVersion: string;
  readonly importers: Map<string, Importer>;
  readonly packages: Map<string, PackageMeta>;
  readonly snapshots: Map<string, Snapshot>;
}

const DEPENDENCY_FIELDS: readonly DependencyField[] = [
  'dependencies',
  'optionalDependencies',
  'devDependencies',
];

function isDependencyField(field: string | undefined): field is DependencyField {
  return DEPENDENCY_FIELDS.some((candidate) => candidate === field);
}

function unquote(value: string): string {
  const text = value.trim();
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replaceAll("''", "'");
  }
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return JSON.parse(text) as string;
  }
  return text;
}

/** Splits `key: rest` (or `key:`), where `key` may be single-quoted. */
function splitKey(content: string): { key: string; rest: string } {
  if (content.startsWith("'")) {
    let index = 1;
    while (index < content.length) {
      if (content[index] === "'") {
        if (content[index + 1] === "'") {
          index += 2;
          continue;
        }
        break;
      }
      index += 1;
    }
    const key = content.slice(1, index).replaceAll("''", "'");
    const after = content.slice(index + 1);
    return { key, rest: after.startsWith(':') ? after.slice(1).trim() : after.trim() };
  }
  const separator = content.indexOf(': ');
  if (separator !== -1) {
    return { key: content.slice(0, separator), rest: content.slice(separator + 2).trim() };
  }
  if (content.endsWith(':')) {
    return { key: content.slice(0, -1), rest: '' };
  }
  return { key: content, rest: '' };
}

function parseLockfile(text: string): Lockfile {
  const lock: Lockfile = {
    lockfileVersion: '',
    importers: new Map(),
    packages: new Map(),
    snapshots: new Map(),
  };
  let section = '';
  let entry = '';
  let field: string | undefined;
  let sub: string | undefined;

  for (const raw of text.split(/\r?\n/u)) {
    const content = raw.trimStart();
    if (content === '' || content.startsWith('#')) {
      continue;
    }
    const indent = raw.length - content.length;
    const { key, rest } = splitKey(content);

    if (indent === 0) {
      section = key;
      entry = '';
      field = undefined;
      sub = undefined;
      if (key === 'lockfileVersion') {
        lock.lockfileVersion = unquote(rest);
      }
      continue;
    }

    if (indent === 2) {
      entry = key;
      field = undefined;
      sub = undefined;
      if (section === 'importers') {
        lock.importers.set(key, {
          dependencies: new Map(),
          optionalDependencies: new Map(),
          devDependencies: new Map(),
        });
      } else if (section === 'packages') {
        lock.packages.set(key, { peers: new Set(), optionalPeers: new Set() });
      } else if (section === 'snapshots') {
        lock.snapshots.set(key, { dependencies: new Map(), optionalDependencies: new Map() });
      }
      continue;
    }

    if (indent === 4) {
      field = key;
      sub = undefined;
      continue;
    }

    if (indent === 6) {
      sub = key;
      if (
        section === 'snapshots' &&
        (field === 'dependencies' || field === 'optionalDependencies')
      ) {
        lock.snapshots.get(entry)?.[field].set(key, unquote(rest));
      } else if (section === 'packages' && field === 'peerDependencies') {
        lock.packages.get(entry)?.peers.add(key);
      }
      continue;
    }

    if (indent === 8 && sub !== undefined) {
      if (section === 'importers' && key === 'version' && isDependencyField(field)) {
        lock.importers.get(entry)?.[field].set(sub, unquote(rest));
      } else if (
        section === 'packages' &&
        field === 'peerDependenciesMeta' &&
        key === 'optional' &&
        rest === 'true'
      ) {
        lock.packages.get(entry)?.optionalPeers.add(sub);
      }
    }
  }
  return lock;
}

// --- Graph walk ------------------------------------------------------------------------

type EdgeKind =
  'dependency' | 'optional dependency' | 'workspace dependency' | 'peer' | 'optional peer';

interface Edge {
  readonly from: string;
  readonly to: string;
  readonly kind: EdgeKind;
}

interface ClosureNode {
  /** The package name (an importer's name is the name its dependent uses for it). */
  readonly name: string;
  /** The shortest path of package names from the root, the root and this node included. */
  readonly path: readonly string[];
}

interface Closure {
  readonly nodes: Map<string, ClosureNode>;
  readonly edges: readonly Edge[];
}

const importerId = (path: string): string => `importer:${path}`;
const snapshotId = (key: string): string => `snapshot:${key}`;

/** `@scope/name@1.0.0(peer@2.0.0)` to `@scope/name`. */
function packageNameOf(snapshotKey: string): string {
  const at = snapshotKey.indexOf('@', snapshotKey.startsWith('@') ? 1 : 0);
  return at === -1 ? snapshotKey : snapshotKey.slice(0, at);
}

/** `name@1.0.0(peer@2.0.0)` to `name@1.0.0`, the `packages` key. */
function packageKeyOf(snapshotKey: string): string {
  const paren = snapshotKey.indexOf('(');
  return paren === -1 ? snapshotKey : snapshotKey.slice(0, paren);
}

function resolveDependency(
  lock: Lockfile,
  fromImporter: string | undefined,
  name: string,
  version: string,
): { readonly id: string; readonly name: string; readonly workspace: boolean } {
  if (version.startsWith('link:')) {
    if (fromImporter === undefined) {
      throw new Error(`a package snapshot links to a workspace path: ${name}@${version}`);
    }
    const target = posix.normalize(posix.join(fromImporter, version.slice('link:'.length)));
    if (!lock.importers.has(target)) {
      throw new Error(`link:${target} (${name}, from ${fromImporter}) is not a lockfile importer`);
    }
    return { id: importerId(target), name, workspace: true };
  }
  const direct = `${name}@${version}`;
  if (lock.snapshots.has(direct)) {
    return { id: snapshotId(direct), name, workspace: false };
  }
  if (lock.snapshots.has(version)) {
    return { id: snapshotId(version), name: packageNameOf(version), workspace: false };
  }
  throw new Error(`dependency ${name}@${version} resolves to no lockfile snapshot`);
}

function productionClosure(lock: Lockfile, rootImporter: string, rootName: string): Closure {
  const rootId = importerId(rootImporter);
  if (!lock.importers.has(rootImporter)) {
    throw new Error(`the lockfile has no importer ${rootImporter}`);
  }
  const nodes = new Map<string, ClosureNode>([[rootId, { name: rootName, path: [rootName] }]]);
  const edges: Edge[] = [];
  const queue: string[] = [rootId];

  for (let head = 0; head < queue.length; head += 1) {
    const id = queue[head];
    if (id === undefined) {
      break;
    }
    const node = nodes.get(id);
    if (node === undefined) {
      throw new Error(`unvisited node in the queue: ${id}`);
    }

    const outgoing: { name: string; version: string; optional: boolean }[] = [];
    let fromImporter: string | undefined;
    let meta: PackageMeta | undefined;

    if (id.startsWith('importer:')) {
      fromImporter = id.slice('importer:'.length);
      const importer = lock.importers.get(fromImporter);
      if (importer === undefined) {
        throw new Error(`missing importer ${fromImporter}`);
      }
      for (const [name, version] of importer.dependencies) {
        outgoing.push({ name, version, optional: false });
      }
      for (const [name, version] of importer.optionalDependencies) {
        outgoing.push({ name, version, optional: true });
      }
    } else {
      const key = id.slice('snapshot:'.length);
      const snapshot = lock.snapshots.get(key);
      if (snapshot === undefined) {
        throw new Error(`missing snapshot ${key}`);
      }
      meta = lock.packages.get(packageKeyOf(key));
      for (const [name, version] of snapshot.dependencies) {
        outgoing.push({ name, version, optional: false });
      }
      for (const [name, version] of snapshot.optionalDependencies) {
        outgoing.push({ name, version, optional: true });
      }
    }

    for (const dependency of outgoing) {
      const target = resolveDependency(lock, fromImporter, dependency.name, dependency.version);
      let kind: EdgeKind;
      if (target.workspace) {
        kind = 'workspace dependency';
      } else if (meta?.peers.has(dependency.name) === true) {
        kind =
          meta.optionalPeers.has(dependency.name) || dependency.optional ? 'optional peer' : 'peer';
      } else {
        kind = dependency.optional ? 'optional dependency' : 'dependency';
      }
      edges.push({ from: id, to: target.id, kind });
      if (!nodes.has(target.id)) {
        nodes.set(target.id, { name: target.name, path: [...node.path, target.name] });
        queue.push(target.id);
      }
    }
  }
  return { nodes, edges };
}

// --- Violations ------------------------------------------------------------------------

function displayKey(id: string, node: ClosureNode): string {
  return id.startsWith('snapshot:') ? packageKeyOf(id.slice('snapshot:'.length)) : node.name;
}

/** Names that some importer declares only as a development dependency. */
function developmentOnlyNames(lock: Lockfile, closure: Closure): Set<string> {
  const production = new Set<string>();
  for (const [id] of closure.nodes) {
    if (!id.startsWith('importer:')) {
      continue;
    }
    const importer = lock.importers.get(id.slice('importer:'.length));
    for (const name of importer?.dependencies.keys() ?? []) {
      production.add(name);
    }
    for (const name of importer?.optionalDependencies.keys() ?? []) {
      production.add(name);
    }
  }
  const developmentOnly = new Set<string>();
  for (const importer of lock.importers.values()) {
    for (const name of importer.devDependencies.keys()) {
      if (!production.has(name)) {
        developmentOnly.add(name);
      }
    }
  }
  return developmentOnly;
}

/**
 * One line per forbidden package snapshot in the closure: its shortest path from the root
 * through a violating edge, and that edge's kind. Sorted, so a diff is stable.
 *
 * An edge into a forbidden package violates unless it is an allowed edge whose parent is
 * not itself a violation. Violations are computed to a fixpoint, so an allowed edge below
 * a forbidden package that entered any other way (for example the `@types/node` of a
 * peer-pulled `@types/pg`) violates too.
 */
function testToolingViolations(lock: Lockfile, closure: Closure): string[] {
  const developmentOnly = developmentOnlyNames(lock, closure);
  const isForbidden = (name: string): boolean =>
    TEST_TOOLING.some((pattern) => pattern.test(name)) || developmentOnly.has(name);
  const isAllowed = (parent: string, child: string, kind: EdgeKind): boolean =>
    ALLOWED_EDGES.some(
      (allowed) =>
        allowed.parent === parent &&
        allowed.child === child &&
        (allowed.kind === undefined || allowed.kind === kind),
    );

  for (const edge of closure.edges) {
    if (!closure.nodes.has(edge.from) || !closure.nodes.has(edge.to)) {
      throw new Error(`edge outside the closure: ${edge.from} > ${edge.to}`);
    }
  }

  const violating = new Set<string>();
  const violatingEdges = new Set<Edge>();
  for (let changed = true; changed;) {
    changed = false;
    for (const edge of closure.edges) {
      const from = closure.nodes.get(edge.from);
      const to = closure.nodes.get(edge.to);
      if (from === undefined || to === undefined || violatingEdges.has(edge)) {
        continue;
      }
      if (!isForbidden(to.name)) {
        continue;
      }
      if (isAllowed(from.name, to.name, edge.kind) && !violating.has(edge.from)) {
        continue;
      }
      violatingEdges.add(edge);
      violating.add(edge.to);
      changed = true;
    }
  }

  const best = new Map<string, { readonly path: readonly string[]; readonly kind: EdgeKind }>();
  for (const edge of violatingEdges) {
    const from = closure.nodes.get(edge.from);
    const to = closure.nodes.get(edge.to);
    if (from === undefined || to === undefined) {
      continue;
    }
    const path = [...from.path, to.name];
    const key = displayKey(edge.to, to);
    const current = best.get(key);
    if (current === undefined || path.length < current.path.length) {
      best.set(key, { path, kind: edge.kind });
    }
  }
  return [...best].map(([key, { path, kind }]) => `${key}: ${path.join(' > ')} [${kind}]`).sort();
}

// --- Self-test fixture -----------------------------------------------------------------

/**
 * A tiny v9 lockfile with Q58's shape: `@tayzu/api` depends on `tsx` (which needs
 * `esbuild`) and on the workspace package `@tayzu/auth`, whose `better-auth` has `vitest`
 * resolved as an optional peer; `vitest` pulls `vite` (and through it `esbuild`) and
 * `@vitest/expect`. `@types/pg` is only a development dependency of `@tayzu/api`, and the
 * root's `vitest` is a development dependency.
 */
const PEER_PULLED_VITEST = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    devDependencies:
      vitest:
        specifier: ^5.0.2
        version: 5.0.2(vite@8.3.5(esbuild@0.28.2))

  apps/api:
    dependencies:
      '@tayzu/auth':
        specifier: workspace:*
        version: link:../../packages/auth
      tsx:
        specifier: 4.23.15
        version: 4.23.15
    devDependencies:
      '@types/pg':
        specifier: ^8.23.1
        version: 8.23.1

  packages/auth:
    dependencies:
      better-auth:
        specifier: 1.7.7
        version: 1.7.7(vitest@5.0.2)

packages:

  '@types/pg@8.23.1':
    resolution: {integrity: sha512-x}

  '@vitest/expect@5.0.2':
    resolution: {integrity: sha512-x}

  better-auth@1.7.7:
    resolution: {integrity: sha512-x}
    peerDependencies:
      vitest: ^2.0.0 || ^3.0.0 || ^4.0.0 || ^5.0.0
    peerDependenciesMeta:
      vitest:
        optional: true

  esbuild@0.28.2:
    resolution: {integrity: sha512-x}
    hasBin: true

  tsx@4.23.15:
    resolution: {integrity: sha512-x}
    hasBin: true

  vite@8.3.5:
    resolution: {integrity: sha512-x}
    peerDependencies:
      esbuild: ^0.27.0 || ^0.28.0
    peerDependenciesMeta:
      esbuild:
        optional: true

  vitest@5.0.2:
    resolution: {integrity: sha512-x}

snapshots:

  '@types/pg@8.23.1': {}

  '@vitest/expect@5.0.2': {}

  better-auth@1.7.7(vitest@5.0.2):
    optionalDependencies:
      vitest: 5.0.2(vite@8.3.5(esbuild@0.28.2))

  esbuild@0.28.2: {}

  tsx@4.23.15:
    dependencies:
      esbuild: 0.28.2

  vite@8.3.5(esbuild@0.28.2):
    optionalDependencies:
      esbuild: 0.28.2

  vitest@5.0.2(vite@8.3.5(esbuild@0.28.2)):
    dependencies:
      '@vitest/expect': 5.0.2
      vite: 8.3.5(esbuild@0.28.2)
`;

/** The same tree after a Q58 fix: `better-auth`'s optional `vitest` peer is not resolved. */
const PEER_NOT_RESOLVED = PEER_PULLED_VITEST.replace(
  `        version: 1.7.7(vitest@5.0.2)`,
  `        version: 1.7.7`,
).replace(
  `  better-auth@1.7.7(vitest@5.0.2):
    optionalDependencies:
      vitest: 5.0.2(vite@8.3.5(esbuild@0.28.2))
`,
  `  better-auth@1.7.7: {}
`,
);

/**
 * Q59's shape: `@opentelemetry/instrumentation-pg` hard-depends on `@types/pg@8.15.6` and
 * `@types/pg-pool`, each of which pulls `@types/node` here; `protobufjs` hard-depends on
 * `@types/node`.
 * All of these are allowed. `drizzle-orm` has `@types/pg@8.23.1` resolved as an optional
 * peer (from `@tayzu/api`'s development dependency), which pulls the same `@types/node`.
 */
const TYPINGS_HARD_AND_PEER = `lockfileVersion: '9.0'

importers:

  apps/api:
    dependencies:
      '@opentelemetry/instrumentation-pg':
        specifier: 0.74.0
        version: 0.74.0
      drizzle-orm:
        specifier: ^0.45.3
        version: 0.45.3(@types/pg@8.23.1)
      protobufjs:
        specifier: 7.6.6
        version: 7.6.6
    devDependencies:
      '@types/pg':
        specifier: ^8.23.1
        version: 8.23.1

packages:

  '@opentelemetry/instrumentation-pg@0.74.0':
    resolution: {integrity: sha512-x}

  '@types/node@22.20.4':
    resolution: {integrity: sha512-x}

  '@types/pg-pool@2.0.7':
    resolution: {integrity: sha512-x}

  '@types/pg@8.15.6':
    resolution: {integrity: sha512-x}

  '@types/pg@8.23.1':
    resolution: {integrity: sha512-x}

  drizzle-orm@0.45.3:
    resolution: {integrity: sha512-x}
    peerDependencies:
      '@types/pg': '*'
    peerDependenciesMeta:
      '@types/pg':
        optional: true

  protobufjs@7.6.6:
    resolution: {integrity: sha512-x}

snapshots:

  '@opentelemetry/instrumentation-pg@0.74.0':
    dependencies:
      '@types/pg': 8.15.6
      '@types/pg-pool': 2.0.7

  '@types/node@22.20.4': {}

  '@types/pg-pool@2.0.7':
    dependencies:
      '@types/node': 22.20.4

  '@types/pg@8.15.6':
    dependencies:
      '@types/node': 22.20.4

  '@types/pg@8.23.1':
    dependencies:
      '@types/node': 22.20.4

  drizzle-orm@0.45.3(@types/pg@8.23.1):
    optionalDependencies:
      '@types/pg': 8.23.1

  protobufjs@7.6.6:
    dependencies:
      '@types/node': 22.20.4
`;

/** The same tree after a Q58 fix: `drizzle-orm`'s optional `@types/pg` peer is not resolved. */
const TYPINGS_HARD_ONLY = TYPINGS_HARD_AND_PEER.replace(
  `        version: 0.45.3(@types/pg@8.23.1)`,
  `        version: 0.45.3`,
).replace(
  `  drizzle-orm@0.45.3(@types/pg@8.23.1):
    optionalDependencies:
      '@types/pg': 8.23.1
`,
  `  drizzle-orm@0.45.3: {}
`,
);

function violationsOf(text: string): string[] {
  const lock = parseLockfile(text);
  return testToolingViolations(lock, productionClosure(lock, API_IMPORTER, API_NAME));
}

describe('the production dependency walk over pnpm-lock.yaml (self-test)', () => {
  it('finds a vitest pulled in as a resolved optional peer, and the tooling below it', () => {
    expect(violationsOf(PEER_PULLED_VITEST)).toEqual([
      '@vitest/expect@5.0.2: @tayzu/api > @tayzu/auth > better-auth > vitest > @vitest/expect [dependency]',
      'esbuild@0.28.2: @tayzu/api > @tayzu/auth > better-auth > vitest > vite > esbuild [optional peer]',
      'vite@8.3.5: @tayzu/api > @tayzu/auth > better-auth > vitest > vite [dependency]',
      'vitest@5.0.2: @tayzu/api > @tayzu/auth > better-auth > vitest [optional peer]',
    ]);
  });

  it('allows tsx > esbuild (Q60), and does not follow devDependencies', () => {
    const lock = parseLockfile(PEER_NOT_RESOLVED);
    const closure = productionClosure(lock, API_IMPORTER, API_NAME);
    const names = [...closure.nodes.values()].map((node) => node.name).sort();
    expect(names).toEqual(['@tayzu/api', '@tayzu/auth', 'better-auth', 'esbuild', 'tsx']);
    expect(testToolingViolations(lock, closure)).toEqual([]);
  });

  it('allows the Q59 hard typings edges of runtime libraries', () => {
    const lock = parseLockfile(TYPINGS_HARD_ONLY);
    const closure = productionClosure(lock, API_IMPORTER, API_NAME);
    const names = [...closure.nodes.values()].map((node) => node.name).sort();
    expect(names).toEqual([
      '@opentelemetry/instrumentation-pg',
      '@tayzu/api',
      '@types/node',
      '@types/pg',
      '@types/pg-pool',
      'drizzle-orm',
      'protobufjs',
    ]);
    expect(testToolingViolations(lock, closure)).toEqual([]);
  });

  it('does not let the Q59 exceptions hide a peer-pulled @types/pg or what it pulls', () => {
    expect(violationsOf(TYPINGS_HARD_AND_PEER)).toEqual([
      '@types/node@22.20.4: @tayzu/api > drizzle-orm > @types/pg > @types/node [dependency]',
      '@types/pg@8.23.1: @tayzu/api > drizzle-orm > @types/pg [optional peer]',
    ]);
  });

  it('allows a Q59 edge only as a hard dependency, never as a peer', () => {
    const asPeer = TYPINGS_HARD_ONLY.replace(
      `  '@opentelemetry/instrumentation-pg@0.74.0':
    resolution: {integrity: sha512-x}
`,
      `  '@opentelemetry/instrumentation-pg@0.74.0':
    resolution: {integrity: sha512-x}
    peerDependencies:
      '@types/pg': '*'
    peerDependenciesMeta:
      '@types/pg':
        optional: true
`,
    );
    expect(violationsOf(asPeer)).toEqual([
      '@types/node@22.20.4: @tayzu/api > @opentelemetry/instrumentation-pg > @types/pg > @types/node [dependency]',
      '@types/pg@8.15.6: @tayzu/api > @opentelemetry/instrumentation-pg > @types/pg [optional peer]',
    ]);
  });

  it('reports a package the workspace declares only as a development dependency', () => {
    const withDrizzleKit = PEER_NOT_RESOLVED.replace(
      `  better-auth@1.7.7: {}
`,
      `  better-auth@1.7.7:
    optionalDependencies:
      drizzle-kit: 0.31.11

  drizzle-kit@0.31.11: {}
`,
    ).replace(
      `  packages/auth:
`,
      `  packages/auth:
    devDependencies:
      drizzle-kit:
        specifier: ^0.31.11
        version: 0.31.11
`,
    );
    expect(violationsOf(withDrizzleKit)).toEqual([
      'drizzle-kit@0.31.11: @tayzu/api > @tayzu/auth > better-auth > drizzle-kit [optional dependency]',
    ]);
  });

  it('fails on a dependency that resolves to no snapshot, so a misread cannot pass', () => {
    const broken = PEER_NOT_RESOLVED.replace(
      `  tsx@4.23.15:
    dependencies:
      esbuild: 0.28.2
`,
      `  tsx@4.23.15:
    dependencies:
      esbuild: 0.99.0
`,
    );
    expect(() => violationsOf(broken)).toThrow(
      /esbuild@0\.99\.0 resolves to no lockfile snapshot/u,
    );
  });
});

describe('the deployed tree of @tayzu/api (scenario "The image does not run as root")', () => {
  const lock = parseLockfile(readFileSync(LOCKFILE_PATH, 'utf8'));

  it('reads a pnpm v9 lockfile whose @tayzu/api closure holds the runtime packages', () => {
    expect(lock.lockfileVersion).toBe('9.0');
    const closure = productionClosure(lock, API_IMPORTER, API_NAME);
    const names = new Set([...closure.nodes.values()].map((node) => node.name));
    for (const runtime of [
      '@tayzu/auth',
      '@tayzu/authz',
      '@tayzu/catalog',
      '@tayzu/db',
      '@tayzu/observability',
      'better-auth',
      '@cerbos/grpc',
      'drizzle-orm',
      'fastify',
      'pg',
      'tsx',
    ]) {
      expect(names.has(runtime), runtime).toBe(true);
    }
  });

  it('No development dependency in the image: the production closure holds no test tooling', () => {
    const closure = productionClosure(lock, API_IMPORTER, API_NAME);
    expect(testToolingViolations(lock, closure)).toEqual([]);
  });
});

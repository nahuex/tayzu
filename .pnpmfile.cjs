// pnpm install hook (046 design D7, Resolved decisions Q58 and Q61).
//
// `pnpm deploy --legacy --filter @tayzu/api --prod` keeps the optional peers that the
// lockfile resolved, so `better-auth > vitest` and `better-auth > drizzle-kit` pulled test
// tooling into the image, and `drizzle-orm > @types/pg` pulled typings. pnpm 10 has no
// setting that drops an optional peer (Q61), so this hook deletes exactly those three
// from `peerDependencies` and `peerDependenciesMeta`.
//
// Each removal is keyed to the reviewed version. A bump to another version leaves the
// package untouched on purpose: the peer comes back, `apps/api/src/deploy-tree.test.ts`
// fails, and the new version gets reviewed before this key moves. The lockfile records
// this file's checksum (`pnpmfileChecksum`), so `pnpm install --frozen-lockfile` fails if
// the hook drifts from the committed lockfile.
'use strict';

/** Package name to [version predicate, optional peers to delete]. */
const REMOVED_PEERS = {
  'better-auth': [(version) => version === '1.7.16', ['vitest', 'drizzle-kit']],
  'drizzle-orm': [(version) => version.startsWith('0.45.'), ['@types/pg']],
};

function readPackage(pkg) {
  const rule = Object.hasOwn(REMOVED_PEERS, pkg.name) ? REMOVED_PEERS[pkg.name] : undefined;
  if (rule === undefined || !rule[0](pkg.version)) {
    return pkg;
  }
  for (const peer of rule[1]) {
    if (pkg.peerDependencies) delete pkg.peerDependencies[peer];
    if (pkg.peerDependenciesMeta) delete pkg.peerDependenciesMeta[peer];
  }
  return pkg;
}

module.exports = { hooks: { readPackage } };

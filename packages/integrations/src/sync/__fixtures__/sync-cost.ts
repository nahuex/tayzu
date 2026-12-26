/** What a sync asks of PostgreSQL and of Cerbos, and how long it takes (056 design D5). */
import type { RunReport } from '../full-sync.js';
import { authz } from '../../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import { type openSyncWorld, PULL_REQUESTS, pullRequest } from './sync-world.js';
import { REPOSITORIES, repositories } from './sync-world.js';

const PAGE = 100;

export interface SyncCost {
  readonly report: RunReport;
  readonly ms: number;
  readonly transactions: number;
  readonly questions: number;
}

/** Counts while `run` runs. Nothing else may use `world` at the same time. */
export async function costOf(
  world: ReturnType<typeof openSyncWorld>,
  run: () => Promise<RunReport>,
): Promise<SyncCost> {
  let transactions = 0;
  let questions = 0;
  const onAcquire = (): void => {
    transactions += 1;
  };
  const ask = authz.checkResources.bind(authz);
  authz.checkResources = (...args) => {
    questions += 1;
    return ask(...args);
  };
  world.pool.on('acquire', onAcquire);
  const startedAt = performance.now();
  try {
    const report = await run();
    return { report, ms: performance.now() - startedAt, transactions, questions };
  } finally {
    world.pool.off('acquire', onAcquire);
    authz.checkResources = ask;
  }
}

/** A first sync of `count` repositories, each with a pull request, and another one with no change. */
export async function measureSyncs(world: ReturnType<typeof openSyncWorld>, count: number) {
  const tenant = await world.newTenant();
  const github = await tenant.connect(REPOSITORIES, PULL_REQUESTS);
  const inPages = <Item>(items: readonly Item[]) =>
    Array.from({ length: Math.ceil(items.length / PAGE) }, (_, page) =>
      items.slice(page * PAGE, (page + 1) * PAGE),
    );
  const all = repositories(count / 2);
  github.source.set('repository', ...inPages(all));
  github.source.set(
    'pull-request',
    ...inPages(all.map(({ name }) => pullRequest(`pr-${name}`, name))),
  );
  return {
    created: await costOf(world, () => github.sync()),
    unchanged: await costOf(world, () => github.sync()),
  };
}

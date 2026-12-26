/** `pnpm --filter @tayzu/integrations bench [objects]`: how long a sync takes (056 design D5). */
import { measureSyncs } from './sync-cost.js';
import { openSyncWorld } from './sync-world.js';

const count = Number(process.argv[2] ?? 1_000);
const world = openSyncWorld();
try {
  await world.prepare();
  for (const [name, cost] of Object.entries(await measureSyncs(world, count))) {
    const { ms, transactions, questions, report } = cost;
    const seconds = (ms / 1_000).toFixed(1);
    process.stdout.write(
      `${name}: ${String(count)} objects in ${seconds} s, ${String(transactions)} transactions, ` +
        `${String(questions)} questions to Cerbos, ${String(report.problemCount)} problems\n`,
    );
  }
} finally {
  await world.close();
}

/** One batch of live events, from the queue (004 design D6, D7). */
import type { EventBatch } from '../queue/queue.js';
import { processEvents } from '../sync/process-events.js';
import { loadIntegration } from './load-integration.js';
import type { TurnResult } from './loop.js';
import type { TurnOptions } from './process-run.js';

export async function processBatch(batch: EventBatch, options: TurnOptions): Promise<TurnResult> {
  const { queue, appPool, sources, entities, evaluatorFactory, leaseMs, signal, beat } = options;
  const integration = await loadIntegration(appPool, sources, batch);
  // Its events are never taken again, and the retention deletes them.
  if (integration === undefined) return 'worked';

  let result: TurnResult = 'worked';
  const evaluator = evaluatorFactory();
  try {
    await processEvents(batch, {
      queue: {
        ...queue,
        renewEvents: async (...args) => {
          const renewed = await queue.renewEvents(...args);
          if (renewed) beat();
          return renewed;
        },
      },
      // Without a valid mapping nothing is read, and the state of the installation still changes.
      integration: { ...integration, mapping: integration.mapping ?? { resources: [] } },
      adapter: integration.adapter,
      evaluator,
      entities,
      pool: appPool,
      leaseMs,
      signal,
      onUnexpected: (error) => {
        result = 'failed';
        options.onUnexpected(error);
      },
    });
  } finally {
    await evaluator.close();
  }
  return result;
}

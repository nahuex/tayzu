/** One batch of live events, from the queue (004 design D6, D7). */
import type { TurnResult } from '@tayzu/db/worker';

import type { EventBatch } from '../queue/queue.js';
import { processEvents } from '../sync/process-events.js';
import { entityCounter, eventObserver } from '../telemetry/instruments.js';
import { loadIntegration } from './load-integration.js';
import type { TurnOptions } from './process-run.js';

export async function processBatch(batch: EventBatch, options: TurnOptions): Promise<TurnResult> {
  const { queue, appPool, sources, entities, evaluatorFactory, leaseMs, signal, beat, deadline } =
    options;
  const integration = await loadIntegration(appPool, sources, batch);
  // Its events are never taken again, and the retention deletes them.
  if (integration === undefined) return 'worked';

  const { kind } = integration.adapter;
  const observe = eventObserver({ tenantId: batch.tenantId, kind });
  let result: TurnResult = 'worked';
  const evaluator = evaluatorFactory(batch.tenantId);
  try {
    await processEvents(batch, {
      queue: {
        ...queue,
        renewEvents: async (...args) => {
          const renewed = await queue.renewEvents(...args);
          if (renewed) beat();
          return renewed;
        },
        finishEvent: async (event) => {
          const isFinished = await queue.finishEvent(event);
          observe(event.type, isFinished ? 'processed' : 'lost');
          return isFinished;
        },
        retryEvent: async (event) => {
          const answer = await queue.retryEvent(event);
          observe(event.type, answer === 'waiting' ? 'retried' : answer);
          return answer;
        },
        postponeEvent: async (event, until) => {
          const isPostponed = await queue.postponeEvent(event, until);
          observe(event.type, isPostponed ? 'postponed' : 'lost');
          return isPostponed;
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
      deadline,
      onCount: entityCounter(kind),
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

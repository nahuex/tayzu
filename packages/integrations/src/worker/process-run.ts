/** One full sync, from the queue to its report (004 design D5, D7, D9). */
import { withTenantTransaction } from '@tayzu/db';

import { type SourceAdapter, SourceError } from '../adapters/types.js';
import type { Evaluator } from '../mapping/evaluator.js';
import {
  selectAcceptDeletions,
  selectMappingState,
} from '../persistence/integrations-repository.js';
import type { Pool } from '../queue/database.js';
import { type Lease, withLease } from '../queue/lease.js';
import { type FinalState, type Queue, type RunToDo, saveReport } from '../queue/queue.js';
import { runFullSync, type RunReport } from '../sync/full-sync.js';
import { toStoredReport } from '../sync/report.js';
import type { EntityWriter } from '../sync/write-entity.js';
import { entityCounter, observeRun } from '../telemetry/instruments.js';
import { loadIntegration } from './load-integration.js';
import type { TurnResult } from './loop.js';

/** What a turn needs, for a run and for a batch of events. */
export interface TurnOptions {
  readonly queue: Queue;
  /** As `tayzu_app`. */
  readonly appPool: Pool;
  readonly sources: readonly SourceAdapter[];
  readonly entities: EntityWriter['entities'];
  readonly evaluatorFactory: () => Pick<Evaluator, 'evaluate' | 'close'>;
  readonly leaseMs: number;
  readonly signal: AbortSignal;
  readonly beat: () => void;
  /** True when the turn took its time. */
  readonly deadline: () => boolean;
  readonly onUnexpected: (error: unknown) => void;
}

function wasRefused({ reason, problems }: RunReport): boolean {
  const code = 'source_unauthorized';
  return reason === code || problems.some((problem) => problem.code === code);
}

export function processRun(run: RunToDo, options: TurnOptions): Promise<TurnResult> {
  return observeRun(run, (ended) => syncAndFinish(run, options, ended));
}

async function syncAndFinish(
  run: RunToDo,
  options: TurnOptions,
  ended: (state: FinalState, reason?: string) => void,
): Promise<TurnResult> {
  const { queue, appPool, sources, entities, evaluatorFactory, leaseMs, beat } = options;
  const { tenantId, integrationId } = run;
  const asTenant = <Result>(
    work: Parameters<typeof withTenantTransaction<Result>>[2],
  ): Promise<Result> => withTenantTransaction(appPool, { tenantId }, work);

  /** False when the worker lost the run. */
  async function finish(state: FinalState, reason?: string): Promise<boolean> {
    const isFinished = await queue.finish(run, state, reason);
    if (isFinished) ended(state, reason);
    return isFinished;
  }

  /** Why it did not end decides who does it. */
  async function letGo(lease: Lease, report?: RunReport): Promise<void> {
    if (lease.lost() === undefined) await queue.release(run);
    if (lease.lost() !== 'refused') return;
    if (report) await asTenant((client) => saveReport(client, run, toStoredReport(report)));
    // It does nothing when another worker has the run.
    await finish('aborted');
  }

  /** The version of the mapping that it used, or undefined when the run did not end here. */
  async function sync(lease: Lease): Promise<number | undefined> {
    const integration = await loadIntegration(appPool, sources, run);
    if (integration === undefined) return undefined;
    const { adapter, mapping, version } = integration;
    if (mapping === null) {
      return (await finish('failed', 'mapping_invalid')) ? version : undefined;
    }

    const acceptDeletions = await asTenant((client) =>
      selectAcceptDeletions(client, tenantId, run.id),
    );
    const evaluator = evaluatorFactory();
    let report: RunReport;
    try {
      report = await runFullSync({
        integration: { ...integration, mapping },
        adapter,
        evaluator,
        entities,
        pool: appPool,
        acceptDeletions,
        mayContinue: lease.check,
        signal: lease.signal,
        // Once: a source that never has room for the whole sync would keep it going for ever.
        mayWait: !run.hasWaited,
        deadline: options.deadline,
        onCount: entityCounter(run.kind),
      });
    } finally {
      await evaluator.close();
    }
    if (report.state === 'aborted') {
      await letGo(lease, report);
      return undefined;
    }
    if (!(await asTenant((client) => saveReport(client, run, toStoredReport(report))))) {
      return undefined;
    }
    if (wasRefused(report)) {
      // Before the end of the run: after it, an administrator could already have asked for another.
      const current = await asTenant((client) =>
        selectMappingState(client, tenantId, integrationId),
      );
      if (current?.state === 'active') await queue.setState(run, 'needs_attention');
    }
    return (await finish(report.state, report.reason)) ? version : undefined;
  }

  async function syncAgainIfChanged(version: number): Promise<void> {
    const current = await asTenant((client) => selectMappingState(client, tenantId, integrationId));
    // One that is not active gets a full sync when it is active again.
    if (current?.state === 'active' && current.version !== version) await queue.requestSync(run);
  }

  const renew = async (): Promise<boolean> => {
    const renewed = await queue.renew(run, { leaseMs });
    if (renewed) beat();
    return renewed;
  };
  return withLease({ leaseMs, renew, signal: options.signal }, async (lease) => {
    let version: number | undefined;
    try {
      version = await sync(lease);
    } catch (error: unknown) {
      if (error instanceof SourceError && error.retryAt !== undefined) {
        await queue.postponeRun(run, new Date(error.retryAt));
        return 'worked';
      }
      // Nothing is wrong when the integration was disconnected meanwhile.
      if (!(await lease.check())) {
        await letGo(lease);
        return 'worked';
      }
      options.onUnexpected(error);
      if (lease.signal.aborted) await letGo(lease);
      else await finish('failed', 'internal_error');
      return 'failed';
    }
    if (version !== undefined) await syncAgainIfChanged(version);
    return 'worked';
  });
}

/** Makes the catalog match the whole source (004 design D5). */
import { BlueprintNotFoundError, type EntityWriter } from '@tayzu/catalog/pipeline';

import { SourceError, type Installation, type SourceAdapter } from '../adapters/types.js';
import type { Evaluator } from '../mapping/evaluator.js';
import { MappingError } from '../mapping/mapping-error.js';
import type { MappingResource } from '../mapping/parse.js';
import { integrationPrincipal, type IntegrationPrincipalInput } from '../service/principal.js';
import { observeResource } from '../telemetry/instruments.js';
import { openRecord, type Pool } from './entity-record.js';
import { reconcile } from './reconcile.js';
import {
  type CountListener,
  ReportBuilder,
  type ResourceFailureCode,
  type RunReport,
} from './report.js';
import { createObjectWriter } from './write-objects.js';

export type { RunReport } from './report.js';

export interface FullSyncOptions {
  readonly integration: Installation & IntegrationPrincipalInput;
  readonly adapter: Pick<SourceAdapter, 'readAll'>;
  readonly evaluator: Pick<Evaluator, 'evaluate'>;
  readonly entities: EntityWriter['entities'];
  /** As `tayzu_app`. */
  readonly pool: Pool;
  /** An administrator accepts that it deletes more than half. */
  readonly acceptDeletions: boolean;
  /** False when the run was lost or its organization is being deleted. Nothing is written after it. */
  readonly mayContinue: () => Promise<boolean>;
  readonly signal: AbortSignal;
  /**
   * When the source refuses until some time, the run can go back to the queue: it rejects with that
   * `SourceError`. If not, the resource fails as with any other error.
   */
  readonly mayWait: boolean;
  /** True when its time is over: other tenants wait for it. */
  readonly deadline: () => boolean;
  readonly onCount?: CountListener;
  readonly maxWaitingBytes?: number;
}

class RunStopped extends Error {}
class RunTooLong extends Error {}

function failureOf(error: unknown): ResourceFailureCode | undefined {
  if (error instanceof SourceError || error instanceof MappingError) return error.code;
  return error instanceof BlueprintNotFoundError ? 'blueprint_not_found' : undefined;
}

/** It rejects only for what is not about the source, the mapping or an entity. */
export async function runFullSync(options: FullSyncOptions): Promise<RunReport> {
  const {
    integration,
    adapter,
    evaluator,
    entities,
    pool,
    mayContinue,
    signal,
    mayWait,
    deadline,
  } = options;
  const { resources } = integration.mapping;
  const report = new ReportBuilder(options.onCount);

  const stopIfEnded = () => {
    if (signal.aborted) throw new RunStopped();
    if (deadline()) throw new RunTooLong();
  };
  const checkpoint = async () => {
    stopIfEnded();
    if (!(await mayContinue())) throw new RunStopped();
    stopIfEnded();
  };

  /** False when it could not read everything. */
  async function readResource(
    resource: MappingResource,
    onObjects: (resource: MappingResource, objects: readonly unknown[]) => Promise<void>,
  ): Promise<boolean> {
    await checkpoint();
    try {
      for await (const { objects } of adapter.readAll(integration, resource.kind, { signal })) {
        stopIfEnded();
        await onObjects(resource, objects);
        await checkpoint();
      }
      return true;
    } catch (error: unknown) {
      // The source fails too when it is told to stop.
      stopIfEnded();
      if (mayWait && error instanceof SourceError && error.retryAt !== undefined) throw error;
      const code = failureOf(error);
      if (code === undefined) throw error;
      report.resourceFailed(resource, code);
      return false;
    }
  }

  try {
    await checkpoint();
    const context = integrationPrincipal(integration);
    const writer = { entities, context };
    const record = await openRecord({ pool, context });
    const objects = createObjectWriter({
      evaluator,
      writer,
      record,
      report,
      stopIfAborted: stopIfEnded,
      checkpoint,
      maxWaitingBytes: options.maxWaitingBytes,
    });

    let failed = 0;
    for (const resource of resources) {
      if (!(await observeResource(resource.kind, () => readResource(resource, objects.write))))
        failed += 1;
    }
    await objects.writeWaiting();
    await reconcile({
      resources,
      writer,
      record,
      report,
      acceptDeletions: options.acceptDeletions,
      checkpoint,
      readAgain: async (again) => {
        for (const resource of again) {
          if (!(await observeResource(resource.kind, () => readResource(resource, objects.see))))
            return;
        }
      },
    });
    return report.finish(failed === resources.length);
  } catch (error: unknown) {
    if (error instanceof RunStopped) return report.abort();
    if (error instanceof RunTooLong) return report.timeOut();
    throw error;
  }
}

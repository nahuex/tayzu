/**
 * Processes a batch of live events of one integration (004 design D6). An event only says what to
 * read again, so its order and its age do not matter.
 */
import { BlueprintNotFoundError, type EntityWriter } from '@tayzu/catalog/pipeline';
import { withLease } from '@tayzu/db/worker';

import {
  type EventRequest,
  type Installation,
  type IntegrationState,
  type ObjectRef,
  type SourceAdapter,
  SourceError,
} from '../adapters/types.js';
import type { Evaluator } from '../mapping/evaluator.js';
import { MappingError } from '../mapping/mapping-error.js';
import type { EventBatch, Queue, TakenEvent } from '../queue/queue.js';
import { integrationPrincipal, type IntegrationPrincipalInput } from '../service/principal.js';
import { openRecord, type Pool } from './entity-record.js';
import { type CountListener, ReportBuilder } from './report.js';
import { createObjectWriter } from './write-objects.js';

export interface ProcessEventsOptions {
  readonly queue: Pick<
    Queue,
    'renewEvents' | 'finishEvent' | 'retryEvent' | 'postponeEvent' | 'requestSync' | 'setState'
  >;
  readonly integration: Installation &
    IntegrationPrincipalInput & { readonly state: IntegrationState };
  readonly adapter: Pick<SourceAdapter, 'fromEvent' | 'readOne'>;
  readonly evaluator: Pick<Evaluator, 'evaluate'>;
  readonly entities: EntityWriter['entities'];
  /** As `tayzu_app`. */
  readonly pool: Pool;
  readonly leaseMs: number;
  readonly signal: AbortSignal;
  /** True when its time is over: other tenants wait for it. */
  readonly deadline: () => boolean;
  /** An error that is not of the source or of the mapping. Its events are tried again. */
  readonly onUnexpected?: (error: unknown) => void;
  readonly onCount?: CountListener;
}

/** The batch was lost, its organization is being deleted, or the worker stops. */
class BatchStopped extends Error {}

/** The time ended in the middle of an event. It counts as a failed try, or it could go on for ever. */
class EventTooLong extends Error {}

/** What is left goes back to the queue. */
class BatchPostponed extends Error {
  constructor(readonly until: number) {
    super();
  }
}

/** For a batch whose time is over: what waits of the others goes first. */
const NEXT_TURN_MS = 60_000;

type StateChange = Extract<EventRequest, { state: unknown }>;

interface ReadRequest {
  readonly ref: ObjectRef;
  readonly events: TakenEvent[];
}

/** What a batch asks for, each thing once. */
interface BatchRequests {
  readonly ignored: TakenEvent[];
  /** The last change of the state is the one that counts. */
  change?: StateChange;
  readonly changes: TakenEvent[];
  readonly syncs: TakenEvent[];
  readonly reads: Map<string, ReadRequest>;
}

function requestsOf(
  { externalId, events }: EventBatch,
  { fromEvent }: Pick<SourceAdapter, 'fromEvent'>,
): BatchRequests {
  const requests: BatchRequests = { ignored: [], changes: [], syncs: [], reads: new Map() };
  for (const event of events) {
    const { type, action, object } = event;
    const request = fromEvent({ externalId, type, action, object });
    if (request === 'ignored') {
      requests.ignored.push(event);
    } else if ('read' in request) {
      const key = JSON.stringify(request.read);
      const read = requests.reads.get(key) ?? { ref: request.read, events: [] };
      read.events.push(event);
      requests.reads.set(key, read);
    } else if ('state' in request) {
      requests.change = request;
      requests.changes.push(event);
    } else {
      requests.syncs.push(event);
    }
  }
  return requests;
}

/** Another try would fail the same way. The next full sync reports it. */
function failsAlways(error: unknown): boolean {
  if (error instanceof MappingError) {
    return error.code === 'mapping_timeout' || error.code === 'mapping_out_of_memory';
  }
  return error instanceof BlueprintNotFoundError;
}

/** It rejects only when the queue fails. Then the events that are left wait for their lease to end. */
export async function processEvents(
  batch: EventBatch,
  options: ProcessEventsOptions,
): Promise<void> {
  const { queue, integration, adapter, evaluator, entities, pool, leaseMs, signal } = options;
  const waiting = new Set(batch.events);

  async function settle(
    events: Iterable<TakenEvent>,
    settleOne: (event: TakenEvent) => Promise<unknown>,
  ): Promise<void> {
    for (const event of events) {
      await settleOne(event);
      waiting.delete(event);
    }
  }

  const renew = () => queue.renewEvents(batch, { leaseMs });
  await withLease({ leaseMs, renew, signal }, async (lease) => {
    const stopIfAborted = (): void => {
      if (lease.signal.aborted) throw new BatchStopped();
    };
    const checkpoint = async (): Promise<void> => {
      stopIfAborted();
      if (!(await lease.check())) throw new BatchStopped();
      stopIfAborted();
    };

    /** Does what these events ask for. They end with it, or are tried again. */
    async function attempt(
      events: readonly TakenEvent[],
      work: () => Promise<void> = () => Promise.resolve(),
    ): Promise<void> {
      if (events.length === 0) return;
      await checkpoint();
      if (options.deadline()) throw new BatchPostponed(Date.now() + NEXT_TURN_MS);
      try {
        await work();
        await settle(events, (event) => queue.finishEvent(event));
      } catch (error: unknown) {
        // The source fails too when it is told to stop.
        stopIfAborted();
        if (error instanceof BatchStopped) throw error;
        if (error instanceof SourceError && error.retryAt !== undefined) {
          throw new BatchPostponed(error.retryAt);
        }
        if (!(
          error instanceof SourceError ||
          error instanceof MappingError ||
          error instanceof EventTooLong
        )) {
          // Nothing is wrong when the integration was disconnected meanwhile.
          await checkpoint();
          options.onUnexpected?.(error);
        }
        await settle(events, (event) => queue.retryEvent(event));
      }
    }

    async function update(ref: ObjectRef): Promise<void> {
      const resources = integration.mapping.resources.filter(({ kind }) => kind === ref.kind);
      if (resources.length === 0) return;
      const page = await adapter.readOne(integration, ref, { signal: lease.signal });
      if (page === 'gone') {
        // Only a full sync deletes, with all of its checks.
        await queue.requestSync(batch);
        return;
      }
      await checkpoint();
      const stopIfEnded = (): void => {
        stopIfAborted();
        if (options.deadline()) throw new EventTooLong();
      };
      const context = integrationPrincipal(integration);
      const objects = createObjectWriter({
        evaluator,
        writer: { entities, context },
        record: await openRecord({ pool, context }),
        // Nobody reads it: a problem of one object is in the report of the next full sync.
        report: new ReportBuilder(options.onCount),
        stopIfAborted: stopIfEnded,
        checkpoint,
      });
      for (const resource of resources) {
        stopIfEnded();
        try {
          await objects.write(resource, page.objects);
        } catch (error: unknown) {
          if (!failsAlways(error)) throw error;
        }
      }
      await objects.writeWaiting();
    }

    const { ignored, change, changes, syncs, reads } = requestsOf(batch, adapter);
    try {
      await attempt(ignored);
      await attempt(changes, async () => {
        if (change === undefined) return;
        await queue.setState(batch, change.state);
        if (change.sync) await queue.requestSync(batch);
      });
      if ((change?.state ?? integration.state) !== 'active') {
        // The source would refuse. When it is active again, a full sync brings all of this.
        await attempt([...syncs, ...[...reads.values()].flatMap(({ events }) => events)]);
        return;
      }
      await attempt(syncs, () => queue.requestSync(batch));
      for (const { ref, events } of reads.values()) await attempt(events, () => update(ref));
    } catch (error: unknown) {
      if (error instanceof BatchPostponed) {
        const until = new Date(error.until);
        await settle([...waiting], (event) => queue.postponeEvent(event, until));
        return;
      }
      if (!(error instanceof BatchStopped)) throw error;
      // A worker that stops gives them back, so the lease does not hold the next events.
      if (lease.lost() === undefined)
        await settle([...waiting], (event) => queue.retryEvent(event));
    }
  });
}

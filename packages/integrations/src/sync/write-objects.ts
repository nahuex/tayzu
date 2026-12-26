/**
 * Turns objects of the source into entities (004 design D3, D5). It is the same for a page of a full
 * sync and for the one object of an event.
 */
import {
  compareEntities,
  writeEntity,
  type EntityWriter,
  type MissingTargets,
  type WriteResult,
} from '@tayzu/catalog/pipeline';
import type { Evaluator } from '../mapping/evaluator.js';
import type { MappedEntity } from '../mapping/jq-program.js';
import type { MappingResource } from '../mapping/parse.js';
import { SeenEntities, type EntityRecord } from './entity-record.js';
import { MAX_PASSES, repeatWhileItHelps } from './passes.js';
import type { EntityProblem, ReportBuilder } from './report.js';

const BATCH_SIZE = 100;
/** Two pages at once, of a sync and of its events, leave connections of the pool (056 design D2). */
const WRITES_AT_ONCE = 4;
/** What waits for its targets is in memory for the whole run, so it has a limit (D4). */
export const MAX_WAITING_BYTES = 4 * 1024 * 1024;

export interface ObjectWriterOptions {
  readonly evaluator: Pick<Evaluator, 'evaluate'>;
  readonly writer: EntityWriter;
  readonly record: EntityRecord;
  readonly report: ReportBuilder;
  /** Throws when `signal` ended. */
  readonly stopIfAborted: () => void;
  /** Throws when the run may not continue. */
  readonly checkpoint: () => Promise<void>;
  readonly maxWaitingBytes?: number | undefined;
}

export interface ObjectWriter {
  /** What waits for a target is kept for `writeWaiting`. */
  readonly write: (resource: MappingResource, objects: readonly unknown[]) => Promise<void>;
  readonly writeWaiting: () => Promise<void>;
  /** Marks the entities of these objects as seen, and writes none. */
  readonly see: (resource: MappingResource, objects: readonly unknown[]) => Promise<void>;
}

/** An entity whose target does not exist yet. */
interface Waiting {
  readonly resource: MappingResource;
  readonly entity: MappedEntity;
  readonly problem: EntityProblem;
  readonly missing: MissingTargets;
  /** It was written without a relation, so its next write is no update. */
  readonly created: boolean;
}

/** Only the parts that say which entities an object has. */
function identityOf(resource: MappingResource): MappingResource {
  return { ...resource, title: undefined, properties: [], relations: [] };
}

/** Those whose missing targets are all in the list too. */
function waitingForEachOther(items: readonly Waiting[]): ReadonlySet<Waiting> {
  let group = items;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const names = new Set(group.map(({ entity }) => entity.identifier));
    const next = group.filter(({ missing }) => missing.identifiers.every((id) => names.has(id)));
    if (next.length === group.length) return new Set(group);
    group = next;
  }
  return new Set();
}

function without({ relations, ...entity }: MappedEntity, relation: string): MappedEntity {
  return {
    ...entity,
    relations: Object.fromEntries(Object.entries(relations).filter(([name]) => name !== relation)),
  };
}

export function createObjectWriter({
  evaluator,
  writer,
  record,
  report,
  stopIfAborted,
  checkpoint,
  maxWaitingBytes = MAX_WAITING_BYTES,
}: ObjectWriterOptions): ObjectWriter {
  let waitingForTarget: Waiting[] = [];
  let waitingBytes = 0;

  /** The next sync writes what does not fit, if its target exists then. */
  function keepForLater(waiting: Waiting): void {
    const bytes = Buffer.byteLength(JSON.stringify(waiting.entity));
    if (waitingBytes + bytes > maxWaitingBytes) {
      report.entityFailed(waiting.resource, waiting.entity.identifier, waiting.problem);
      return;
    }
    waitingBytes += bytes;
    waitingForTarget.push(waiting);
  }

  /** Undefined when it can only be written later. */
  async function writeOne(
    resource: MappingResource,
    entity: MappedEntity,
    seen: SeenEntities,
    created = false,
  ): Promise<Waiting | undefined> {
    stopIfAborted();
    return take(resource, entity, await writeEntity(writer, entity), seen, created);
  }

  /** What a write did, in the report and in `seen`. */
  function take(
    resource: MappingResource,
    entity: MappedEntity,
    result: WriteResult,
    seen: SeenEntities,
    created = false,
  ): Waiting | undefined {
    if (result.outcome !== 'failed') {
      seen.add(entity, result.own);
      report.count(resource.kind, created ? 'created' : result.outcome);
      return undefined;
    }
    // Something is wrong with it, and it is still in the source.
    seen.add(entity);
    const { problem, missing } = result;
    if (missing !== undefined) return { resource, entity, problem, missing, created };
    report.entityFailed(resource, entity.identifier, problem);
    return undefined;
  }

  /**
   * Compares the entities of a page and writes those that are different, a few at once (056 design
   * D1, D2). It gives the result of each one that ended, by position, and the first error.
   */
  async function writePage(entities: readonly MappedEntity[]): Promise<{
    readonly results: readonly (WriteResult | undefined)[];
    readonly failure: { readonly index: number; readonly error: unknown } | undefined;
  }> {
    const compared = await compareEntities(writer, entities, stopIfAborted);
    const results: (WriteResult | undefined)[] = compared.map((result) =>
      result.outcome === 'unchanged' ? result : undefined,
    );
    const failures: { index: number; error: unknown }[] = [];
    async function writeAt(index: number, entity: MappedEntity): Promise<void> {
      if (failures.length > 0) return;
      try {
        stopIfAborted();
        const before = results[index]?.outcome;
        const result = await writeEntity(writer, entity);
        // It is written again only to be the last one, and it was created once.
        results[index] =
          before === 'created' && result.outcome !== 'failed'
            ? { ...result, outcome: 'created' }
            : result;
      } catch (error: unknown) {
        failures.push({ index, error });
      }
    }

    // The writes of one entity are never at once, and the last one wins.
    const keyOf = ({ blueprint, identifier }: MappedEntity) =>
      JSON.stringify([blueprint, identifier]);
    const lanes = new Map<string, [number, MappedEntity][]>();
    for (const [index, entity] of entities.entries()) {
      if (results[index]) continue;
      const lane = lanes.get(keyOf(entity)) ?? [];
      lane.push([index, entity]);
      lanes.set(keyOf(entity), lane);
    }
    const left = lanes.values();
    const writeLanes = async () => {
      for (const lane of left) for (const [index, entity] of lane) await writeAt(index, entity);
    };
    await Promise.all(Array.from({ length: WRITES_AT_ONCE }, writeLanes));

    // A target may have been written at the same time. One by one, as each may point at the one before.
    const names = new Set(entities.map(({ identifier }) => identifier));
    const again = new Set<string>();
    for (const [index, entity] of entities.entries()) {
      const result = results[index];
      const missing = result?.outcome === 'failed' ? result.missing : undefined;
      if (missing?.identifiers.every((id) => names.has(id))) again.add(keyOf(entity));
      // Those of the same entity that come after it too, so the last one still wins.
      if (again.has(keyOf(entity))) await writeAt(index, entity);
    }
    const [failure] = failures.sort((one, other) => one.index - other.index);
    return { results, failure };
  }

  /** `writeItem` on each one, in batches. It gives those that still wait. */
  async function writeBatches(
    items: readonly Waiting[],
    writeItem: (item: Waiting, seen: SeenEntities) => Promise<Waiting | undefined>,
  ): Promise<Waiting[]> {
    const left: Waiting[] = [];
    for (let start = 0; start < items.length; start += BATCH_SIZE) {
      await checkpoint();
      const seen = new SeenEntities();
      for (const item of items.slice(start, start + BATCH_SIZE)) {
        const waiting = await writeItem(item, seen);
        if (waiting) left.push(waiting);
      }
      await record.save(seen);
    }
    return left;
  }

  const writeWhole = ({ resource, entity, created }: Waiting, seen: SeenEntities) =>
    writeOne(resource, entity, seen, created);

  /** Leaves out the relations to others of `group`, so that those can point at this one. */
  async function writeWithoutTargets(
    item: Waiting,
    group: ReadonlySet<string>,
    seen: SeenEntities,
  ): Promise<Waiting | undefined> {
    const waiting = await writeWhole(item, seen);
    let partial = waiting?.entity;
    let missing = waiting?.missing;
    // Nobody waits for an entity that exists.
    while (partial && missing?.isNew && missing.identifiers.every((id) => group.has(id))) {
      stopIfAborted();
      partial = without(partial, missing.relation);
      const result = await writeEntity(writer, partial);
      if (waiting && result.outcome !== 'failed') {
        seen.add(partial, result.own);
        return { ...waiting, created: result.outcome === 'created' };
      }
      missing = result.outcome === 'failed' ? result.missing : undefined;
    }
    return waiting;
  }

  return {
    async write(resource, objects) {
      const results = await evaluator.evaluate(resource, objects);
      const broken = objects.filter((_object, index) => results[index]?.problems.length);
      const identities = (
        broken.length > 0 ? await evaluator.evaluate(identityOf(resource), broken) : []
      ).values();
      const seen = new SeenEntities();
      const page = await writePage(
        results.flatMap(({ entities, problems }) => (problems.length === 0 ? entities : [])),
      );
      const written = page.results.values();
      for (const { entities, problems } of results) {
        if (problems.length === 0) {
          for (const entity of entities) {
            const result = written.next().value;
            const waiting = result && take(resource, entity, result, seen);
            if (waiting) keepForLater(waiting);
          }
          continue;
        }
        const identity = identities.next().value;
        const identified = identity?.problems.length === 0 ? identity.entities : undefined;
        report.objectFailed(
          resource,
          problems,
          identified?.map(({ identifier }) => identifier),
        );
        if (!identified) report.deleteNothing('object_not_identified');
        for (const entity of identified ?? []) seen.add(entity);
      }
      if (page.failure) throw page.failure.error;
      stopIfAborted();
      await record.save(seen);
    },

    async writeWaiting() {
      const writeAll = (items: readonly Waiting[]) => writeBatches(items, writeWhole);
      let waiting = await repeatWhileItHelps(waitingForTarget, writeAll);
      waitingForTarget = [];
      waitingBytes = 0;

      const group = waitingForEachOther(waiting);
      if (group.size > 0) {
        const names = new Set([...group].map(({ entity }) => entity.identifier));
        const others = waiting.filter((item) => !group.has(item));
        const left = await writeBatches([...group], (item, seen) =>
          writeWithoutTargets(item, names, seen),
        );
        waiting = await repeatWhileItHelps([...others, ...left], writeAll);
      }
      for (const { resource, entity, problem } of waiting) {
        report.entityFailed(resource, entity.identifier, problem);
      }
    },

    async see(resource, objects) {
      const seen = new SeenEntities();
      for (const { entities, problems } of await evaluator.evaluate(
        identityOf(resource),
        objects,
      )) {
        if (problems.length > 0) report.deleteNothing('object_not_identified');
        for (const entity of entities) seen.add(entity);
      }
      stopIfAborted();
      await record.save(seen);
    },
  };
}

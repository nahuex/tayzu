/** Deletes what the integration created and the source no longer has (004 design D5). */
import type { EntityRef, EntityWriter } from '@tayzu/catalog/pipeline';

import type { MappingResource } from '../mapping/parse.js';
import { deleteOwnEntity } from './delete-entity.js';
import type { EntityRecord } from './entity-record.js';
import { repeatWhileItHelps } from './passes.js';
import type { ReportBuilder } from './report.js';

/** Or a small organization could delete nothing. */
const ALWAYS_ALLOWED = 5;

export interface ReconcileOptions {
  readonly resources: readonly MappingResource[];
  readonly writer: EntityWriter;
  readonly record: EntityRecord;
  readonly report: ReportBuilder;
  readonly acceptDeletions: boolean;
  /** Reads these again and marks what is there as seen. A failure is a reason in the report. */
  readonly readAgain: (resources: readonly MappingResource[]) => Promise<void>;
  readonly checkpoint: () => Promise<void>;
}

export async function reconcile({
  resources,
  writer,
  record,
  report,
  acceptDeletions,
  readAgain,
  checkpoint,
}: ReconcileOptions): Promise<void> {
  if (!report.mayDelete()) return;
  const kinds = new Map<string, string>();
  for (const { blueprint, kind } of resources) {
    if (!kinds.has(blueprint)) kinds.set(blueprint, kind);
  }
  const kindOf = ({ blueprint }: EntityRef) => kinds.get(blueprint) ?? '';

  const missingOnce = new Set(
    (await record.readMissing([...kinds.keys()])).map(({ blueprint }) => blueprint),
  );
  if (missingOnce.size === 0) return;
  await readAgain(resources.filter(({ blueprint }) => missingOnce.has(blueprint)));
  if (!report.mayDelete()) return;

  const missing = await record.readMissing([...missingOnce]);
  if (
    !acceptDeletions &&
    missing.length > ALWAYS_ALLOWED &&
    missing.length * 2 > (await record.countCreated())
  ) {
    report.deleteNothing('too_many_deletions');
    for (const ref of missing) report.count(kindOf(ref), 'held');
    return;
  }

  const inUse = await repeatWhileItHelps(missing, async (refs) => {
    const left: EntityRef[] = [];
    for (const ref of refs) {
      await checkpoint();
      const result = await deleteOwnEntity(writer, ref);
      if (result.outcome === 'deleted') report.count(kindOf(ref), 'deleted');
      if (result.outcome !== 'failed') continue;
      // What needs it can be the next one to go.
      if (result.problem.code === 'entity_in_use') left.push(ref);
      else report.entityFailed({ ...ref, kind: kindOf(ref) }, ref.identifier, result.problem);
    }
    return left;
  });
  for (const ref of inUse) {
    report.entityFailed({ ...ref, kind: kindOf(ref) }, ref.identifier, { code: 'entity_in_use' });
  }
}

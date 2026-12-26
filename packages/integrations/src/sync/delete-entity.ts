/** Deletes one entity through the entity service (004 design D5, D8). */
import { type EntityRef, type EntityWriter, findEntity, isOwn } from '@tayzu/catalog/pipeline';

import type { EntityProblem } from './report.js';

export type DeleteResult =
  | { readonly outcome: 'deleted' }
  /** It is not there any more, or it is of somebody else. */
  | { readonly outcome: 'left' }
  | { readonly outcome: 'failed'; readonly problem: EntityProblem };

/** Only one that this integration created, that is not locked, and in the version that was checked. */
export async function deleteOwnEntity(writer: EntityWriter, ref: EntityRef): Promise<DeleteResult> {
  const current = await findEntity(writer, ref);
  if (current === undefined || !isOwn(writer, current)) return { outcome: 'left' };
  if (current.spec.properties['locked'] === true) {
    return { outcome: 'failed', problem: { code: 'entity_locked' } };
  }
  const { blueprint, identifier } = ref;
  try {
    await writer.entities.delete(writer.context, {
      blueprint,
      identifier,
      expectedVersion: current.version,
    });
    return { outcome: 'deleted' };
  } catch (error: unknown) {
    switch (error instanceof Error && 'code' in error ? error.code : undefined) {
      case 'CATALOG_NOT_FOUND':
        return { outcome: 'left' };
      case 'CATALOG_REFERENCE_VIOLATION':
        return { outcome: 'failed', problem: { code: 'entity_in_use' } };
      // Not tried again: whoever changed it is using it, and the next sync decides.
      case 'CATALOG_VERSION_CONFLICT':
        return { outcome: 'failed', problem: { code: 'entity_conflict' } };
      case 'AUTH_FORBIDDEN':
        return { outcome: 'failed', problem: { code: 'entity_forbidden' } };
      default:
        throw error;
    }
  }
}

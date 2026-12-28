/**
 * Who caused a run, and so cannot answer what it asks (055 design D1). A run that starts another one
 * gives it its cause. Nobody sees it.
 */
import type { CatalogContext } from '@tayzu/catalog/pipeline';

import type { ActorRef } from '../persistence/runs-repository.js';

type Actor = CatalogContext['actor'];

const isSame = (a: ActorRef, b: ActorRef) => a.type === b.type && a.id === b.id;

/** Who did it, and for whom. */
export function causeOf({ type, id, onBehalfOf }: Actor): readonly ActorRef[] {
  const own = { type, id };
  if (onBehalfOf === undefined || isSame(own, onBehalfOf)) return [own];
  return [own, { type: onBehalfOf.type, id: onBehalfOf.id }];
}

export function isCausedBy(causes: readonly ActorRef[] | null, actor: ActorRef): boolean {
  return causes?.some((cause) => isSame(cause, actor)) === true;
}

/** A program did it, and nothing says for whom. A schedule has no cause at all. */
export function isCauseUnknown(causes: readonly ActorRef[] | null): boolean {
  return causes !== null && !causes.some(({ type }) => type === 'user');
}

/** A change of the catalog, as a trigger and the nodes of a run see it (006 design D5). */
import type { EventTriggerConfig } from '../definition/nodes.js';
import type { CatalogEventRow, EntitySnapshot } from '../persistence/triggers-repository.js';

type EventType = EventTriggerConfig['event']['type'];

export interface EntityEvent {
  readonly event: {
    readonly type: Exclude<EventType, 'ANY_ENTITY_CHANGE'>;
    readonly blueprint: string;
    readonly identifier: string;
    readonly occurredAt: string;
  };
  readonly diff: { readonly before: unknown; readonly after: unknown };
}

const TYPES = {
  created: 'ENTITY_CREATED',
  updated: 'ENTITY_UPDATED',
  status_updated: 'ENTITY_UPDATED',
  deleted: 'ENTITY_DELETED',
} as const;

/** Who made the change is not here: it can be the email of a person, and a webhook would send it. */
export function toEntityEvent(row: CatalogEventRow): EntityEvent {
  const { action, blueprint, identifier, occurredAt, snapshot, previous } = row;
  const entity = (state: EntitySnapshot | null) =>
    state && {
      identifier,
      blueprint,
      title: state.title,
      icon: state.icon ?? null,
      properties: state.spec.properties,
      relations: state.spec.relations,
      status: state.status ?? null,
    };
  const isDeleted = action === 'deleted';
  return {
    event: { type: TYPES[action], blueprint, identifier, occurredAt: occurredAt.toISOString() },
    // The change of a deletion has the last state of the entity.
    diff: {
      before: entity(isDeleted ? snapshot : previous),
      after: entity(isDeleted ? null : snapshot),
    },
  };
}

export function isOfType({ event }: EntityEvent, type: EventType): boolean {
  return type === 'ANY_ENTITY_CHANGE' || type === event.type;
}

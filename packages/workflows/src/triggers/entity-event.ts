/** A change of the catalog, as a trigger and the nodes of a run see it (006 design D5). */
import { type EventTriggerConfig, TIMER_EVENT } from '../definition/nodes.js';
import type {
  CatalogEventRow,
  EntityEventRow,
  EntitySnapshot,
  ResultEventRow,
} from '../persistence/triggers-repository.js';

type EventType = EventTriggerConfig['event']['type'];

export interface EntityEvent {
  readonly event: {
    readonly type: Exclude<EventType, 'ANY_ENTITY_CHANGE'>;
    readonly blueprint: string;
    readonly identifier: string;
    readonly occurredAt: string;
    /** Only of the end of a timer, or of a date of a rule: which one. */
    readonly property?: string;
  };
  readonly diff: { readonly before: unknown; readonly after: unknown };
  /** Only of the result of a rule: whose it is, as it is now, or null when it does not exist. */
  readonly impactedEntity?: unknown;
}

const TYPES = {
  created: 'ENTITY_CREATED',
  updated: 'ENTITY_UPDATED',
  status_updated: 'ENTITY_UPDATED',
  deleted: 'ENTITY_DELETED',
  timer_expired: TIMER_EVENT,
} as const;

const entityOf = (blueprint: string, identifier: string, state: EntitySnapshot | null) =>
  state && {
    identifier,
    blueprint,
    title: state.title,
    icon: state.icon ?? null,
    properties: state.spec.properties,
    relations: state.spec.relations,
    status: state.status ?? null,
  };

/** Who made the change is not here: it can be the email of a person, and a webhook would send it. */
export function toEntityEvent(row: CatalogEventRow): EntityEvent {
  return row.kind === 'entity' ? ofEntity(row) : ofResult(row);
}

/** The result as Port shows it: an entity, with its rule in its properties (013 design D1). */
function ofResult(row: ResultEventRow): EntityEvent {
  const { blueprint, identifier, occurredAt, snapshot, impacted } = row;
  const { title, before, after, timer, ...rule } = snapshot;
  const { blueprint: of, entity, scorecard, rule: name, level } = rule;
  const result = (state: ResultEventRow['snapshot']['after']) => ({
    identifier,
    blueprint,
    title,
    icon: null,
    properties: { ...state, blueprint: of, entity, scorecard, rule: name, level },
    relations: {},
    status: null,
  });
  return {
    event: {
      type: timer === undefined ? TYPES.updated : TIMER_EVENT,
      blueprint,
      identifier,
      occurredAt: occurredAt.toISOString(),
      ...(timer !== undefined && { property: timer.property }),
    },
    diff: { before: before && result(before), after: result(after) },
    impactedEntity: entityOf(of, entity, impacted),
  };
}

function ofEntity(row: EntityEventRow): EntityEvent {
  const { action, blueprint, identifier, occurredAt, snapshot, previous } = row;
  const entity = (state: EntitySnapshot | null) => entityOf(blueprint, identifier, state);
  const isDeleted = action === 'deleted';
  return {
    event: {
      type: TYPES[action],
      blueprint,
      identifier,
      occurredAt: occurredAt.toISOString(),
      ...(snapshot.timer !== undefined && { property: snapshot.timer.property }),
    },
    // The change of a deletion has the last state of the entity.
    diff: {
      before: entity(isDeleted ? snapshot : previous),
      after: entity(isDeleted ? null : snapshot),
    },
  };
}

/** Whether a trigger is about it. Nothing changes when a timer ends or a date of a rule comes. */
export function isAbout(
  { event }: EntityEvent,
  { type, propertyIdentifier }: EventTriggerConfig['event'],
): boolean {
  if (event.type !== TIMER_EVENT) return type === 'ANY_ENTITY_CHANGE' || type === event.type;
  return (
    type === TIMER_EVENT &&
    (propertyIdentifier === undefined || propertyIdentifier === event.property)
  );
}

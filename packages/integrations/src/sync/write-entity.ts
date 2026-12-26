/** Writes or deletes one entity through the entity service (004 design D5, D8). */
import { CatalogError, ENTITY_IDENTIFIER_PATTERN, type EntityService } from '@tayzu/catalog';
import type { CatalogContext } from '@tayzu/catalog/pipeline';

import type { MappedEntity } from '../mapping/jq-program.js';
import type { EntityProblem } from './report.js';

const MAX_TRIES = 3;

export interface EntityWriter {
  readonly entities: Pick<EntityService, 'get' | 'create' | 'upsert' | 'delete'>;
  readonly context: CatalogContext;
}

export interface EntityRef {
  readonly blueprint: string;
  readonly identifier: string;
}

/** A relation that points at what does not exist yet. */
export interface MissingTargets {
  readonly relation: string;
  readonly identifiers: readonly string[];
  /** Whether the entity to write does not exist either. */
  readonly isNew: boolean;
}

export type WriteResult =
  | {
      readonly outcome: 'created' | 'updated' | 'unchanged';
      /** Whether this integration is its author. */
      readonly own: boolean;
    }
  | {
      readonly outcome: 'failed';
      readonly problem: EntityProblem;
      readonly missing?: MissingTargets;
    };

export type DeleteResult =
  | { readonly outcome: 'deleted' }
  /** It is not there any more, or it is of somebody else. */
  | { readonly outcome: 'left' }
  | { readonly outcome: 'failed'; readonly problem: EntityProblem };

/** The blueprint of a resource does not exist, so none of its entities can be written. */
export class BlueprintNotFoundError extends Error {
  constructor() {
    super('The blueprint does not exist');
    this.name = 'BlueprintNotFoundError';
  }
}

type FoundEntity = Awaited<ReturnType<EntityService['get']>>;

function codeOf(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}

async function findEntity(
  { entities, context }: EntityWriter,
  { blueprint, identifier }: EntityRef,
): Promise<FoundEntity | undefined> {
  try {
    return await entities.get(context, { blueprint, identifier });
  } catch (error: unknown) {
    if (codeOf(error) === 'CATALOG_NOT_FOUND') return undefined;
    throw error;
  }
}

/** The id is enough: that of an integration is a random UUID. */
function isOwn({ context }: EntityWriter, { createdBy }: FoundEntity): boolean {
  return createdBy.id === context.actor.id;
}

/** `/spec/properties/tags/1` is `properties.tags`: a place inside a value is not of the mapping. */
function fieldAt(path: string | undefined): string | undefined {
  const [, first, group, name] = path?.split('/') ?? [];
  if (first === 'identifier' || first === 'title') return first;
  if (first !== 'spec' || !group || !name) return undefined;
  return `${group}.${name.replaceAll('~1', '/').replaceAll('~0', '~')}`;
}

function missingTargets(error: CatalogError, isNew: boolean): MissingTargets | undefined {
  const { relation, missing } = error.details ?? {};
  if (typeof relation !== 'string' || !Array.isArray(missing)) return undefined;
  return { relation, isNew, identifiers: missing.filter((each) => typeof each === 'string') };
}

type Refusal = Extract<WriteResult, { outcome: 'failed' }> & {
  /** Whether it can be different after reading the entity again. */
  readonly mayPass: boolean;
};

/** Why the catalog refused a write. Anything else is thrown: it is not about this entity. */
function readRefusal(error: unknown, isNew: boolean): Refusal {
  const refusal = (problem: EntityProblem, mayPass = false): Refusal => ({
    outcome: 'failed',
    problem,
    mayPass,
  });
  // Also when the entity was locked, or got another owner, while it was written.
  if (codeOf(error) === 'AUTH_FORBIDDEN') return refusal({ code: 'entity_forbidden' }, true);
  if (!(error instanceof CatalogError)) throw error;
  switch (error.code) {
    case 'CATALOG_ALREADY_EXISTS':
    case 'CATALOG_VERSION_CONFLICT':
      return refusal({ code: 'entity_conflict' }, true);
    case 'CATALOG_NOT_FOUND':
      throw new BlueprintNotFoundError();
    case 'CATALOG_REFERENCE_VIOLATION': {
      const missing = missingTargets(error, isNew);
      // Without a name, the target was there and was deleted while the entity was written.
      if (missing === undefined) return refusal({ code: 'target_not_found' }, true);
      const field = `relations.${missing.relation}`;
      return { ...refusal({ code: 'target_not_found', field }), missing };
    }
    case 'CATALOG_VALIDATION_FAILED':
    case 'CATALOG_LIMIT_EXCEEDED': {
      const field = fieldAt(error.issues?.[0]?.path);
      return refusal({ code: 'entity_invalid', ...(field !== undefined && { field }) });
    }
    default:
      throw error;
  }
}

export async function writeEntity(
  writer: EntityWriter,
  { blueprint, identifier, title, properties, relations }: MappedEntity,
): Promise<WriteResult> {
  if (!ENTITY_IDENTIFIER_PATTERN.test(identifier)) {
    return { outcome: 'failed', problem: { code: 'entity_invalid', field: 'identifier' } };
  }
  const { entities, context } = writer;
  for (let tries = 1; ; tries += 1) {
    const current = await findEntity(writer, { blueprint, identifier });
    if (current?.spec.properties['locked'] === true) {
      return { outcome: 'failed', problem: { code: 'entity_locked' } };
    }
    const input = {
      blueprint,
      identifier,
      title: title ?? current?.title ?? identifier,
      spec: { properties, relations },
    };
    try {
      if (current === undefined) {
        // Not an upsert: it would clear the icon of one that a person creates meanwhile.
        await entities.create(context, input);
        return { outcome: 'created', own: true };
      }
      const written = await entities.upsert(context, {
        ...input,
        ...(current.icon !== undefined && { icon: current.icon }),
        mode: 'merge',
        expectedVersion: current.version,
      });
      return { outcome: written.outcome, own: isOwn(writer, written) };
    } catch (error: unknown) {
      const { mayPass, ...result } = readRefusal(error, current === undefined);
      if (!mayPass || tries >= MAX_TRIES) return result;
    }
  }
}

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
    switch (codeOf(error)) {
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

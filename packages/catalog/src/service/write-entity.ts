/**
 * Writes one entity that an expression gave, for the integrations and the workflows (004 design D5,
 * D8; 006 D7). It goes through the entity service, with the checks and the policies of everybody.
 */
import type { CatalogContext } from '../domain/context.js';
import { CatalogError } from '../domain/errors.js';
import { ENTITY_IDENTIFIER_PATTERN } from '../domain/identifiers.js';
import type { EntityService } from './entities.js';
import { type CompareResult, MAX_COMPARED } from './entity-compare.js';

const MAX_TRIES = 3;

export interface EntityWriter {
  readonly entities: Pick<EntityService, 'get' | 'compare' | 'create' | 'upsert' | 'delete'>;
  readonly context: CatalogContext;
}

export interface EntityRef {
  readonly blueprint: string;
  readonly identifier: string;
}

export interface EntityToWrite extends EntityRef {
  /** Without it, the entity keeps the one it has. */
  readonly title?: string;
  readonly icon?: string;
  /** `null` removes the property from the entity. */
  readonly properties: Readonly<Record<string, unknown>>;
  readonly relations: Readonly<Record<string, string | readonly string[] | null>>;
}

export interface WriteProblem {
  readonly code:
    | 'target_not_found'
    | 'entity_invalid'
    | 'entity_locked'
    /** It kept changing. */
    | 'entity_conflict'
    | 'entity_forbidden';
  /** The part of the entity. */
  readonly field?: string;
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
      /** Whether who writes is its author. */
      readonly own: boolean;
    }
  | {
      readonly outcome: 'failed';
      readonly problem: WriteProblem;
      readonly missing?: MissingTargets;
    };

/** The blueprint does not exist, so none of its entities can be written. */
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

export async function findEntity(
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

/** The id is enough: that of an integration and that of a run are random. */
export function isOwn({ context }: EntityWriter, { createdBy }: FoundEntity): boolean {
  return createdBy.id === context.actor.id;
}

/** `/spec/properties/tags/1` is `properties.tags`: a place inside a value is not of the mapping. */
function fieldAt(path: string | undefined): string | undefined {
  const [, first, group, name] = path?.split('/') ?? [];
  if (first === 'identifier' || first === 'title' || first === 'icon') return first;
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
  const refusal = (problem: WriteProblem, mayPass = false): Refusal => ({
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

/**
 * Which of `entities` a write would leave as they are, in their order. It writes nothing.
 * `checkpoint` is called before each question, and stops the rest when it throws.
 */
export async function compareEntities(
  { entities: service, context }: EntityWriter,
  entities: readonly EntityToWrite[],
  checkpoint: () => void = () => undefined,
): Promise<readonly CompareResult[]> {
  const results: CompareResult[] = [];
  for (let start = 0; start < entities.length; start += MAX_COMPARED) {
    checkpoint();
    const part = entities.slice(start, start + MAX_COMPARED);
    results.push(...(await service.compare(context, { entities: part })).results);
  }
  return results;
}

export async function writeEntity(
  writer: EntityWriter,
  { blueprint, identifier, title, icon, properties, relations }: EntityToWrite,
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
      ...(icon !== undefined && { icon }),
      spec: { properties, relations },
    };
    try {
      if (current === undefined) {
        // Not an upsert: it would clear the icon of one that a person creates meanwhile.
        await entities.create(context, input);
        return { outcome: 'created', own: true };
      }
      const written = await entities.upsert(context, {
        ...(current.icon !== undefined && { icon: current.icon }),
        ...input,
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

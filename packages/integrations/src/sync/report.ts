/** What a run of a sync did (004 design D5). It holds codes and names, never a message or a value. */
import { ENTITY_IDENTIFIER_PATTERN } from '@tayzu/catalog';

import type { SourceErrorCode } from '../adapters/types.js';
import type { MappingProblem } from '../mapping/jq-program.js';
import type { MappingErrorCode } from '../mapping/mapping-error.js';
import type { MappingResource } from '../mapping/parse.js';
import type { FinalState, RunReport as StoredReport } from '../queue/runs.js';

const MAX_PROBLEMS = 100;

/** Why a whole resource was not read. */
export type ResourceFailureCode = SourceErrorCode | MappingErrorCode | 'blueprint_not_found';

/** Why one entity was not written or not deleted. */
export type EntityProblemCode =
  | 'target_not_found'
  | 'entity_invalid'
  | 'entity_locked'
  | 'entity_in_use'
  /** It kept changing. */
  | 'entity_conflict'
  | 'entity_forbidden';

export type SyncProblemCode = ResourceFailureCode | EntityProblemCode | MappingProblem['code'];

/** Why a run deleted nothing. */
export type RunReason =
  | ResourceFailureCode
  | 'object_not_identified'
  | 'too_many_deletions'
  /** It ends the run. */
  | 'sync_too_long';

export interface SyncProblem {
  readonly kind: string;
  readonly code: SyncProblemCode;
  readonly blueprint: string;
  /** Its identifier. */
  readonly entity?: string;
  /** The part of the mapping. */
  readonly field?: string;
}

export interface EntityProblem {
  readonly code: EntityProblemCode;
  readonly field?: string;
}

const NO_COUNTS = { created: 0, updated: 0, unchanged: 0, deleted: 0, failed: 0, held: 0 };

/** `held` is how many a run did not delete because they were too many. */
export type SyncCounts = Readonly<typeof NO_COUNTS>;

export interface RunReport {
  readonly state: FinalState;
  readonly reason?: RunReason;
  /** By kind of object. */
  readonly counts: Readonly<Record<string, SyncCounts>>;
  /** The first ones. */
  readonly problems: readonly SyncProblem[];
  readonly problemCount: number;
}

export type CountListener = (result: keyof SyncCounts, amount: number) => void;

export class ReportBuilder {
  readonly #onCount: CountListener | undefined;
  readonly #counts = new Map<string, typeof NO_COUNTS>();
  readonly #problems: SyncProblem[] = [];
  #problemCount = 0;
  #reason: RunReason | undefined;

  constructor(onCount?: CountListener) {
    this.#onCount = onCount;
  }

  mayDelete(): boolean {
    return this.#reason === undefined;
  }

  /** The first reason stays. */
  deleteNothing(reason: RunReason): void {
    this.#reason ??= reason;
  }

  count(kind: string, result: keyof SyncCounts, amount = 1): void {
    const counts = this.#counts.get(kind) ?? { ...NO_COUNTS };
    counts[result] += amount;
    this.#counts.set(kind, counts);
    this.#onCount?.(result, amount);
  }

  resourceFailed({ kind, blueprint }: MappingResource, code: ResourceFailureCode): void {
    this.#add({ kind, code, blueprint });
    this.deleteNothing(code);
  }

  /** `identifiers` are those of its entities, or undefined when they are not known. */
  objectFailed(
    { kind, blueprint }: MappingResource,
    problems: readonly MappingProblem[],
    identifiers: readonly string[] | undefined,
  ): void {
    const entity = identifiers?.length === 1 ? identifiers[0] : undefined;
    for (const { code, field } of problems) this.#add({ kind, code, blueprint, field }, entity);
    this.count(kind, 'failed');
  }

  entityFailed(
    { kind, blueprint }: Pick<MappingResource, 'kind' | 'blueprint'>,
    entity: string,
    { code, field }: EntityProblem,
  ): void {
    this.#add({ kind, code, blueprint, ...(field !== undefined && { field }) }, entity);
    this.count(kind, 'failed');
  }

  finish(everyResourceFailed: boolean): RunReport {
    if (everyResourceFailed) return this.#end('failed');
    const clean = this.#reason === undefined && this.#problemCount === 0;
    return this.#end(clean ? 'succeeded' : 'with_problems');
  }

  /** It explains more than what failed before. */
  timeOut(): RunReport {
    this.#reason = 'sync_too_long';
    return this.#end('failed');
  }

  abort(): RunReport {
    this.#reason = undefined;
    return this.#end('aborted');
  }

  #add(problem: SyncProblem, entity?: string): void {
    this.#problemCount += 1;
    if (this.#problems.length >= MAX_PROBLEMS) return;
    // Anything else is a value of the source that no entity can have as its identifier.
    const isIdentifier = entity !== undefined && ENTITY_IDENTIFIER_PATTERN.test(entity);
    this.#problems.push({ ...problem, ...(isIdentifier && { entity }) });
  }

  #end(state: FinalState): RunReport {
    return {
      state,
      ...(this.#reason !== undefined && { reason: this.#reason }),
      counts: Object.fromEntries(this.#counts),
      problems: this.#problems,
      problemCount: this.#problemCount,
    };
  }
}

/** The report as the queue stores it: the one place that knows both shapes. */
export function toStoredReport({ counts, problems }: RunReport): StoredReport {
  return {
    counts,
    problems: problems.map(({ kind, code, blueprint, entity, field }) => ({
      kind,
      blueprint,
      ...(entity !== undefined && { object: entity }),
      ...(field !== undefined && { field }),
      reason: code,
    })),
  };
}

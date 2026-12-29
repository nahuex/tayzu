/**
 * Keeps what the calculations of a tenant give, some seconds after a change (011 design D4). It
 * answers nobody, so it asks Cerbos nothing: who may see a value is decided when it is read.
 */
import { withTenantTransaction } from '@tayzu/db';
import { createJqRunner } from '@tayzu/expressions';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import {
  calculationsBasis,
  type ComputedCalculation,
  type ComputedProperty,
} from '../domain/computed-resolve.js';
import { OWNER_TEAM_RELATION, TEAM_BLUEPRINT_IDENTIFIER } from '../domain/identifiers.js';
import {
  type CalculationPass,
  type CalculationPlace,
  type CalculationsToStore,
  closeCalculations,
  deleteCalculations,
  type EntitiesToCalculate,
  type EntityToCalculate,
  holdCalculationPlace,
  moveCalculationPlace,
  saveCalculations,
  selectBlueprintIds,
  selectCalculationPlace,
  selectEntitiesToCalculate,
} from '../persistence/calculations-repository.js';
import { selectComputedValues } from '../persistence/computed-repository.js';
import {
  LOCK_NOT_AVAILABLE_SQLSTATE,
  pgErrorInfo,
  QUERY_CANCELED_SQLSTATE,
} from '../persistence/db-errors.js';
import {
  giveWay,
  keepRows,
  type Seq,
  selectChangedEntities,
} from '../persistence/rule-results-repository.js';
import {
  countCalculations,
  countTimeout,
  observeCalculations,
  recordCalculationLag,
} from '../telemetry/calculations.js';
import { loadComputedBlueprints, resolveIn } from './computed-blueprints.js';
import { loadEntityRelationDefinitions, loadSpecRelationsByIds } from './entity-page.js';
import {
  type CalculationResults,
  type EntityOfCalculation,
  evaluateCalculations,
} from './evaluate-calculations.js';

const HOUR_MS = 3_600_000;
/** Of one tenant, before the next one has its turn. */
export const CALCULATIONS_TURN_MS = 10_000;
/** For each query. Half of a turn, so that a new turn always gets through one. */
const READ_TIMEOUT_MS = 5_000;
/** The entities of one evaluation. */
const GROUP_SIZE = 50;
/** One that did not end fails for this long without running, or its tenant would never move on. */
const SLOW_MS = 600_000;
const MAX_SLOW = 1_000;

export interface CalculationsOptions {
  /** As `tayzu_app`. */
  readonly pool: Pool;
  readonly now?: () => Date;
  /** Of one step. */
  readonly limits?: { readonly entities?: number; readonly readMs?: number };
}

export interface CalculationsStep {
  /**
   * `lost`: another worker was first, or a change was in the way. `late`: the time was over before a
   * group of entities was. Nothing is saved then.
   */
  readonly outcome: 'moved' | 'idle' | 'lost' | 'late';
  readonly entities: number;
  /** The values that are not there because they failed, or were too large. */
  readonly failed: number;
}

export interface Calculations {
  /** One step. There can be more until it is `idle`. `endBy` is a `performance.now()`. */
  refresh(tenantId: string, options?: { readonly endBy?: number }): Promise<CalculationsStep>;
  close(): Promise<void>;
}

/** A blueprint with calculations. */
interface Own {
  readonly id: string;
  readonly identifier: string;
  readonly basis: string;
  readonly properties: ReadonlyMap<string, ComputedProperty>;
  readonly calculations: readonly ComputedCalculation[];
}

interface Entity extends Pick<EntityOfCalculation, 'entity'> {
  readonly id: string;
  readonly version: number;
  /** Its first change since the place, when that is why it is here. */
  readonly first?: Seq;
}

interface Group {
  readonly own: Own;
  readonly entities: readonly Entity[];
}

type Passes = Record<string, CalculationPass>;
type Row = CalculationsToStore & { readonly results: CalculationResults };

/** What a step read, and what is left to do with it. */
interface Plan {
  readonly place: CalculationPlace;
  readonly passes: Passes;
  readonly work:
    | { readonly kind: 'none' }
    /** The blueprint has no calculations any more. */
    | { readonly kind: 'delete'; readonly blueprintId: string }
    /** `next` is the first change that did not fit. */
    | {
        readonly kind: 'changes';
        readonly groups: readonly Group[];
        readonly changedAt: string;
        readonly next?: Seq;
      }
    | {
        readonly kind: 'pass';
        readonly own: Own;
        readonly pass: CalculationPass & { readonly walk: NonNullable<CalculationPass['walk']> };
        readonly groups: readonly Group[];
        readonly isLast: boolean;
      };
}

const NOTHING = { entities: 0, failed: 0 } as const;

export function createCalculations({
  pool,
  now = () => new Date(),
  limits: { entities: maxEntities = 200, readMs = READ_TIMEOUT_MS } = {},
}: CalculationsOptions): Calculations {
  // One for all of them, so they never take more than one of the places of the process.
  const jq = createJqRunner();
  let isClosed = false;
  /** Until when, by the tenant and the definition. */
  const slow = new Map<string, number>();

  async function plan(tx: NodePgDatabase, tenantId: string, at: Date): Promise<Plan | undefined> {
    const place = await selectCalculationPlace(tx, tenantId);
    if (place === undefined) return undefined;
    const all = await loadOwn(tx, tenantId);
    const passes: Passes = { ...place.passes };
    const gone = Object.keys(passes).find((id) => !all.some((own) => own.id === id));
    if (gone !== undefined) return { place, passes, work: { kind: 'delete', blueprintId: gone } };
    for (const { id, basis } of all) {
      if (passes[id]?.basis !== basis) {
        passes[id] = { basis, walk: { reason: 'first', after: null } };
      }
    }
    const work =
      (await planChanges(tx, tenantId, place, all)) ??
      (await planPass(tx, tenantId, passes, all, at)) ??
      ({ kind: 'none' } as const);
    return { place, passes, work };
  }

  async function planChanges(
    tx: NodePgDatabase,
    tenantId: string,
    { position }: CalculationPlace,
    all: readonly Own[],
  ): Promise<Plan['work'] | undefined> {
    const changed = await selectChangedEntities(tx, tenantId, {
      after: position,
      blueprints: all.map(({ identifier }) => identifier),
      limit: maxEntities + 1,
    });
    const [oldest] = changed;
    if (oldest === undefined) return undefined;
    const next = changed[maxEntities]?.first;
    const taken = changed.slice(0, maxEntities);
    const groups: Group[] = [];
    // First the blueprint with the oldest change, so that every step moves the place.
    for (const identifier of new Set(taken.map(({ blueprint }) => blueprint))) {
      const own = all.find((each) => each.identifier === identifier);
      if (own === undefined) continue;
      const firsts = new Map(
        taken
          .filter(({ blueprint }) => blueprint === identifier)
          .map((change) => [change.identifier, change.first]),
      );
      const rows = await loadEntities(tx, tenantId, own, { identifiers: [...firsts.keys()] });
      const entities = rows
        .map((row) => ({ ...row, first: firsts.get(row.entity.identifier) ?? position }))
        .sort((a, b) => Number(BigInt(a.first) - BigInt(b.first)));
      groups.push(...groupsOf(own, entities));
    }
    return {
      kind: 'changes',
      groups,
      changedAt: oldest.first_at,
      ...(next !== undefined && { next }),
    };
  }

  /** The next entities of a pass. The ones with no value at all go before the ones of every hour. */
  async function planPass(
    tx: NodePgDatabase,
    tenantId: string,
    passes: Passes,
    all: readonly Own[],
    at: Date,
  ): Promise<Plan['work'] | undefined> {
    const find = (isNext: (pass: CalculationPass) => boolean): Own | undefined =>
      all.find(({ id }) => passes[id] !== undefined && isNext(passes[id]));
    const own =
      find(({ walk }) => walk?.reason === 'first') ??
      find(({ walk }) => walk?.reason === 'time') ??
      find(({ nextAt }) => nextAt !== undefined && new Date(nextAt) <= at);
    if (own === undefined) return undefined;
    const { basis } = own;
    const walk = passes[own.id]?.walk ?? ({ reason: 'time', after: null } as const);
    const entities = await loadEntities(tx, tenantId, own, {
      after: walk.after,
      limit: maxEntities,
      ...(walk.reason === 'first' && { without: basis }),
    });
    return {
      kind: 'pass',
      own,
      pass: { basis, walk },
      groups: groupsOf(own, entities),
      isLast: entities.length < maxEntities,
    };
  }

  const keyOf = (tenantId: string, { basis }: ComputedCalculation): string =>
    `${tenantId}:${basis}`;

  function markSlow(tenantId: string, calculation: ComputedCalculation): void {
    countTimeout();
    // The oldest one goes.
    const [oldest] = slow.keys();
    if (slow.size >= MAX_SLOW && oldest !== undefined) slow.delete(oldest);
    slow.set(keyOf(tenantId, calculation), performance.now() + SLOW_MS);
  }

  /**
   * The mirrors and the aggregations that the expressions name, by entity. When they take too long,
   * the calculations that need them are slow, and the others go on. Undefined when it is late.
   */
  async function loadInputs(
    tenantId: string,
    { own, entities }: Group,
    running: readonly ComputedCalculation[],
    endBy: number,
  ): Promise<ReadonlyMap<string, Record<string, unknown>> | undefined> {
    const reads = [...new Set(running.flatMap((calculation) => calculation.reads))].flatMap(
      (name) => own.properties.get(name) ?? [],
    );
    const inputs = new Map<string, Record<string, unknown>>();
    if (reads.length === 0) return inputs;
    const left = Math.floor(endBy - performance.now());
    if (left <= 0) return undefined;
    try {
      const values = await withTenantTransaction(
        pool,
        { tenantId },
        (client) =>
          selectComputedValues(
            drizzle(client),
            reads,
            entities.map(({ id }) => id),
            { tenantId },
          ),
        { statementTimeoutMs: Math.min(readMs, left), isSnapshot: true },
      );
      for (const { entity_id, property, value } of values) {
        const name = reads[property]?.name;
        if (name === undefined || value === null) continue;
        inputs.set(entity_id, { ...inputs.get(entity_id), [name]: value });
      }
    } catch (error) {
      if (pgErrorInfo(error).code !== QUERY_CANCELED_SQLSTATE) throw error;
      if (left < readMs) return undefined;
      for (const calculation of running) {
        if (calculation.reads.length > 0) markSlow(tenantId, calculation);
      }
    }
    return inputs;
  }

  /** The groups that there was time for, in order. */
  async function evaluate(
    tenantId: string,
    groups: readonly Group[],
    endBy: number,
  ): Promise<{ readonly done: number; readonly rows: readonly Row[] }> {
    const rows: Row[] = [];
    const isSlow = (calculation: ComputedCalculation): boolean =>
      (slow.get(keyOf(tenantId, calculation)) ?? 0) > performance.now();
    for (const [done, group] of groups.entries()) {
      const { own, entities } = group;
      const running = own.calculations.filter((calculation) => !isSlow(calculation));
      const inputs = await loadInputs(tenantId, group, running, endBy);
      if (inputs === undefined) return { done, rows };
      const results = await evaluateCalculations({
        jq,
        calculations: own.calculations,
        entities: entities.map(({ id, entity }) => ({ entity, computed: inputs.get(id) ?? {} })),
        endBy,
        isSlow,
        onSlow: (calculation) => {
          markSlow(tenantId, calculation);
        },
      });
      if (results === undefined) return { done, rows };
      for (const [index, { id, version }] of entities.entries()) {
        rows.push({
          entity_id: id,
          entity_version: version,
          basis: own.basis,
          results: results[index] ?? {},
        });
      }
    }
    return { done: groups.length, rows };
  }

  /** False when another worker was first, or somebody's change was in the way. */
  async function trySave(
    tenantId: string,
    work: (tx: NodePgDatabase) => Promise<boolean>,
  ): Promise<boolean> {
    try {
      return await withTenantTransaction(pool, { tenantId }, async (client) => {
        const tx = drizzle(client);
        await giveWay(tx);
        return work(tx);
      });
    } catch (error) {
      if (pgErrorInfo(error).code === LOCK_NOT_AVAILABLE_SQLSTATE) return false;
      throw error;
    }
  }

  async function takeStep(tenantId: string, endBy: number): Promise<CalculationsStep> {
    const at = now();
    const planned = await withTenantTransaction(
      pool,
      { tenantId },
      (client) => plan(drizzle(client), tenantId, at),
      { statementTimeoutMs: readMs, isSnapshot: true },
    );
    if (planned === undefined) return { outcome: 'idle', ...NOTHING };
    const { place, passes, work } = planned;
    const { mark } = place;
    const move = (tx: NodePgDatabase, position: Seq, own: Passes, isIdle = false) =>
      moveCalculationPlace(tx, tenantId, mark, {
        position,
        passes: own,
        nextAt: isIdle ? nextTime(own, at) : at,
      });

    if (work.kind === 'none') {
      if (Object.keys(passes).length === 0) {
        const isDone = await trySave(tenantId, (tx) => closeCalculations(tx, tenantId, mark));
        return { outcome: isDone ? 'idle' : 'lost', ...NOTHING };
      }
      const isSame = place.position === place.last && new Date(place.next_at) > at;
      const isDone =
        isSame || (await trySave(tenantId, (tx) => move(tx, place.last, passes, true)));
      return { outcome: isDone ? 'idle' : 'lost', ...NOTHING };
    }

    if (work.kind === 'delete') {
      const { blueprintId } = work;
      const isDone = await trySave(tenantId, async (tx) => {
        if (!(await holdCalculationPlace(tx, tenantId, mark))) return false;
        const isEmpty = await deleteCalculations(tx, tenantId, blueprintId);
        const rest = Object.entries(passes).filter(([id]) => id !== blueprintId);
        return move(tx, place.position, isEmpty ? Object.fromEntries(rest) : passes);
      });
      return { outcome: isDone ? 'moved' : 'lost', ...NOTHING };
    }

    const { groups } = work;
    const { done, rows } = await evaluate(tenantId, groups, endBy);
    // What fails while it closes did not fail.
    if (isClosed || (done === 0 && groups.length > 0)) return { outcome: 'late', ...NOTHING };
    const { position, own } = placeAfter(work, done, planned, at);
    let saved = rows;
    const isDone = await trySave(tenantId, async (tx) => {
      if (!(await move(tx, position, own))) return false;
      const ids = rows.map(({ entity_id }) => entity_id);
      // What was deleted meanwhile is left out.
      const kept = await keepRows(tx, 'catalog_entity', tenantId, ids);
      saved = rows.filter(({ entity_id }) => kept.has(entity_id));
      await saveCalculations(tx, tenantId, saved, at);
      return true;
    });
    if (!isDone) return { outcome: 'lost', ...NOTHING };
    if (work.kind === 'changes') {
      recordCalculationLag(at.getTime() - new Date(work.changedAt).getTime());
    }
    const counts = { stored: 0, failed: 0, too_large: 0 };
    for (const result of saved.flatMap(({ results }) => Object.values(results))) {
      counts['problem' in result ? result.problem : 'stored'] += 1;
    }
    countCalculations(tenantId, counts);
    return { outcome: 'moved', entities: saved.length, failed: counts.failed + counts.too_large };
  }

  return {
    refresh: (tenantId, { endBy = performance.now() + CALCULATIONS_TURN_MS } = {}) =>
      observeCalculations(tenantId, () => takeStep(tenantId, endBy)),
    async close() {
      isClosed = true;
      await jq.close();
    },
  };
}

/** The place and the passes when the first `done` groups were worked out. */
function placeAfter(
  work: Extract<Plan['work'], { readonly groups: unknown }>,
  done: number,
  { place, passes }: Plan,
  at: Date,
): { readonly position: Seq; readonly own: Passes } {
  const left = work.groups.slice(done).flatMap(({ entities }) => entities);
  if (work.kind === 'changes') {
    const firsts = [...left.map(({ first }) => first), work.next].flatMap((first) =>
      first === undefined ? [] : [BigInt(first)],
    );
    const [oldest = BigInt(place.last) + 1n] = firsts.sort((a, b) => Number(a - b));
    return { position: String(oldest - 1n), own: passes };
  }
  const { own, pass, groups, isLast } = work;
  const last = groups[done - 1]?.entities.at(-1)?.id;
  const isOver = isLast && left.length === 0;
  const isTimed = own.calculations.some((calculation) => calculation.isTimed);
  const next: CalculationPass = isOver
    ? {
        basis: own.basis,
        ...(isTimed && { nextAt: new Date(at.getTime() + HOUR_MS).toISOString() }),
      }
    : { ...pass, walk: { ...pass.walk, after: last ?? null } };
  return { position: place.position, own: { ...passes, [own.id]: next } };
}

/** When somebody has to look again, if nothing changes. */
function nextTime(passes: Passes, at: Date): Date {
  const times = Object.values(passes).flatMap(({ nextAt }) =>
    nextAt === undefined ? [] : [new Date(nextAt).getTime()],
  );
  return new Date(Math.min(at.getTime() + HOUR_MS, ...times));
}

function groupsOf(own: Own, entities: readonly Entity[]): Group[] {
  const groups: Group[] = [];
  for (let start = 0; start < entities.length; start += GROUP_SIZE) {
    groups.push({ own, entities: entities.slice(start, start + GROUP_SIZE) });
  }
  return groups;
}

/** The blueprints of a tenant that have calculations. */
async function loadOwn(tx: NodePgDatabase, tenantId: string): Promise<readonly Own[]> {
  const blueprints = await loadComputedBlueprints(tx, tenantId);
  const having = [...blueprints.values()].filter(
    ({ computed }) => Object.keys(computed?.calculationProperties ?? {}).length > 0,
  );
  if (having.length === 0) return [];
  const ids = await selectBlueprintIds(
    tx,
    tenantId,
    having.map(({ identifier }) => identifier),
  );
  return having.flatMap((blueprint) => {
    const { identifier } = blueprint;
    const id = ids.get(identifier);
    if (id === undefined) return [];
    const properties = resolveIn(blueprints, identifier);
    const calculations = [...properties.values()].filter((each) => each.kind === 'calculation');
    return [{ id, identifier, basis: calculationsBasis(blueprint), properties, calculations }];
  });
}

/** What the expressions of a blueprint see of its entities. */
async function loadEntities(
  tx: NodePgDatabase,
  tenantId: string,
  { id }: Own,
  which: EntitiesToCalculate,
): Promise<Entity[]> {
  const rows = await selectEntitiesToCalculate(tx, tenantId, id, which);
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const definitions = await loadEntityRelationDefinitions(tx, tenantId, id);
  const relations = await loadSpecRelationsByIds(tx, tenantId, ids, definitions);
  // A person is only an email, and an expression would copy it where nobody asks who may see it.
  const shown = Object.entries(definitions.definitions)
    .filter(([, { target }]) => !target.startsWith('_') || target === TEAM_BLUEPRINT_IDENTIFIER)
    .map(([name]) => name);

  return rows.map((row) => ({
    id: row.id,
    version: row.version,
    entity: entityOf(row, relations.get(row.id) ?? {}, shown),
  }));
}

function entityOf(
  { identifier, title, properties, created_at, updated_at }: EntityToCalculate,
  relations: Readonly<Record<string, string | string[]>>,
  shown: readonly string[],
): EntityOfCalculation['entity'] {
  const own = Object.entries(relations).filter(([name]) => shown.includes(name));
  const team = relations[OWNER_TEAM_RELATION];
  return {
    identifier,
    title,
    properties,
    relations: Object.fromEntries(own),
    team: typeof team === 'string' && shown.includes(OWNER_TEAM_RELATION) ? team : null,
    createdAt: new Date(created_at).toISOString(),
    updatedAt: new Date(updated_at).toISOString(),
  };
}

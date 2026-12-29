/**
 * Keeps the last result of each rule, and writes an event when one changes (013 design D2, D3). Only
 * for a tenant with a trigger on them. It answers nobody, so it asks Cerbos nothing.
 */
import { withTenantTransaction } from '@tayzu/db';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';

import { calculationsOf, type ComputedProperty } from '../domain/computed-resolve.js';
import { basisOf, compareResults, computedUsedBy, dependsOnTime } from '../domain/rule-result.js';
import {
  resolveScorecard,
  type ResolvedScorecard,
  type ScorecardDefinition,
} from '../domain/scorecard.js';
import { selectBlueprintRow } from '../persistence/blueprints-repository.js';
import { selectReadyCalculations } from '../persistence/calculations-repository.js';
import { LOCK_NOT_AVAILABLE_SQLSTATE, pgErrorInfo } from '../persistence/db-errors.js';
import {
  appendResultEvents,
  countResults,
  type ChangedEntity,
  deleteResults,
  type EvaluatedEntity,
  evaluateEntities,
  giveWay,
  keepRows,
  MAX_CAUSES,
  movePlace,
  openPlace,
  type Pass,
  type PassReason,
  type Place,
  type ResultEvent,
  resultKey,
  type ResultToStore,
  savePasses,
  saveResults,
  type ScorecardState,
  type Selection,
  selectChangedEntities,
  selectDefinitions,
  selectPlace,
  selectScorecardStates,
  selectStoredResults,
  type Seq,
} from '../persistence/rule-results-repository.js';
import { selectSettersOfEnded, type Setter } from '../persistence/timers-repository.js';
import {
  countRuleChanges,
  emitFirstDone,
  observeRefresh,
  recordLag,
} from '../telemetry/rule-results.js';
import { loadFilterBlueprint } from './filter-blueprints.js';

const HOUR_MS = 3_600_000;
/** A scorecard that changes tells nobody, so somebody looks this often. */
const LOOK_MS = 60_000;
/** For the queries of one step. */
const READ_TIMEOUT_MS = 15_000;
/** The definitions that are read at once: each one can have 32 KiB. */
const SCORECARDS_AT_ONCE = 50;

export interface RuleResultsOptions {
  /** As `tayzu_app`. */
  readonly pool: Pool;
  readonly now?: () => Date;
  /** Of one step. */
  readonly limits?: { readonly entities?: number; readonly events?: number };
}

export interface RefreshStep {
  /** `lost`: another worker was first, and nothing was saved. */
  readonly outcome: 'moved' | 'lost' | 'idle';
  readonly reason?: 'change' | PassReason;
  readonly entities: number;
  /** The results of rules, one event each. */
  readonly changed: number;
}

export interface RuleResults {
  /** One step. There can be more until it is `idle`. */
  refresh(tenantId: string): Promise<RefreshStep>;
}

/** With what it takes to evaluate it. */
interface Scorecard {
  readonly state: ScorecardState & { readonly basis: string };
  readonly definition: ScorecardDefinition;
  readonly resolved: ResolvedScorecard;
  readonly isTimed: boolean;
  /** The properties that Tayzu works out and it uses. */
  readonly computed: readonly ComputedProperty[];
}

/** What a step read, and what it has to save. */
interface Plan {
  readonly place: Place;
  readonly to: Seq;
  readonly reason: RefreshStep['reason'];
  readonly passes: readonly Pass[];
  readonly entities: number;
  readonly results: readonly ResultToStore[];
  readonly events: readonly (ResultEvent & {
    readonly scorecardId: string;
    readonly entityId: string;
    readonly isPassed: boolean;
  })[];
  /** Of the pass that ends here. */
  readonly finished: readonly string[];
  /** When the oldest change of the step was made. */
  readonly changedAt: Date | undefined;
  readonly nextAt: Date;
}

type Findings = Pick<Plan, 'results' | 'events'>;

const passOf = (state: ScorecardState, basis: string): Pass => ({
  scorecard_id: state.id,
  scorecard_version: state.version,
  blueprint_version: state.blueprint_version,
  basis,
  reason: state.reason,
  position: state.position,
  next_at: state.next_at,
});

export function createRuleResults({
  pool,
  now = () => new Date(),
  limits: { entities: maxEntities = 200, events: maxEvents = 1_000 } = {},
}: RuleResultsOptions): RuleResults {
  /** Those of one blueprint. */
  async function loadScorecards(
    tx: NodePgDatabase,
    tenantId: string,
    states: readonly ScorecardState[],
    at: Date,
  ): Promise<readonly Scorecard[]> {
    const row = await selectBlueprintRow(tx, tenantId, states[0]?.blueprint ?? '');
    // The snapshot has both.
    if (row === undefined) throw new Error('The blueprint of a scorecard is not there');
    const blueprint = await loadFilterBlueprint(tx, tenantId, row);
    const ids = states.map(({ id }) => id);
    const definitions = await selectDefinitions(tx, tenantId, ids);
    return states.flatMap((state) => {
      const definition = definitions.get(state.id);
      if (definition === undefined) return [];
      const basis = basisOf(definition, blueprint);
      const resolved = resolveScorecard(definition, blueprint, at);
      const computed = computedUsedBy(definition, blueprint).flatMap((name) => {
        // The blueprint of a filter cannot name the type of a plan.
        const plan = blueprint.computed?.[name]?.plan as ComputedProperty | undefined;
        return plan ?? [];
      });
      const isTimed = dependsOnTime(definition, blueprint);
      return [{ state: { ...state, basis }, definition, resolved, isTimed, computed }];
    });
  }

  /** The new basis of the scorecards that changed. With another one, everything is new. */
  async function renew(
    tx: NodePgDatabase,
    tenantId: string,
    stale: readonly ScorecardState[],
    at: Date,
  ): Promise<readonly Pass[]> {
    const passes: Pass[] = [];
    for (const own of groupBy(stale, ({ blueprint }) => blueprint)) {
      const bases = new Map(own.map(({ id, basis }) => [id, basis]));
      for (const { state, isTimed } of await loadScorecards(tx, tenantId, own, at)) {
        const pass = passOf(state, state.basis);
        const isSame = bases.get(state.id) === state.basis;
        const next_at = isTimed ? nextPass(at) : null;
        passes.push(isSame ? pass : { ...pass, reason: 'first', position: null, next_at });
      }
    }
    return passes;
  }

  /** The entities of one blueprint, until there are too many events. */
  async function evaluate(
    tx: NodePgDatabase,
    tenantId: string,
    {
      scorecards,
      selection,
      changes,
      room,
      at,
    }: {
      readonly scorecards: readonly Scorecard[];
      readonly selection: Selection;
      readonly changes: (
        entities: readonly EvaluatedEntity[],
      ) => Promise<ReadonlyMap<string, ChangedEntity>>;
      readonly room: number;
      readonly at: Date;
    },
  ): Promise<Findings & { readonly found: readonly EvaluatedEntity[]; readonly rest: number }> {
    const blueprintId = scorecards[0]?.state.blueprint_id ?? '';
    const found = await evaluateEntities(
      tx,
      { tenantId, blueprintId },
      selection,
      scorecards.map(({ resolved }) => resolved),
    );
    const stored = await selectStoredResults(
      tx,
      tenantId,
      scorecards.map(({ state }) => state.id),
      found.map(({ id }) => id),
    );
    const causes = await changes(found);
    // A rule can see the date before the turn of the timers does (060 design D3).
    const setters = await selectSettersOfEnded(
      tx,
      tenantId,
      found.map(({ id }) => id),
      at,
    );
    const results: ResultToStore[] = [];
    const events: Plan['events'][number][] = [];
    // In the order of their changes, so that the ones left out are the last ones.
    const inOrder =
      'identifiers' in selection
        ? [...found].sort(
            (a, b) =>
              selection.identifiers.indexOf(a.identifier) -
              selection.identifiers.indexOf(b.identifier),
          )
        : found;
    for (const [index, entity] of inOrder.entries()) {
      const own = resultsOf(entity, {
        scorecards,
        stored,
        cause: withSetters(causes.get(entity.identifier), setters.get(entity.id)),
        at,
      });
      if (events.length > 0 && events.length + own.events.length > room) {
        return { results, events, found: inOrder.slice(0, index), rest: inOrder.length - index };
      }
      results.push(...own.results);
      events.push(...own.events);
    }
    return { results, events, found: inOrder, rest: 0 };
  }

  async function planChanges(
    tx: NodePgDatabase,
    tenantId: string,
    place: Place,
    states: readonly ScorecardState[],
    at: Date,
  ): Promise<Omit<Plan, 'place' | 'nextAt'> | undefined> {
    const byBlueprint = new Map(
      groupBy(states, ({ blueprint }) => blueprint).map((own) => [own[0]?.blueprint ?? '', own]),
    );
    const changed = await selectChangedEntities(tx, tenantId, {
      after: place.position,
      // Before its calculations are worked out again, a rule would see the ones of before.
      until: place.last,
      blueprints: [...byBlueprint.keys()],
      limit: maxEntities + 1,
    });
    const [oldest] = changed;
    if (oldest === undefined) return undefined;
    const taken = changed.slice(0, maxEntities);
    /** The first change that is for the next step. */
    let firstLeft = changed[maxEntities]?.first;
    const leave = (first: Seq): void => {
      if (firstLeft === undefined || BigInt(first) < BigInt(firstLeft)) firstLeft = first;
    };
    const results: ResultToStore[] = [];
    const events: Plan['events'][number][] = [];
    let entities = 0;
    for (const group of groupBy(taken, ({ blueprint }) => blueprint)) {
      const own = byBlueprint.get(group[0]?.blueprint ?? '') ?? [];
      const causes = new Map(group.map((change) => [change.identifier, change]));
      const scorecards = await loadScorecards(tx, tenantId, own, at);
      const step = await evaluate(tx, tenantId, {
        scorecards,
        selection: { identifiers: group.map(({ identifier }) => identifier) },
        changes: () => Promise.resolve(causes),
        room: maxEvents - events.length,
        at,
      });
      if (step.rest > 0) {
        const seen = new Set(step.found.map(({ identifier }) => identifier));
        const last = group.findLastIndex(({ identifier }) => seen.has(identifier));
        const next = group[last + 1];
        if (next !== undefined) leave(next.first);
      }
      // Alone, it can have more than the room. With others before, it is for the next step.
      if (events.length > 0 && events.length + step.events.length > maxEvents) {
        if (group[0] !== undefined) leave(group[0].first);
        continue;
      }
      results.push(...step.results);
      events.push(...step.events);
      entities += step.found.length;
    }
    return {
      to: firstLeft === undefined ? place.last : String(BigInt(firstLeft) - 1n),
      reason: 'change',
      passes: [],
      entities,
      results,
      events,
      finished: [],
      changedAt: new Date(oldest.first_at),
    };
  }

  /**
   * Of one blueprint, those with a pass to do, but not yet: a calculation that they use is not worked out for every
   * entity. Its values would arrive after the pass, and be told as changes (011 design D6).
   */
  async function findWaiting(
    tx: NodePgDatabase,
    tenantId: string,
    states: readonly ScorecardState[],
    at: Date,
  ): Promise<ReadonlySet<string>> {
    const waiting = new Set<string>();
    const scorecards = await loadScorecards(tx, tenantId, states, at);
    if (scorecards.every(({ computed }) => computed.length === 0)) return waiting;
    const ready = await selectReadyCalculations(tx, tenantId);
    for (const { state, computed } of scorecards) {
      const isReady = computed
        .flatMap(calculationsOf)
        .every(({ blueprint, storedBasis }) => ready.get(blueprint) === storedBasis);
      if (!isReady) waiting.add(state.id);
    }
    return waiting;
  }

  /** The next entities of a pass, for the scorecards of the same blueprint that are at the same one. */
  async function planPass(
    tx: NodePgDatabase,
    tenantId: string,
    place: Place,
    all: readonly ScorecardState[],
    at: Date,
  ): Promise<Omit<Plan, 'place' | 'nextAt'> | undefined> {
    const isDue = ({ reason, next_at }: ScorecardState): boolean =>
      reason === null && next_at !== null && new Date(next_at) <= at;
    let states = all.filter((state) => state.reason !== null || isDue(state));
    const next = (): ScorecardState | undefined =>
      states.find(({ reason }) => reason === 'first') ??
      states.find(({ reason }) => reason === 'time') ??
      states[0];
    let first = next();
    for (let checked = ''; first !== undefined && first.blueprint !== checked; first = next()) {
      checked = first.blueprint;
      const own = states.filter(({ blueprint }) => blueprint === checked);
      const waiting = await findWaiting(tx, tenantId, own, at);
      states = states.filter(({ id }) => !waiting.has(id));
    }
    if (first === undefined) return undefined;
    const reason = first.reason ?? 'time';
    const together = states.filter(
      (state) =>
        state.blueprint_id === first.blueprint_id &&
        state.reason === first.reason &&
        state.position === first.position,
    );
    const scorecards = await loadScorecards(tx, tenantId, together, at);
    const step = await evaluate(tx, tenantId, {
      scorecards: scorecards.map(({ state, ...rest }) => ({
        ...rest,
        state: { ...state, reason },
      })),
      selection: { after: first.position, limit: maxEntities },
      changes: async (entities) => {
        const changed = await selectChangedEntities(tx, tenantId, {
          after: place.position,
          blueprints: [first.blueprint],
          identifiers: entities.map(({ identifier }) => identifier),
          limit: entities.length,
        });
        return new Map(changed.map((change) => [change.identifier, change]));
      },
      room: maxEvents,
      at,
    });
    const isFinished = step.rest === 0 && step.found.length < maxEntities;
    const position = step.found.at(-1)?.id ?? first.position;
    return {
      to: place.position,
      reason,
      passes: scorecards.map(({ state, isTimed }) => ({
        ...passOf(state, state.basis),
        ...(isFinished
          ? {
              reason: null,
              position: null,
              next_at: isTimed ? nextPass(at) : null,
            }
          : { reason, position }),
      })),
      entities: step.found.length,
      results: step.results,
      events: step.events,
      finished: isFinished && reason === 'first' ? scorecards.map(({ state }) => state.id) : [],
      changedAt: undefined,
    };
  }

  async function plan(tx: NodePgDatabase, tenantId: string, at: Date): Promise<Plan | undefined> {
    const place = await selectPlace(tx, tenantId);
    if (place === undefined) return undefined;
    const stored = await selectScorecardStates(tx, tenantId);
    const stale = stored.filter(({ is_current }) => !is_current);
    const renewed = await renew(tx, tenantId, stale.slice(0, SCORECARDS_AT_ONCE), at);
    if (stale.length > SCORECARDS_AT_ONCE) {
      const step = { to: place.position, reason: 'first', ...NOTHING } as const;
      return { place, ...step, passes: renewed, nextAt: at };
    }
    const passes = new Map(renewed.map((pass) => [pass.scorecard_id, pass]));
    const states = stored.map((state) => {
      const { basis, reason, position, next_at } = passes.get(state.id) ?? state;
      return { ...state, basis, reason, position, next_at };
    });
    const step =
      (await planChanges(tx, tenantId, place, states, at)) ??
      (await planPass(tx, tenantId, place, states, at));
    for (const pass of step?.passes ?? []) passes.set(pass.scorecard_id, pass);
    const toSave = [...passes.values()];
    if (step !== undefined) return { place, ...step, passes: toSave, nextAt: at };
    const times = states.flatMap(({ next_at }) =>
      next_at === null ? [] : [new Date(next_at).getTime()],
    );
    const nextAt = new Date(Math.min(at.getTime() + LOOK_MS, ...times));
    return { place, to: place.last, reason: undefined, ...NOTHING, passes: toSave, nextAt };
  }

  /** Undefined when another worker was first, or somebody's change was in the way. */
  async function trySave(tenantId: string, planned: Plan, at: Date) {
    try {
      return await withTenantTransaction(pool, { tenantId }, (client) =>
        save(drizzle(client), tenantId, planned, at),
      );
    } catch (error) {
      const { code } = pgErrorInfo(error);
      if (code === LOCK_NOT_AVAILABLE_SQLSTATE) return undefined;
      throw error;
    }
  }

  /** Undefined when another worker was first. Otherwise, what was saved. */
  async function save(
    tx: NodePgDatabase,
    tenantId: string,
    { place, to, nextAt, passes, results, events, finished }: Plan,
    at: Date,
  ) {
    await giveWay(tx);
    if (!(await movePlace(tx, tenantId, { mark: place.mark, to, nextAt }))) return undefined;
    // What was deleted meanwhile is left out.
    const scorecardIds = [...passes, ...results].map(({ scorecard_id }) => scorecard_id);
    const scorecards = await keepRows(tx, 'catalog_scorecard', tenantId, unique(scorecardIds));
    const entityIds = unique(results.map(({ entity_id }) => entity_id));
    const entities = await keepRows(tx, 'catalog_entity', tenantId, entityIds);
    await savePasses(
      tx,
      tenantId,
      passes.filter(({ scorecard_id }) => scorecards.has(scorecard_id)),
    );
    await saveResults(
      tx,
      tenantId,
      results.filter((own) => scorecards.has(own.scorecard_id) && entities.has(own.entity_id)),
    );
    const saved = events.filter(
      ({ scorecardId, entityId }) => scorecards.has(scorecardId) && entities.has(entityId),
    );
    await appendResultEvents(tx, tenantId, saved, at);
    const counts: number[] = [];
    for (const id of finished) counts.push(await countResults(tx, tenantId, id));
    return { events: saved, counts };
  }

  return {
    refresh: (tenantId) =>
      observeRefresh(tenantId, async () => {
        const at = now();
        const planned = await withTenantTransaction(
          pool,
          { tenantId },
          (client) => plan(drizzle(client), tenantId, at),
          { statementTimeoutMs: READ_TIMEOUT_MS, isSnapshot: true },
        );
        if (planned === undefined) return { outcome: 'idle', entities: 0, changed: 0 };
        const { reason, entities, changedAt } = planned;
        const saved = await trySave(tenantId, planned, at);
        if (saved === undefined) return { outcome: 'lost', entities: 0, changed: 0 };
        const { events, counts } = saved;
        const passed = events.filter(({ isPassed }) => isPassed).length;
        countRuleChanges({ passed, notPassed: events.length - passed });
        for (const count of counts) emitFirstDone(tenantId, count);
        if (changedAt !== undefined) recordLag(at.getTime() - changedAt.getTime());
        if (reason === undefined) return { outcome: 'idle', entities, changed: 0 };
        return { outcome: 'moved', reason, entities, changed: events.length };
      }),
  };
}

const NOTHING = {
  entities: 0,
  results: [],
  events: [],
  finished: [],
  changedAt: undefined,
} as const;

const nextPass = (at: Date): string => new Date(at.getTime() + HOUR_MS).toISOString();

const unique = (values: readonly string[]): string[] => [...new Set(values)];

function groupBy<Item>(items: readonly Item[], keyOf: (item: Item) => string): Item[][] {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const key = keyOf(item);
    const own = groups.get(key);
    if (own === undefined) groups.set(key, [item]);
    else own.push(item);
  }
  return [...groups.values()];
}

/** What one entity has now in each scorecard, against what is stored. */
function resultsOf(
  { id, identifier, results }: EvaluatedEntity,
  {
    scorecards,
    stored,
    cause,
    at,
  }: {
    readonly scorecards: readonly Scorecard[];
    readonly stored: Awaited<ReturnType<typeof selectStoredResults>>;
    /** Undefined when nobody changed it. */
    readonly cause: Cause | undefined;
    readonly at: Date;
  },
): Findings {
  const toStore: ResultToStore[] = [];
  const events: Plan['events'][number][] = [];
  for (const [index, { state, definition, resolved }] of scorecards.entries()) {
    const passed = results[index] ?? null;
    // The first pass did not get to it, so what is stored can be of long ago.
    const isFirst = state.reason === 'first' && (state.position === null || id > state.position);
    const { store, changes } = compareResults({
      definition,
      basis: state.basis,
      stored: stored.get(resultKey(state.id, id)),
      passed,
      level: levelIndex(resolved, passed),
      now: at,
      isFirst,
    });
    if (store !== undefined) toStore.push({ scorecard_id: state.id, entity_id: id, result: store });
    for (const { rule: position, before, after } of changes) {
      const rule = definition.rules[position];
      if (rule === undefined) continue;
      events.push({
        scorecardId: state.id,
        entityId: id,
        isPassed: after.result === 'Passed',
        identifier: `${definition.identifier}:${rule.identifier}:${identifier}`,
        snapshot: {
          title: rule.title,
          blueprint: state.blueprint,
          entity: identifier,
          scorecard: definition.identifier,
          rule: rule.identifier,
          level: rule.level,
          before,
          after,
          causes: cause?.causes ?? [],
          ...(cause !== undefined && cause.authors > MAX_CAUSES && { moreCauses: true }),
        },
      });
    }
  }
  return { results: toStore, events };
}

type Cause = Pick<ChangedEntity, 'causes' | 'by' | 'authors'>;

/** Those who set a timer that ended are a cause too. More authors than places: nobody knows. */
function withSetters(cause: Cause | undefined, setters: readonly Setter[] = []): Cause | undefined {
  const others = setters.filter(({ author }) => cause?.by.includes(author) !== true);
  if (others.length === 0) return cause;
  const all = [...(cause?.causes ?? []), ...others.map(({ seq }) => seq)];
  all.sort((a, b) => Number(BigInt(a) - BigInt(b)));
  const by = [...(cause?.by ?? []), ...others.map(({ author }) => author)];
  const authors = (cause?.authors ?? 0) + others.length;
  return { causes: all.slice(-MAX_CAUSES), by, authors };
}

/** As `levelOf`, with indexes. */
function levelIndex({ rules }: ResolvedScorecard, passed: readonly boolean[] | null): number {
  const broken = rules.filter((_, index) => passed?.[index] !== true).map(({ level }) => level);
  const lowest = Math.min(...broken, Infinity);
  return Math.max(0, ...rules.map(({ level }) => level).filter((level) => level < lowest));
}

/** In the transaction that publishes the first trigger of a tenant. Everything starts in silence. */
export async function openRuleResults(
  client: PoolClient,
  tenantId: string,
  at: { readonly lastSeq: Seq; readonly now: Date },
): Promise<void> {
  await openPlace(drizzle(client), tenantId, at);
}

/** When it has no trigger any more. True when nothing is left; otherwise there is more to delete. */
export async function closeRuleResults(client: PoolClient, tenantId: string): Promise<boolean> {
  return deleteResults(drizzle(client), tenantId);
}

/**
 * Keeps until when each entity has to pass the rules with a deadline (057 design D2). It answers nobody, so
 * it asks Cerbos nothing.
 */
import { withTenantTransaction } from '@tayzu/db';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import {
  deadlineOf,
  deadlinesBasisOf,
  hasDeadline,
  onlyDeadlines,
  ruleBasisOf,
} from '../domain/rule-deadline.js';
import type { RuleDeadline, ScorecardDefinition } from '../domain/scorecard.js';
import { LOCK_NOT_AVAILABLE_SQLSTATE, pgErrorInfo } from '../persistence/db-errors.js';
import {
  closeDeadlines,
  type DeadlineState,
  type DeadlineWalk,
  deleteDeadlines,
  endExceptions,
  leaveScorecard,
  openDeadlines,
  type RuleOfEntity,
  ruleKey,
  saveDeadlines,
  saveWalks,
  selectDeadlines,
  selectDeadlineStates,
  selectOpenExceptions,
} from '../persistence/rule-deadlines-repository.js';
import {
  type ChangedEntity,
  evaluateEntities,
  giveWay,
  keepRows,
  MAX_CAUSES,
  movePlace,
  type Place,
  selectChangedEntities,
  type Selection,
  selectPlace,
  type Seq,
} from '../persistence/rule-results-repository.js';
import { selectSettersOfEnded } from '../persistence/timers-repository.js';
import { observeDeadlines } from '../telemetry/rule-deadlines.js';
import {
  findWaiting,
  groupBy,
  loadScorecards,
  type Scorecard,
  unique,
  withSetters,
} from './rule-evaluation.js';

const CURSOR = 'catalog_rule_deadline_cursor';
const HOUR_MS = 3_600_000;
/** A blueprint that changes tells nobody, so somebody looks this often. */
const LOOK_MS = 60_000;
/** For the queries of one step. */
const READ_TIMEOUT_MS = 15_000;
/** The definitions that are read at once: each one can have 32 KiB. */
const SCORECARDS_AT_ONCE = 50;
/** The most dates that one step can write. */
const DEADLINES_AT_ONCE = 6_000;

export interface RuleDeadlinesOptions {
  /** As `tayzu_app`. */
  readonly pool: Pool;
  readonly now?: () => Date;
  /** Of one step. */
  readonly limits?: { readonly entities?: number };
}

export interface DeadlinesStep {
  /** `lost`: another worker was first, or somebody was writing. Nothing was saved. */
  readonly outcome: 'moved' | 'lost' | 'idle';
  readonly entities: number;
}

export interface RuleDeadlines {
  /** One step. There can be more until it is `idle`. */
  refresh(tenantId: string): Promise<DeadlinesStep>;
}

type OwnScorecard = Scorecard<DeadlineState>;

/** A rule that an entity does not pass, and has to. */
interface Broken extends RuleOfEntity {
  readonly basis: string;
  readonly deadline: RuleDeadline;
  readonly causes: readonly Seq[];
  readonly moreCauses: boolean;
}

interface Findings {
  readonly entityIds: readonly string[];
  readonly broken: readonly Broken[];
  /** The basis of each rule, by its scorecard and its identifier. */
  readonly bases: ReadonlyMap<string, string>;
}

/** What a step read, and what it has to save. */
interface Plan extends Findings {
  readonly place: Place;
  readonly to: Seq;
  readonly walks: readonly DeadlineWalk[];
  readonly scorecardIds: readonly string[];
  readonly nextAt: Date;
  /** The scorecard whose dates go. */
  readonly leaving?: string;
  readonly outcome: 'moved' | 'idle' | 'closing';
}

const NOTHING = {
  entityIds: [],
  broken: [],
  bases: new Map<string, string>(),
  scorecardIds: [],
  walks: [],
} as const;

const walkOf = (state: DeadlineState, basis: string): DeadlineWalk => ({
  scorecard_id: state.id,
  scorecard_version: state.version,
  blueprint_version: state.blueprint_version,
  basis,
  is_walking: state.is_walking,
  position: state.position,
  next_at: state.next_at,
});

const nextPass = (at: Date): string => new Date(at.getTime() + HOUR_MS).toISOString();

const load = (
  tx: NodePgDatabase,
  tenantId: string,
  states: readonly DeadlineState[],
  at: Date,
): Promise<readonly OwnScorecard[]> => loadScorecards(tx, tenantId, states, at, onlyDeadlines);

/** What `scorecards`, of one blueprint, say of the entities that are selected. */
async function evaluate(
  tx: NodePgDatabase,
  tenantId: string,
  {
    scorecards,
    selection,
    changes,
    at,
  }: {
    readonly scorecards: readonly OwnScorecard[];
    readonly selection: Selection;
    readonly changes: (
      identifiers: readonly string[],
    ) => Promise<ReadonlyMap<string, ChangedEntity>>;
    readonly at: Date;
  },
): Promise<Findings> {
  const found = await evaluateEntities(
    tx,
    { tenantId, blueprintId: scorecards[0]?.state.blueprint_id ?? '' },
    selection,
    scorecards.map(({ resolved }) => resolved),
  );
  const entityIds = found.map(({ id }) => id);
  const causes = await changes(found.map(({ identifier }) => identifier));
  const setters = await selectSettersOfEnded(tx, tenantId, entityIds, at);
  const bases = new Map<string, string>();
  const broken: Broken[] = [];
  for (const [index, { state, definition, blueprint, resolved }] of scorecards.entries()) {
    for (const [position, rule] of definition.rules.entries()) {
      if (!hasDeadline(rule)) continue;
      const basis = ruleBasisOf(definition, rule, blueprint);
      bases.set(`${state.id}/${rule.identifier}`, basis);
      const canBeChecked = resolved.rules[position]?.query !== null;
      for (const { id, identifier, results } of found) {
        const own = results[index] ?? null;
        if (own === null || own[position] === true || !canBeChecked) continue;
        const cause = withSetters(causes.get(identifier), setters.get(id));
        broken.push({
          scorecardId: state.id,
          entityId: id,
          rule: rule.identifier,
          basis,
          deadline: rule.deadline,
          causes: cause?.causes ?? [],
          moreCauses: cause !== undefined && cause.authors > MAX_CAUSES,
        });
      }
    }
  }
  return { entityIds, broken, bases };
}

/** In a transaction that saves scorecards, before any other lock (D8). */
export async function startDeadlines(
  tx: NodePgDatabase,
  tenantId: string,
  definitions: readonly Pick<ScorecardDefinition, 'rules'>[],
): Promise<void> {
  if (!definitions.some(({ rules }) => rules.some(hasDeadline))) return;
  await openDeadlines(tx, tenantId, new Date());
}

export function createRuleDeadlines({
  pool,
  now = () => new Date(),
  limits: { entities: maxEntities = 200 } = {},
}: RuleDeadlinesOptions): RuleDeadlines {
  const roomFor = (scorecards: readonly OwnScorecard[]): number => {
    const rules = scorecards.reduce((sum, { definition }) => sum + definition.rules.length, 0);
    return Math.max(1, Math.min(maxEntities, Math.floor(DEADLINES_AT_ONCE / Math.max(1, rules))));
  };

  /** The new basis of the scorecards that changed. With another one, there is a pass. */
  async function renew(
    tx: NodePgDatabase,
    tenantId: string,
    stale: readonly DeadlineState[],
    at: Date,
  ): Promise<readonly DeadlineWalk[]> {
    const walks: DeadlineWalk[] = [];
    for (const own of groupBy(stale, ({ blueprint }) => blueprint)) {
      const bases = new Map(own.map(({ id, basis }) => [id, basis]));
      for (const { state, definition, blueprint, isTimed } of await load(tx, tenantId, own, at)) {
        const basis = deadlinesBasisOf(definition, blueprint);
        const walk = walkOf(state, basis);
        const isSame = bases.get(state.id) === basis;
        const next_at = isTimed ? nextPass(at) : null;
        walks.push(isSame ? walk : { ...walk, is_walking: true, position: null, next_at });
      }
    }
    return walks;
  }

  /** The entities of one blueprint that changed. Each step is of the one that did it first. */
  async function planChanges(
    tx: NodePgDatabase,
    tenantId: string,
    place: Place,
    states: readonly DeadlineState[],
    at: Date,
  ) {
    const range = { after: place.position, until: place.last };
    const blueprints = unique(states.map(({ blueprint }) => blueprint));
    const [oldest] = await selectChangedEntities(tx, tenantId, { ...range, blueprints, limit: 1 });
    if (oldest === undefined) return undefined;
    const own = states.filter(({ blueprint }) => blueprint === oldest.blueprint);
    const scorecards = await load(tx, tenantId, own, at);
    const others = blueprints.filter((blueprint) => blueprint !== oldest.blueprint);
    const [other] =
      others.length === 0
        ? []
        : await selectChangedEntities(tx, tenantId, { ...range, blueprints: others, limit: 1 });
    const room = roomFor(scorecards);
    const changed = await selectChangedEntities(tx, tenantId, {
      ...range,
      ...(other && { until: String(BigInt(other.first) - 1n) }),
      blueprints: [oldest.blueprint],
      limit: room + 1,
    });
    const taken = changed.slice(0, room);
    const findings = await evaluate(tx, tenantId, {
      scorecards,
      selection: { identifiers: taken.map(({ identifier }) => identifier) },
      changes: () => Promise.resolve(new Map(taken.map((change) => [change.identifier, change]))),
      at,
    });
    /** The first change that is for the next step. */
    const firstLeft = changed[room]?.first ?? other?.first;
    return {
      ...findings,
      to: firstLeft === undefined ? place.last : String(BigInt(firstLeft) - 1n),
      walks: [],
      scorecardIds: own.map(({ id }) => id),
    };
  }

  /** The next entities of a pass, for the scorecards of the same blueprint that are at the same one. */
  async function planPass(
    tx: NodePgDatabase,
    tenantId: string,
    place: Place,
    all: readonly DeadlineState[],
    at: Date,
  ) {
    const isDue = ({ next_at }: DeadlineState): boolean =>
      next_at !== null && new Date(next_at) <= at;
    const walking = all.filter((state) => state.is_walking || isDue(state));
    for (const own of groupBy(walking, ({ blueprint }) => blueprint)) {
      const waiting = await findWaiting(tx, tenantId, own, at, onlyDeadlines);
      const ready = own.filter(({ id }) => !waiting.has(id));
      const [first] = ready;
      if (first === undefined) continue;
      const together = ready.filter(({ position }) => position === first.position);
      const scorecards = await load(tx, tenantId, together, at);
      const room = roomFor(scorecards);
      const findings = await evaluate(tx, tenantId, {
        scorecards,
        selection: { after: first.position, limit: room },
        changes: async (identifiers) => {
          const changed = await selectChangedEntities(tx, tenantId, {
            after: place.position,
            blueprints: [first.blueprint],
            identifiers,
            limit: identifiers.length,
          });
          return new Map(changed.map((change) => [change.identifier, change]));
        },
        at,
      });
      const isFinished = findings.entityIds.length < room;
      return {
        ...findings,
        to: place.position,
        walks: scorecards.map(({ state, definition, blueprint, isTimed }) => ({
          ...walkOf(state, deadlinesBasisOf(definition, blueprint)),
          is_walking: !isFinished,
          position: isFinished ? null : (findings.entityIds.at(-1) ?? null),
          next_at: isTimed ? nextPass(at) : null,
        })),
        scorecardIds: together.map(({ id }) => id),
      };
    }
    return undefined;
  }

  async function plan(tx: NodePgDatabase, tenantId: string, at: Date): Promise<Plan | undefined> {
    const place = await selectPlace(tx, tenantId, CURSOR);
    if (place === undefined) return undefined;
    const stored = await selectDeadlineStates(tx, tenantId);
    const here = { place, to: place.position, nextAt: at, ...NOTHING, outcome: 'moved' } as const;
    const leaving = stored.find(({ has_deadline }) => !has_deadline);
    if (leaving !== undefined) {
      return { ...here, scorecardIds: [leaving.id], leaving: leaving.id };
    }
    if (stored.length === 0) return { ...here, to: place.last, outcome: 'closing' };

    const stale = stored.filter(({ is_current }) => !is_current);
    const renewed = await renew(tx, tenantId, stale.slice(0, SCORECARDS_AT_ONCE), at);
    if (stale.length > SCORECARDS_AT_ONCE) return { ...here, walks: renewed };
    const walks = new Map(renewed.map((walk) => [walk.scorecard_id, walk]));
    const states = stored.map((state) => {
      const { basis, is_walking, position, next_at } = walks.get(state.id) ?? state;
      return { ...state, basis, is_walking, position, next_at };
    });
    const step =
      (await planChanges(tx, tenantId, place, states, at)) ??
      (await planPass(tx, tenantId, place, states, at));
    for (const walk of step?.walks ?? []) walks.set(walk.scorecard_id, walk);
    const toSave = [...walks.values()];
    if (step !== undefined) return { ...here, ...step, walks: toSave };
    const times = states.flatMap(({ next_at }) =>
      next_at === null ? [] : [new Date(next_at).getTime()],
    );
    const nextAt = new Date(Math.min(at.getTime() + LOOK_MS, ...times));
    return { ...here, to: place.last, walks: toSave, nextAt, outcome: 'idle' };
  }

  /** False when another worker was first. */
  async function save(
    tx: NodePgDatabase,
    tenantId: string,
    planned: Plan,
    at: Date,
  ): Promise<boolean> {
    const { place, to, nextAt, walks, leaving, outcome } = planned;
    await giveWay(tx);
    // From here nobody else writes a date or decides an exception.
    if (!(await movePlace(tx, tenantId, { mark: place.mark, to, nextAt }, CURSOR))) return false;
    if (outcome === 'closing') {
      await closeDeadlines(tx, tenantId);
      return true;
    }
    // What was deleted meanwhile is left out.
    const wanted = unique([
      ...planned.scorecardIds,
      ...walks.map(({ scorecard_id }) => scorecard_id),
    ]);
    const scorecards = await keepRows(tx, 'catalog_scorecard', tenantId, wanted);
    if (leaving !== undefined) {
      if (scorecards.has(leaving)) await leaveScorecard(tx, tenantId, leaving);
      return true;
    }
    const entities = await keepRows(tx, 'catalog_entity', tenantId, planned.entityIds);
    await saveWalks(
      tx,
      tenantId,
      walks.filter(({ scorecard_id }) => scorecards.has(scorecard_id)),
    );
    const broken = planned.broken.filter(
      ({ scorecardId, entityId }) => scorecards.has(scorecardId) && entities.has(entityId),
    );
    if (entities.size > 0) await saveDates(tx, tenantId, { ...planned, broken }, at);
    return true;
  }

  return {
    refresh: (tenantId) =>
      observeDeadlines(
        tenantId,
        'catalog.rule_deadlines.refresh',
        async (): Promise<DeadlinesStep> => {
          const at = now();
          const planned = await withTenantTransaction(
            pool,
            { tenantId },
            (client) => plan(drizzle(client), tenantId, at),
            { statementTimeoutMs: READ_TIMEOUT_MS, isSnapshot: true },
          );
          if (planned === undefined) return { outcome: 'idle', entities: 0 };
          try {
            const isSaved = await withTenantTransaction(pool, { tenantId }, (client) =>
              save(drizzle(client), tenantId, planned, at),
            );
            if (!isSaved) return { outcome: 'lost', entities: 0 };
          } catch (error) {
            if (pgErrorInfo(error).code !== LOCK_NOT_AVAILABLE_SQLSTATE) throw error;
            return { outcome: 'lost', entities: 0 };
          }
          const outcome = planned.outcome === 'moved' ? 'moved' : 'idle';
          return { outcome, entities: planned.entityIds.length };
        },
        ({ entities }) => entities,
      ),
  };
}

/** What is stored of these entities becomes what is broken now. The caller has the place. */
async function saveDates(
  tx: NodePgDatabase,
  tenantId: string,
  { scorecardIds, entityIds, broken, bases }: Plan,
  at: Date,
): Promise<void> {
  const scope = { scorecardIds, entityIds };
  const stored = new Map(
    (await selectDeadlines(tx, tenantId, scope)).map((own) => [ruleKey(own), own]),
  );
  const isBroken = new Set(broken.map(ruleKey));
  const open = await selectOpenExceptions(tx, tenantId, scope);
  const isOver = (exception: (typeof open)[number]): boolean =>
    bases.get(`${exception.scorecardId}/${exception.rule}`) !== exception.basis ||
    (exception.state === 'waiting' && !isBroken.has(ruleKey(exception)));
  const approved = new Map(
    open
      .filter((exception) => exception.state === 'approved' && !isOver(exception))
      .map((exception) => [ruleKey(exception), exception.until]),
  );
  const next = broken.map(({ scorecardId, entityId, rule, ...own }) => {
    const key = ruleKey({ scorecardId, entityId, rule });
    const date = deadlineOf(stored.get(key), { ...own, until: approved.get(key) }, at);
    return { scorecardId, entityId, rule, ...date };
  });
  const isSame = (own: (typeof next)[number]): boolean => {
    const before = stored.get(ruleKey(own));
    return (
      before?.basis === own.basis &&
      before.dueAt.getTime() === own.dueAt.getTime() &&
      before.noticeAt?.getTime() === own.noticeAt?.getTime()
    );
  };
  await deleteDeadlines(
    tx,
    tenantId,
    [...stored.values()].filter((own) => !isBroken.has(ruleKey(own))),
  );
  await saveDeadlines(
    tx,
    tenantId,
    next.filter((own) => !isSame(own)),
  );
  await endExceptions(
    tx,
    tenantId,
    open.filter(isOver).map(({ id }) => id),
  );
}

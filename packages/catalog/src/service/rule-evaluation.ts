/**
 * What the loops that evaluate scorecards share: the results of the rules (013) and the deadlines (057).
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { calculationsOf, type ComputedProperty } from '../domain/computed-resolve.js';
import type { FilterBlueprint } from '../domain/filter.js';
import { basisOf, computedUsedBy, dependsOnTime } from '../domain/rule-result.js';
import {
  resolveScorecard,
  type ResolvedScorecard,
  type ScorecardDefinition,
} from '../domain/scorecard.js';
import { selectBlueprintRow } from '../persistence/blueprints-repository.js';
import { selectReadyCalculations } from '../persistence/calculations-repository.js';
import {
  type ChangedEntity,
  MAX_CAUSES,
  type ScorecardState,
  selectDefinitions,
} from '../persistence/rule-results-repository.js';
import type { Setter } from '../persistence/timers-repository.js';
import { loadFilterBlueprint } from './filter-blueprints.js';

/** What a loop knows of a scorecard before it reads it. */
export type StateToLoad = Pick<ScorecardState, 'id' | 'blueprint'>;

/** The part of a scorecard that a loop looks at. */
type Only = (definition: ScorecardDefinition) => ScorecardDefinition;

/** With what it takes to evaluate it. */
export interface Scorecard<State extends StateToLoad> {
  readonly state: State & { readonly basis: string };
  readonly definition: ScorecardDefinition;
  readonly blueprint: FilterBlueprint;
  readonly resolved: ResolvedScorecard;
  readonly isTimed: boolean;
  /** The properties that Tayzu works out and it uses. */
  readonly computed: readonly ComputedProperty[];
}

/** Those of one blueprint. */
export async function loadScorecards<State extends StateToLoad>(
  tx: NodePgDatabase,
  tenantId: string,
  states: readonly State[],
  at: Date,
  only: Only = (definition) => definition,
): Promise<readonly Scorecard<State>[]> {
  const row = await selectBlueprintRow(tx, tenantId, states[0]?.blueprint ?? '');
  // The snapshot has both.
  if (row === undefined) throw new Error('The blueprint of a scorecard is not there');
  const blueprint = await loadFilterBlueprint(tx, tenantId, row);
  const ids = states.map(({ id }) => id);
  const definitions = await selectDefinitions(tx, tenantId, ids);
  return states.flatMap((state) => {
    const whole = definitions.get(state.id);
    if (whole === undefined) return [];
    const definition = only(whole);
    const basis = basisOf(definition, blueprint);
    const resolved = resolveScorecard(definition, blueprint, at);
    const computed = computedUsedBy(definition, blueprint).flatMap((name) => {
      // The blueprint of a filter cannot name the type of a plan.
      const plan = blueprint.computed?.[name]?.plan as ComputedProperty | undefined;
      return plan ?? [];
    });
    const isTimed = dependsOnTime(definition, blueprint);
    return [{ state: { ...state, basis }, definition, blueprint, resolved, isTimed, computed }];
  });
}

/**
 * Of one blueprint, those with a pass to do, but not yet: a calculation that they use is not worked out for every
 * entity. Its values would arrive after the pass, and be told as changes (011 design D6).
 */
export async function findWaiting(
  tx: NodePgDatabase,
  tenantId: string,
  states: readonly StateToLoad[],
  at: Date,
  only?: Only,
): Promise<ReadonlySet<string>> {
  const waiting = new Set<string>();
  const scorecards = await loadScorecards(tx, tenantId, states, at, only);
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

export type Cause = Pick<ChangedEntity, 'causes' | 'by' | 'authors'>;

/** Those who set a timer that ended are a cause too. More authors than places: nobody knows. */
export function withSetters(
  cause: Cause | undefined,
  setters: readonly Setter[] = [],
): Cause | undefined {
  const others = setters.filter(({ author }) => cause?.by.includes(author) !== true);
  if (others.length === 0) return cause;
  const all = [...(cause?.causes ?? []), ...others.map(({ seq }) => seq)];
  all.sort((a, b) => Number(BigInt(a) - BigInt(b)));
  const by = [...(cause?.by ?? []), ...others.map(({ author }) => author)];
  const authors = (cause?.authors ?? 0) + others.length;
  return { causes: all.slice(-MAX_CAUSES), by, authors };
}

export const unique = (values: readonly string[]): string[] => [...new Set(values)];

export function groupBy<Item>(items: readonly Item[], keyOf: (item: Item) => string): Item[][] {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const key = keyOf(item);
    const own = groups.get(key);
    if (own === undefined) groups.set(key, [item]);
    else own.push(item);
  }
  return [...groups.values()];
}

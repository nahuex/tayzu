/** What a save takes away (061 design D5), and which scorecards could not be checked any more. */
import { asList, asObject, type Json } from '../workflow-graph/json.js';

import { type Definition, itemOf, itemsOf, type Kind, KINDS, valueAt } from './definition.js';

export interface Loss {
  readonly kind: Kind;
  readonly name: string;
  readonly why: 'deleted' | 'type' | 'target';
}

const TYPE = [['type'], ['format'], ['items', 'type']] as const;
/** What cannot change without another meaning. The type of the others comes from what they read. */
const MEANING: Record<Kind, readonly (readonly string[])[]> = {
  properties: TYPE,
  status: TYPE,
  calculations: TYPE,
  relations: [['target'], ['many']],
  aggregations: [['target']],
  mirrors: [],
};

export function lossesOf(before: Definition, after: Definition): readonly Loss[] {
  return KINDS.flatMap((kind) =>
    itemsOf(before, kind).flatMap(([name, item]): Loss[] => {
      const now = itemOf(after, kind, name);
      if (now === undefined) return [{ kind, name, why: 'deleted' }];
      // One that is not many can say it or not.
      const isSame = MEANING[kind].every(
        (path) => (valueAt(item, path) ?? false) === (valueAt(now, path) ?? false),
      );
      if (isSame) return [];
      return [{ kind, name, why: MEANING[kind] === TYPE ? 'type' : 'target' }];
    }),
  );
}

/** Every condition in it, also the ones of its groups. */
function conditionsIn(filter: unknown): readonly Json[] {
  const rule = asObject(filter);
  if (rule === undefined) return [];
  const rules = asList(rule['conditions']) ?? asList(rule['rules']);
  return rules === undefined ? [rule] : rules.flatMap(conditionsIn);
}

interface Scorecard {
  readonly filter?: unknown;
  readonly rules: readonly { readonly query: unknown }[];
}

export function usersOf<T extends Scorecard>(
  losses: readonly Loss[],
  scorecards: readonly T[],
): readonly T[] {
  const names = new Set(
    losses.map(({ kind, name }) => {
      if (kind === 'relations') return `relation ${name}`;
      return `property ${kind === 'status' ? 'status:' : ''}${name}`;
    }),
  );
  return scorecards.filter(({ filter, rules }) =>
    [filter, ...rules.map(({ query }) => query)]
      .flatMap(conditionsIn)
      .some(({ property, relation }) =>
        [`property ${String(property)}`, `relation ${String(relation)}`].some((name) =>
          names.has(name),
        ),
      ),
  );
}

/** The scorecard that a new one starts from (012 design D8). It asks only for what the blueprint has. */
import type { ApiClient } from '../api/client.js';

type Blueprint = Awaited<ReturnType<ApiClient['blueprints']['get']>>;

const LEVELS = [
  { title: 'Basic', color: 'paleBlue' },
  { title: 'Bronze', color: 'bronze' },
  { title: 'Silver', color: 'silver' },
  { title: 'Gold', color: 'gold' },
] as const;

function rule(level: string, identifier: string, title: string, property: string) {
  return {
    identifier,
    title,
    level,
    query: { combinator: 'and', conditions: [{ property, operator: 'isNotEmpty' }] },
  };
}

/** One rule that every blueprint accepts, for the first two that are not of the system. */
export function exampleGroupFor(blueprints: readonly { readonly identifier: string }[]) {
  const own = blueprints.filter(({ identifier }) => !identifier.startsWith('_'));
  return {
    identifier: 'readiness',
    title: 'Readiness',
    levels: LEVELS,
    blueprints: own.slice(0, 2).map(({ identifier }) => identifier),
    rules: [rule('Bronze', 'has-team', 'Has a team', '$team')],
  };
}

/** One rule for each of the first properties, each in its own level. */
export function exampleFor(blueprint: Blueprint) {
  const properties = Object.entries(blueprint.schema.properties);
  const rules = LEVELS.slice(1).flatMap(({ title: level }, index) => {
    const found = properties[index];
    if (found === undefined) return [];
    const [property, { title }] = found;
    return [rule(level, `has-${property}`, `Has ${title.en}`, property)];
  });
  return {
    identifier: 'production-readiness',
    title: 'Production readiness',
    levels: LEVELS,
    rules: rules.length > 0 ? rules : [rule('Bronze', 'has-title', 'Has a title', '$title')],
  };
}

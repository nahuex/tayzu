/** What the rules of a manual trigger look at (055 design D5). It only gives one yes or no. */
import { type CatalogContext, readEntityValues, teamsForAuthz } from '@tayzu/catalog/pipeline';

import type { UserInputs } from '../definition/inputs.js';
import {
  formPropertiesOf,
  matchesPolicy,
  type Policy,
  splitFormProperty,
} from '../definition/policy.js';
import type { PoolClient } from '../persistence/database.js';

export interface LaunchForm {
  readonly inputs: UserInputs | undefined;
  /** Already checked: the entities that they name exist. */
  readonly values: Readonly<Record<string, unknown>>;
}

/** It is not empty, and no other rule can be sure of it, so none matches. */
const NOT_ONE_TEAM = {};

/** What is left of an entity that a rule cannot tell from one that does not have it. */
async function readInside(
  client: PoolClient,
  { tenantId }: CatalogContext,
  { inputs, values }: LaunchForm,
  [name, inside]: readonly [name: string, inside: string],
): Promise<unknown> {
  const identifier = values[name];
  const reference = inputs?.properties[name]?.reference;
  if (reference?.type !== 'entity' || typeof identifier !== 'string') return undefined;
  if (inside === '$identifier') return identifier;
  const { blueprint } = reference;
  const entity = await readEntityValues(client, { tenantId, blueprint, identifier });
  if (inside === '$title') return entity?.title;
  if (inside === '$team') return entity?.team === null ? NOT_ONE_TEAM : entity?.team;
  return entity && Object.hasOwn(entity.properties, inside) ? entity.properties[inside] : undefined;
}

export async function isPolicyMet(
  client: PoolClient,
  ctx: CatalogContext,
  policy: Policy,
  form: LaunchForm,
): Promise<boolean> {
  const values: Record<string, unknown> = {};
  for (const property of formPropertiesOf(policy)) {
    const [name, inside] = splitFormProperty(property);
    values[property] =
      inside === undefined
        ? form.values[name]
        : await readInside(client, ctx, form, [name, inside]);
  }
  const { principal } = ctx;
  return matchesPolicy(policy, {
    form: values,
    user: { $identifier: principal?.userIdentifier },
    userTeams: { $identifier: teamsForAuthz(principal?.teams) },
  });
}

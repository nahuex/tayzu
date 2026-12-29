/**
 * The closed set of principal attribute keys sent to Cerbos (048 design D10,
 * "Cerbos attribute key inventory"). Every value is an identifier, never
 * tenant free text; a new key is a reviewed change to this constant.
 */
export const CERBOS_PRINCIPAL_ATTRIBUTE_KEYS = [
  'tenantId',
  'teams',
  'moderatedBlueprints',
] as const;

/**
 * The closed set of resource attribute keys sent to Cerbos (048 design D10,
 * "Cerbos attribute key inventory"): identifiers, roles and flags only.
 * `047` design D7 adds `visibility` and `viewOwnerId`, `006` design D6 the next four, and `055` design D2 and D5 the next
 * five. `057` design D5 adds the next two, and `014` design D3 the last four.
 */
export const CERBOS_RESOURCE_ATTRIBUTE_KEYS = [
  'tenantId',
  'blueprintId',
  'createdBy',
  'locked',
  'ownerTeam',
  'accountKind',
  'memberRole',
  'portRole',
  'moderatedBlueprints',
  'visibility',
  'viewOwnerId',
  'executeRoles',
  'executeTeams',
  'namedUser',
  'launchedByCaller',
  'policyMatched',
  'respondRoles',
  'respondTeams',
  'causedByCaller',
  'responderType',
  'isAsker',
  'deciderType',
  'isListed',
  'permittedRoles',
  'permittedTeams',
  'permitsOwner',
] as const;

/** The `ownerTeam` sent for an owner that nobody belongs to (053 design D6). It is also a valid team identifier. */
const NOBODY_TEAM = '_';

/**
 * The caller's teams as every Cerbos request sends them: without `_`, so that a
 * team of that name never matches the owner that nobody belongs to.
 */
export function teamsForAuthz(teams: readonly string[] | undefined): string[] {
  return (teams ?? []).filter((team) => team !== NOBODY_TEAM);
}

/**
 * Builds a Cerbos attribute map with `tenantId` as the first key. `tenantId`
 * is a plain attribute, never a Cerbos scope (D7). It is placed last in the
 * spread so `extra` can never override it.
 */
export function buildAttributes<T extends Record<string, unknown>>(
  tenantId: string,
  extra?: T,
): { tenantId: string } & Omit<T, 'tenantId'> {
  const attrs = Object.create(null) as Record<string, unknown>;
  attrs['tenantId'] = tenantId;
  if (extra) {
    for (const key of Object.keys(extra)) {
      if (key !== 'tenantId') attrs[key] = extra[key];
    }
  }
  return attrs as { tenantId: string } & Omit<T, 'tenantId'>;
}

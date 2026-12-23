import type { CerbosClient } from './client.js';
import { buildAttributes, teamsForAuthz } from './attributes.js';
import type { ResourceKind } from './resource-kinds.js';

/** The limit of the Cerbos server by default: a check with more resources is refused. */
export const MAX_RESOURCES_PER_CHECK = 50;

/** A Cerbos attribute value (JSON-like). */
export type RedactionAttribute =
  string | number | boolean | null | RedactionAttribute[] | { [key: string]: RedactionAttribute };

/** A candidate identifier plus the attributes Cerbos needs to decide `view`. */
export interface RedactionCandidate {
  readonly id: string;
  readonly attributes?: Readonly<Record<string, RedactionAttribute>>;
}

export interface RedactUnreadableInput {
  readonly authz: CerbosClient;
  readonly tenantId: string;
  readonly actor: { readonly id: string };
  readonly principal: {
    readonly roles: readonly string[];
    readonly teams: readonly string[];
    readonly moderatedBlueprints: readonly string[];
  };
  readonly kind: ResourceKind;
  readonly candidates: readonly RedactionCandidate[];
}

/** Readable identifiers (original order) and a count of the unreadable ones. */
export interface RedactionResult {
  readonly readable: string[];
  readonly notVisible: number;
}

/**
 * `CheckResources(view)` over the candidates, in batches (D12). Each candidate is
 * sent as its position, never its identifier (043 Q119: Cerbos's decision log
 * must not receive a `_user` email); decisions map back in process. Unreadable
 * identifiers are never named: they only contribute to `notVisible`. A
 * candidate missing from the Cerbos response counts as unreadable (fail closed).
 */
export async function redactUnreadable(input: RedactUnreadableInput): Promise<RedactionResult> {
  const principal = {
    id: input.actor.id,
    roles: [...input.principal.roles],
    attr: buildAttributes(input.tenantId, {
      teams: teamsForAuthz(input.principal.teams),
      moderatedBlueprints: [...input.principal.moderatedBlueprints],
    }),
  };
  const resources = input.candidates.map((candidate, position) => ({
    resource: {
      kind: input.kind,
      id: String(position),
      attr: buildAttributes<Record<string, RedactionAttribute>>(
        input.tenantId,
        candidate.attributes,
      ),
    },
    actions: ['view'],
  }));

  const allowed = new Set<string>();
  for (let start = 0; start < resources.length; start += MAX_RESOURCES_PER_CHECK) {
    const { results } = await input.authz.checkResources({
      principal,
      resources: resources.slice(start, start + MAX_RESOURCES_PER_CHECK),
    });
    for (const result of results) {
      if (result.isAllowed('view') === true) allowed.add(result.resource.id);
    }
  }
  const readable = input.candidates
    .filter((_candidate, position) => allowed.has(String(position)))
    .map((candidate) => candidate.id);
  return { readable, notVisible: input.candidates.length - readable.length };
}

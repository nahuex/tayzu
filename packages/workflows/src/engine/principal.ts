/** Who a run is when it writes in the catalog (006 design D7). */
import type { CatalogContext } from '@tayzu/catalog/pipeline';

import type { WorkflowDefinition } from '../definition/parse.js';

import type { Cause } from './cause.js';

type Actor = CatalogContext['actor'];

export interface WorkflowPrincipalInput {
  readonly tenantId: string;
  /** Its identifier. */
  readonly workflow: string;
  readonly runId: string;
  /** Of the version that runs. */
  readonly definition: WorkflowDefinition;
  /** Nobody, for an event or a schedule. */
  readonly launchedBy?: NonNullable<Actor['onBehalfOf']>;
  /** Who caused the run. */
  readonly cause?: Cause;
}

/**
 * No rule gives anything to the role `workflow`, so all it can do comes from moderating the
 * blueprints that its version names. Who launched it adds nothing.
 */
export function workflowPrincipal({
  tenantId,
  workflow,
  runId,
  definition,
  launchedBy,
  cause,
}: WorkflowPrincipalInput): CatalogContext {
  const blueprints = definition.nodes.flatMap(({ config }) =>
    config.type === 'UPSERT_ENTITY' ? [config.blueprintIdentifier] : [],
  );
  return {
    tenantId,
    actor: {
      type: 'workflow',
      id: `${workflow}:${runId}`,
      ...(launchedBy && { onBehalfOf: { type: launchedBy.type, id: launchedBy.id } }),
    },
    ...(cause && { cause: { by: cause.causedBy, unknown: cause.causeUnknown } }),
    principal: { roles: ['workflow'], teams: [], moderatedBlueprints: [...new Set(blueprints)] },
  };
}

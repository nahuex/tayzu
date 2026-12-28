/** The entity of a workflow in the catalog, for the search, the relations and the scorecards (006 design D2). */
import type { CreateBlueprintInput } from '@tayzu/catalog';
import {
  type CatalogContext,
  isCatalogError,
  OWNER_TEAM_RELATION,
  readBlueprintIdentifiers,
  type ReservedEntity,
  TEAM_BLUEPRINT_IDENTIFIER,
} from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';

import type { NodeType } from '../definition/nodes.js';
import type { WorkflowDefinition } from '../definition/parse.js';
import type { TriggerType } from '../persistence/workflows-repository.js';
import type { WorkflowServiceOptions } from './workflow-operation.js';

export const WORKFLOW_BLUEPRINT_IDENTIFIER = '_workflow';

const WORKFLOW_BLUEPRINT: CreateBlueprintInput = {
  identifier: WORKFLOW_BLUEPRINT_IDENTIFIER,
  title: { en: 'Workflow' },
  schema: {
    properties: {
      description: { type: 'string', title: { en: 'Description' }, maxLength: 2000 },
      triggers: {
        type: 'array',
        title: { en: 'Triggers' },
        items: { type: 'string', enum: ['manual', 'event', 'schedule', 'workflow', 'run'] },
        uniqueItems: true,
      },
    },
  },
  relations: {
    [OWNER_TEAM_RELATION]: {
      title: { en: 'Owner team' },
      target: TEAM_BLUEPRINT_IDENTIFIER,
      many: false,
      required: false,
    },
  },
};

const TRIGGER_TYPES: Readonly<Partial<Record<NodeType, TriggerType>>> = {
  SELF_SERVE_TRIGGER: 'manual',
  EVENT_TRIGGER: 'event',
  SCHEDULE_TRIGGER: 'schedule',
  WORKFLOW_TRIGGER: 'workflow',
  WORKFLOW_RUN_CONCLUDED_TRIGGER: 'run',
};

export function triggerTypesOf(nodes: readonly NodeType[]): TriggerType[] {
  const types = nodes.flatMap((type) => TRIGGER_TYPES[type] ?? []);
  return [...new Set(types)];
}

export function entityOf(definition: WorkflowDefinition): ReservedEntity {
  const { identifier, title, icon, description, ownerTeam } = definition;
  return {
    blueprint: WORKFLOW_BLUEPRINT_IDENTIFIER,
    identifier,
    title,
    ...(icon !== undefined && { icon }),
    properties: {
      ...(description !== undefined && { description }),
      triggers: triggerTypesOf(definition.nodes.map(({ config }) => config.type)),
    },
    relations: { ...(ownerTeam !== undefined && { [OWNER_TEAM_RELATION]: ownerTeam }) },
  };
}

/**
 * Creates the blueprint for the first workflow of a tenant. It has its own transaction, so call it
 * with none open.
 */
export async function ensureWorkflowBlueprint(
  { pool, blueprints }: Pick<WorkflowServiceOptions, 'pool' | 'blueprints'>,
  { tenantId }: CatalogContext,
): Promise<void> {
  const context = {
    tenantId,
    actor: { type: 'system', id: 'workflows' },
    principal: { roles: ['admin'] },
  } as const;
  const found = await withTenantTransaction(pool, context, (client) =>
    readBlueprintIdentifiers(client, tenantId, [WORKFLOW_BLUEPRINT_IDENTIFIER]),
  );
  if (found.size > 0) return;
  try {
    await blueprints.create(context, structuredClone(WORKFLOW_BLUEPRINT));
  } catch (error: unknown) {
    const isThere = isCatalogError(error) && error.code === 'CATALOG_ALREADY_EXISTS';
    if (!isThere) throw error;
  }
}

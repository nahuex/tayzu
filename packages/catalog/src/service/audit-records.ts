/**
 * How the configuration that belongs to a blueprint is named in the audit log (015 design D1, D2).
 * Its own operations use it, and so does the deletion of the blueprint, which takes it all.
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { AuditEventRecord } from '../persistence/audit-events.js';
import { selectPermissionsRow } from '../persistence/blueprint-permissions-repository.js';
import type { BlueprintRow } from '../persistence/blueprints-repository.js';
import { selectLayoutRow } from '../persistence/layouts-repository.js';
import { type SavedViewRow, selectSharedViewRows } from '../persistence/saved-views-repository.js';
import {
  type ScorecardRow,
  selectBlueprintScorecards,
} from '../persistence/scorecards-repository.js';

type Named = Pick<AuditEventRecord, 'kind' | 'id' | 'name' | 'blueprint'>;

export const layoutRecord = (blueprint: string): Named => ({
  kind: 'layout',
  id: blueprint,
  blueprint,
});

export const permissionsRecord = (blueprint: string): Named => ({
  kind: 'blueprint_permissions',
  id: blueprint,
  blueprint,
});

export const savedViewRecord = ({ id, name, blueprint_identifier }: SavedViewRow): Named => ({
  kind: 'saved_view',
  id,
  name,
  blueprint: blueprint_identifier,
});

export const savedViewContent = ({ name, config }: SavedViewRow): object => ({ name, config });

export const scorecardRecord = ({ identifier, definition, blueprint }: ScorecardRow): Named => ({
  kind: 'scorecard',
  id: identifier,
  name: definition.title,
  blueprint,
});

/** What goes with a blueprint that is deleted. Personal views are not in the log. */
export async function readAttached(
  tx: NodePgDatabase,
  tenantId: string,
  { id, identifier }: Pick<BlueprintRow, 'id' | 'identifier'>,
): Promise<Omit<AuditEventRecord, 'action'>[]> {
  const layout = await selectLayoutRow(tx, tenantId, id);
  const permissions = await selectPermissionsRow(tx, tenantId, id);
  const views = await selectSharedViewRows(tx, tenantId, id);
  const scorecards = await selectBlueprintScorecards(tx, tenantId, identifier);
  return [
    ...(layout ? [{ ...layoutRecord(identifier), before: layout.layout as object }] : []),
    ...(permissions
      ? [{ ...permissionsRecord(identifier), before: permissions.permissions as object }]
      : []),
    ...views.map((view) => ({ ...savedViewRecord(view), before: savedViewContent(view) })),
    ...scorecards.map((card) => ({ ...scorecardRecord(card), before: card.definition })),
  ];
}

/** Creates or updates an entity as the workflow (006 design D4, D7). */
import {
  BlueprintNotFoundError,
  type EntityToWrite,
  type EntityWriter,
  OWNER_TEAM_RELATION,
  writeEntity,
} from '@tayzu/catalog/pipeline';

import type { UpsertEntityConfig } from '../definition/nodes.js';
import type { Template } from '../definition/template.js';
import { expressionsIn, renderValue, type TemplateValue } from '../definition/values.js';
import { type NodeExecutor, NodeFailure } from '../engine/node-executor.js';
import { valuesOf } from '../engine/node-output.js';
import { workflowPrincipal } from '../engine/principal.js';

type Mapping = UpsertEntityConfig['mapping'];
type Relation = EntityToWrite['relations'][string];

const asValue = (template: Template): TemplateValue => ({ type: 'template', template });

/** One value for the whole mapping, so that jq is asked once. */
function shapeOf({ identifier, title, icon, team, properties, relations }: Mapping): TemplateValue {
  return {
    type: 'object',
    fields: {
      ...(identifier && { identifier: asValue(identifier) }),
      ...(title && { title: asValue(title) }),
      ...(icon && { icon: asValue(icon) }),
      ...(team && { team: asValue(team) }),
      properties: { type: 'object', fields: properties },
      relations: { type: 'object', fields: relations },
    },
  };
}

function invalid(field: string): NodeFailure {
  return new NodeFailure('entity_invalid', { field });
}

/** An expression that gives nothing leaves the field as it is. */
function readText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || typeof value === 'string') return value ?? undefined;
  if (typeof value === 'number') return String(value);
  throw invalid(field);
}

function readRelation(value: unknown, field: string): Relation {
  if (value === null || typeof value === 'string') return value;
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) return value;
  throw invalid(field);
}

export function createUpsertEntityExecutor({
  entities,
}: Pick<EntityWriter, 'entities'>): NodeExecutor<UpsertEntityConfig> {
  return {
    // The identifier is always the same one, and writing what is there already changes nothing.
    repeatable: true,
    async start({ config: { blueprintIdentifier: blueprint, mapping } }, context) {
      const shape = shapeOf(mapping);
      const values = valuesOf(await context.evaluate(expressionsIn(shape)));
      const { properties, relations, ...rendered } = renderValue(shape, values) as {
        readonly properties: Readonly<Record<string, unknown>>;
        readonly relations: Readonly<Record<string, unknown>>;
      } & Partial<Record<'identifier' | 'title' | 'icon' | 'team', unknown>>;

      const identifier = readText(rendered.identifier, 'identifier');
      // A name that came out empty is a mistake: another one would hide it.
      if (mapping.identifier !== undefined && identifier === undefined) throw invalid('identifier');
      const title = readText(rendered.title, 'title');
      const icon = readText(rendered.icon, 'icon');
      const team = rendered.team;
      const entity: EntityToWrite = {
        blueprint,
        identifier: identifier ?? context.nodeRunId,
        ...(title !== undefined && { title }),
        ...(icon !== undefined && { icon }),
        properties,
        relations: Object.fromEntries(
          Object.entries({
            ...relations,
            ...(team !== undefined && { [OWNER_TEAM_RELATION]: team }),
          }).map(([name, value]) => [name, readRelation(value, `relations.${name}`)]),
        ),
      };

      const { tenantId, id: runId, workflow, definition, launchedBy, cause } = context.run;
      const principal = workflowPrincipal({
        tenantId,
        workflow: workflow.identifier,
        runId,
        definition,
        cause,
        ...(launchedBy && { launchedBy }),
      });
      try {
        const result = await writeEntity({ entities, context: principal }, entity);
        if (result.outcome === 'failed') {
          const { code, field } = result.problem;
          throw new NodeFailure(code, field === undefined ? undefined : { field });
        }
        const written = { blueprint, identifier: entity.identifier, outcome: result.outcome };
        return { state: 'succeeded', output: written };
      } catch (error: unknown) {
        if (error instanceof BlueprintNotFoundError) throw new NodeFailure('blueprint_not_found');
        throw error;
      }
    },
  };
}

/** What the operations of the workflows share (006 design D6, D12). */
import { type BlueprintService, CatalogError } from '@tayzu/catalog';
import {
  type AuthorizationDeclaration,
  type CatalogContext,
  type DefineCatalogOperationOptions,
  invalidField,
  isAuthorizationError,
} from '@tayzu/catalog/pipeline';
import type { JqRunner } from '@tayzu/expressions';

import type { Permissions, SelfServeTriggerConfig, WorkflowNode } from '../definition/nodes.js';
import { parseDefinition } from '../definition/parse.js';
import type { Pool } from '../persistence/database.js';

export interface WorkflowServiceOptions {
  readonly pool: Pool;
  readonly authz: DefineCatalogOperationOptions<unknown, unknown>['authz'];
  readonly blueprints: BlueprintService;
  readonly jq: JqRunner;
  readonly now?: () => Date;
}

export interface WorkflowInput {
  readonly workflow: string;
}

export type Operation<Input, Output> = (rawContext: unknown, input: Input) => Promise<Output>;

type Attributes = NonNullable<AuthorizationDeclaration['attributes']>;

/** The resource id in Cerbos when there is none. */
const NONE = '_';

export function workflowCheck(
  action: 'list' | 'view' | 'create' | 'update' | 'delete' | 'execute',
  workflow: string = NONE,
  attributes?: Attributes,
): AuthorizationDeclaration {
  return { kind: 'workflow', action, resourceId: workflow, ...(attributes && { attributes }) };
}

export function runCheck(
  action: 'list' | 'view',
  run: string = NONE,
  attributes?: Attributes,
): AuthorizationDeclaration {
  return { kind: 'workflow_run', action, resourceId: run, ...(attributes && { attributes }) };
}

/** The email of the caller stays here: Cerbos only gets whether they are named (design D6). */
export function launchAttributes(
  { principal }: CatalogContext,
  { roles, teams, users }: Permissions,
): Attributes {
  const caller = principal?.userIdentifier?.toLowerCase();
  return {
    executeRoles: roles,
    executeTeams: teams,
    namedUser: users.some((user) => user.toLowerCase() === caller),
  };
}

export type ManualTrigger = WorkflowNode<SelfServeTriggerConfig>;

/** `definition` is a stored one. */
export function manualTriggersOf(definition: unknown): readonly ManualTrigger[] {
  return parseDefinition(definition).nodes.filter(
    (node): node is ManualTrigger => node.config.type === 'SELF_SERVE_TRIGGER',
  );
}

export function workflowNotFound(): CatalogError {
  return new CatalogError('CATALOG_NOT_FOUND', 'Workflow does not exist');
}

export function runNotFound(): CatalogError {
  return new CatalogError('CATALOG_NOT_FOUND', 'Workflow run does not exist');
}

/** For `mapError`: what the caller may not do looks as if it did not exist. */
export function deniedAs(notFound: () => CatalogError): (error: unknown) => unknown {
  return (error) => (isAuthorizationError(error) ? notFound() : error);
}

export function readName(value: unknown, path: string): string {
  if (typeof value !== 'string') invalidField(path, 'Must be a text');
  return value;
}

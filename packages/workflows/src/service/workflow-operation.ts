/** What the operations of the workflows share (006 design D6, D12). */
import { type BlueprintService, CatalogError } from '@tayzu/catalog';
import {
  type AuthorizationDeclaration,
  type CatalogContext,
  type DefineCatalogOperationOptions,
  invalidField,
  isAuthorizationError,
  parseObject,
} from '@tayzu/catalog/pipeline';
import type { JqRunner } from '@tayzu/expressions';

import type { Permissions, SelfServeTriggerConfig, WorkflowNode } from '../definition/nodes.js';
import { parseDefinition } from '../definition/parse.js';
import type { Pool, PoolClient } from '../persistence/database.js';
import { wasLaunchedBy } from '../persistence/runs-repository.js';
import type { FormLimits } from './form-budget.js';
import type { FormRunners } from './form-runners.js';
import type { Names } from './workflow-output.js';

/** Of the members of the tenant of `ctx`, by id. Only the host knows them. */
export type ReadNames = (ctx: CatalogContext, ids: readonly string[]) => Promise<Names>;

export const readNoNames: ReadNames = () => Promise.resolve(new Map());

export interface WorkflowServiceOptions {
  readonly readNames?: ReadNames;
  readonly pool: Pool;
  readonly authz: DefineCatalogOperationOptions<unknown, unknown>['authz'];
  readonly blueprints: BlueprintService;
  /** Only compiles. */
  readonly jq: JqRunner;
  /** Those that work out a form. */
  readonly forms: FormRunners;
  readonly formLimits?: FormLimits;
  readonly now?: () => Date;
}

export interface WorkflowInput {
  readonly workflow: string;
}

export type Operation<Input, Output> = (rawContext: unknown, input: Input) => Promise<Output>;

export type Attributes = NonNullable<AuthorizationDeclaration['attributes']>;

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
  action: 'list' | 'view' | 'cancel' | 'retry',
  run: string = NONE,
  attributes?: Attributes,
): AuthorizationDeclaration {
  return { kind: 'workflow_run', action, resourceId: run, ...(attributes && { attributes }) };
}

/** Whether the caller is one of `users`. Their email stays here (design D6). */
export function isNamed({ principal }: CatalogContext, users: readonly string[]): boolean {
  const caller = principal?.userIdentifier?.toLowerCase();
  return users.some((user) => user.toLowerCase() === caller);
}

/** Its policy counts as met until the inputs say something else (055 design D5). */
export function launchAttributes(
  ctx: CatalogContext,
  { roles, teams, users }: Permissions,
): Attributes {
  return {
    executeRoles: roles,
    executeTeams: teams,
    namedUser: isNamed(ctx, users),
    policyMatched: true,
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

export interface RunInput {
  readonly run: string;
}

export function parseRun(input: unknown): void {
  readName(parseObject(input, '', ['run']).run, '/run');
}

/** For Cerbos, of one run. */
export async function runAttributes({
  ctx: { tenantId, actor },
  client,
  input,
}: {
  readonly ctx: CatalogContext;
  readonly client: PoolClient;
  readonly input: RunInput;
}): Promise<Attributes | undefined> {
  const launchedByCaller = await wasLaunchedBy(client, tenantId, input.run, actor);
  return launchedByCaller === undefined ? undefined : { launchedByCaller };
}

export function readName(value: unknown, path: string): string {
  if (typeof value !== 'string') invalidField(path, 'Must be a text');
  return value;
}

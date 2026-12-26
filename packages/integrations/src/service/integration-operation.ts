/** What the operations of the integrations share (004 design D9). */
import type { BlueprintService } from '@tayzu/catalog';
import {
  type AuthorizationDeclaration,
  type DefineCatalogOperationOptions,
  UUID_PATTERN,
} from '@tayzu/catalog/pipeline';

import type { GithubConnection } from '../adapters/github/connection.js';
import type { SourceDefaults } from '../adapters/types.js';
import type { Evaluator } from '../mapping/evaluator.js';
import type { Pool } from '../queue/database.js';
import { integrationNotFound } from './integration-output.js';

export interface GithubSource {
  readonly objectKinds: readonly string[];
  readonly defaults: SourceDefaults;
  /** `null` without the variables of the App: GitHub is not available, and the rest works. */
  readonly connection: GithubConnection | null;
}

export interface IntegrationServiceOptions {
  readonly pool: Pool;
  readonly authz: DefineCatalogOperationOptions<unknown, unknown>['authz'];
  readonly blueprints: BlueprintService;
  readonly evaluator: Evaluator;
  /** From `deriveStateKey`. */
  readonly stateKey: Uint8Array;
  readonly sources: { readonly github: GithubSource };
  readonly now?: () => Date;
}

export interface IntegrationInput {
  readonly integration: string;
}

/** The resource id in Cerbos of an operation on no stored integration. */
const NO_INTEGRATION_ID = '_';

/** The pipeline replaces an id that is not a UUID before it asks Cerbos. */
export function integrationCheck(
  action: 'list' | 'view' | 'create' | 'update' | 'sync' | 'delete',
  integration: string = NO_INTEGRATION_ID,
): AuthorizationDeclaration {
  return { kind: 'integration', action, resourceId: integration };
}

/** Call it once it is authorized: an id that is not a UUID is one that does not exist. */
export function integrationIdOf({ integration }: { readonly integration: unknown }): string {
  if (typeof integration !== 'string' || !UUID_PATTERN.test(integration)) {
    throw integrationNotFound();
  }
  return integration;
}

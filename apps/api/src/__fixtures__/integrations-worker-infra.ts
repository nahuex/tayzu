/**
 * The static reading of the integrations worker's infrastructure (004 task 9.3; design D1, D2, D7,
 * D11), for the `infra-*.test.ts` files.
 *
 * - The worker is the app `tayzu-integrations-worker` of `infra/workloads.json` and of the
 *   `containers` module, with the identity `integrations-worker`.
 * - `github_app_enabled` is the one switch of an environment, in its variables file. While it is
 *   off there is no worker, and neither the API nor the IaC names the secrets of GitHub, which may
 *   not exist in Key Vault yet: a reference to a missing one would stop a revision.
 * - The manifest lists what a workload receives with the switch on, so its shape and its checks
 *   (`scripts/ci/workloads-check.ts`) do not change; the modules leave out the `GITHUB_*` entries
 *   while it is off.
 */
import { join } from 'node:path';

import { INFRA_DIR } from './checkov-runner.js';
import { instancesOf } from './email-infra.js';
import {
  attribute,
  childBlocks,
  evaluate,
  forEachInstances,
  loadModule,
  resourcesOf,
  type HclBlock,
  type HclModule,
  type HclValue,
} from './hcl-eval.js';

export const WORKER_APP = 'tayzu-integrations-worker';
export const WORKER_IDENTITY = 'integrations-worker';
export const API_APP = 'tayzu-api';
export const SECRETS_SWITCH = 'workload_secrets_ready';
export const GITHUB_SWITCH = 'github_app_enabled';

/** Exactly these, by variable: D11 gives the worker the id of the App and its private key only. */
export const WORKER_SECRETS: Readonly<Record<string, string>> = {
  DATABASE_URL: 'database-url',
  INTEGRATIONS_DATABASE_URL: 'integrations-database-url',
  GITHUB_APP_PRIVATE_KEY: 'github-app-private-key',
};

/** The API's: `parseGithubConfig` asks for four variables, two of them secret, and refuses the key. */
export const API_GITHUB_SECRETS: Readonly<Record<string, string>> = {
  GITHUB_APP_CLIENT_SECRET: 'github-app-client-secret',
  GITHUB_APP_WEBHOOK_SECRET: 'github-app-webhook-secret',
};

/** The plain variables of the API, each from the root variable of its placeholder. */
export const API_GITHUB_PLAIN_VARIABLES: Readonly<Record<string, string>> = {
  GITHUB_APP_SLUG: 'github_app_slug',
  GITHUB_APP_CLIENT_ID: 'github_app_client_id',
};

/** Those of the App: the API's, and the id, which is of the worker only (Q13). */
export const GITHUB_PLAIN_VARIABLES: Readonly<Record<string, string>> = {
  GITHUB_APP_ID: 'github_app_id',
  ...API_GITHUB_PLAIN_VARIABLES,
};

/** The Key Vault secrets that exist only in an environment with the App. */
export const GITHUB_VAULT_SECRETS: readonly string[] = [
  ...new Set([
    ...Object.values(API_GITHUB_SECRETS),
    WORKER_SECRETS['INTEGRATIONS_DATABASE_URL'] ?? '',
    WORKER_SECRETS['GITHUB_APP_PRIVATE_KEY'] ?? '',
  ]),
].sort();

/** The two switches of a deployment. */
export function switches(secretsReady: boolean, github: boolean): Record<string, HclValue> {
  return { [SECRETS_SWITCH]: secretsReady, [GITHUB_SWITCH]: github };
}

export function containersModule(): HclModule {
  return loadModule(join(INFRA_DIR, 'modules', 'containers'));
}

/** The one container app of the module with this literal name; throws when there is not one. */
export function appBlock(module: HclModule, name: string): HclBlock {
  const found = resourcesOf(module, 'azurerm_container_app').filter(
    (block) => attribute(block.body, 'name')?.source === `"${name}"`,
  );
  const [only] = found;
  if (only === undefined || found.length !== 1) {
    throw new Error(`${String(found.length)} azurerm_container_app named "${name}", not one`);
  }
  return only;
}

/** How many instances of an app a deployment with these switches has. */
export function instanceCount(
  module: HclModule,
  app: HclBlock,
  variables: Readonly<Record<string, HclValue>>,
): number {
  return instancesOf(app, module, variables).length;
}

/** The value of `name` in each item of the dynamic blocks `type` of `body`. */
function dynamicValues(
  module: HclModule,
  parent: HclBlock,
  type: string,
  name: string,
  variables: Readonly<Record<string, HclValue>>,
): string[] {
  return childBlocks(parent.body, 'dynamic', type).flatMap((dynamic) => {
    const collection = attribute(dynamic.body, 'for_each');
    const value = attribute(childBlocks(dynamic.body, 'content')[0]?.body ?? parent.body, name);
    if (collection === undefined || value === undefined) {
      throw new Error(`a dynamic "${type}" has no for_each or no ${name}`);
    }
    const items = evaluate(collection.expression, { module, variables });
    const entries: [HclValue, HclValue][] = Array.isArray(items)
      ? items.map((item, index) => [index, item])
      : forEachInstances(items);
    return entries.map(([key, item]) => {
      const bindings = new Map<string, HclValue>([
        [
          type,
          new Map<string, HclValue>([
            ['key', key],
            ['value', item],
          ]),
        ],
      ]);
      const found = evaluate(value.expression, { module, variables, bindings });
      if (typeof found !== 'string') throw new Error(`${name} of a "${type}" is not a string`);
      return found;
    });
  });
}

/** The containers of an app, in order. */
export function containersOf(app: HclBlock): HclBlock[] {
  return childBlocks(app.body, 'template').flatMap((template) =>
    childBlocks(template.body, 'container'),
  );
}

export function containerOf(app: HclBlock, name: string): HclBlock {
  const found = containersOf(app).find(
    (container) => attribute(container.body, 'name')?.source === `"${name}"`,
  );
  if (found === undefined) throw new Error(`no container named "${name}"`);
  return found;
}

/** What an app references in Key Vault and the variables of one of its containers, sorted. */
export function receivedBy(
  module: HclModule,
  app: HclBlock,
  container: string,
  variables: Readonly<Record<string, HclValue>>,
): { readonly vaultSecrets: string[]; readonly variables: string[] } {
  return {
    vaultSecrets: dynamicValues(module, app, 'secret', 'name', variables).sort(),
    variables: dynamicValues(module, containerOf(app, container), 'env', 'name', variables).sort(),
  };
}

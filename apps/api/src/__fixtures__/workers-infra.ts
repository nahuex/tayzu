/**
 * The static reading of the infrastructure of the two workers (004 task 9.3, design D1, D2, D7, D11;
 * 006 task 10.4, design D1, D4), for the `infra-*.test.ts` files.
 *
 * - A worker is an app of `infra/workloads.json` and of the `containers` module, of the image of the
 *   API, with an identity of its own, whose name is also the one of its container.
 * - `github_app_enabled` is the one switch of an environment, in its variables file. While it is
 *   off there is no integrations worker, and neither the API nor the IaC names the secrets of
 *   GitHub, which may not exist in Key Vault yet: a reference to a missing one would stop a revision.
 *   The workflows worker does not depend on it: it is in every environment.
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

export const API_APP = 'tayzu-api';
export const SECRETS_SWITCH = 'workload_secrets_ready';
export const GITHUB_SWITCH = 'github_app_enabled';

export interface WorkerInfra {
  /** The app, and its `service.name`. */
  readonly app: string;
  /** The workload identity, and the container. */
  readonly identity: string;
  /** The label of its `azurerm_container_app`. */
  readonly label: string;
  /** Its script of `apps/api/package.json`, and the one file that it runs. */
  readonly script: string;
  readonly file: string;
  /** Exactly its secrets: each variable, and its secret in Key Vault. */
  readonly secrets: Readonly<Record<string, string>>;
  /** Exactly its plain variables, besides `NODE_ENV` and those of every workload. */
  readonly plainVariables: readonly string[];
  /** Whether it exists only in an environment with the App of GitHub. */
  readonly needsGithub: boolean;
}

/** 004 D11: the worker has the id of the App and its private key only. */
export const INTEGRATIONS_WORKER = {
  app: 'tayzu-integrations-worker',
  identity: 'integrations-worker',
  label: 'integrations_worker',
  script: 'start:integrations-worker',
  file: 'src/integrations-worker.ts',
  secrets: {
    DATABASE_URL: 'database-url',
    INTEGRATIONS_DATABASE_URL: 'integrations-database-url',
    GITHUB_APP_PRIVATE_KEY: 'github-app-private-key',
  },
  plainVariables: ['CERBOS_ADDRESS', 'GITHUB_APP_ID', 'PORT'],
  needsGithub: true,
} as const satisfies WorkerInfra;

/** 006 D1, D10, D11: only it has the private key of the secrets, and it has nothing of GitHub. */
export const WORKFLOWS_WORKER = {
  app: 'tayzu-workflows-worker',
  identity: 'workflows-worker',
  label: 'workflows_worker',
  script: 'start:workflows-worker',
  file: 'src/workflows-worker.ts',
  secrets: {
    DATABASE_URL: 'database-url',
    WORKFLOWS_DATABASE_URL: 'workflows-database-url',
    WORKFLOW_SECRETS_PRIVATE_KEY: 'workflow-secrets-private-key',
    WORKFLOW_CALLBACK_KEY: 'workflow-callback-key',
  },
  plainVariables: ['CERBOS_ADDRESS', 'PORT', 'WORKFLOW_CALLBACK_BASE_URL'],
  needsGithub: false,
} as const satisfies WorkerInfra;

export const WORKERS: readonly WorkerInfra[] = [INTEGRATIONS_WORKER, WORKFLOWS_WORKER];

/** The API's of the workflows: it locks a secret and cannot open it, and it checks a token. */
export const API_WORKFLOW_SECRETS: Readonly<Record<string, string>> = {
  WORKFLOW_SECRETS_PUBLIC_KEY: 'workflow-secrets-public-key',
  WORKFLOW_CALLBACK_KEY: 'workflow-callback-key',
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

/** Those of the App: the API's, and the id, which is of the integrations worker only (Q13). */
export const GITHUB_PLAIN_VARIABLES: Readonly<Record<string, string>> = {
  GITHUB_APP_ID: 'github_app_id',
  ...API_GITHUB_PLAIN_VARIABLES,
};

/** The Key Vault secrets that exist only in an environment with the App. */
export const GITHUB_VAULT_SECRETS: readonly string[] = [
  ...new Set([
    ...Object.values(API_GITHUB_SECRETS),
    INTEGRATIONS_WORKER.secrets.INTEGRATIONS_DATABASE_URL,
    INTEGRATIONS_WORKER.secrets.GITHUB_APP_PRIVATE_KEY,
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

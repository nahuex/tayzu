/**
 * What `createApp` mounts of `@tayzu/integrations` (004 design D9): its router, with GitHub when the
 * environment has the App. Without it, GitHub is not available and the rest works.
 */
import { createBlueprintService } from '@tayzu/catalog';
import {
  createEvaluator,
  createGithubConnection,
  createIntegrationRouter,
  createIntegrationService,
  deriveStateKey,
  GITHUB_DEFAULTS,
  GITHUB_OBJECT_KINDS,
  type GithubConnectionOptions,
  type IntegrationServiceOptions,
} from '@tayzu/integrations';

import type { GithubWebhookRateLimits } from './github-webhook-route.js';

export interface GithubOptions extends Pick<GithubConnectionOptions, 'config' | 'baseUrls'> {
  /** By default 3,000 a minute for an address and 300 for an installation (design D6). */
  readonly webhookRateLimits?: GithubWebhookRateLimits;
}

export interface IntegrationsHostOptions extends Pick<IntegrationServiceOptions, 'pool' | 'authz'> {
  /** The current secret of the sessions: the `state` of a connection has a key derived from it. */
  readonly sessionSecret: string;
  readonly github: GithubOptions | undefined;
}

export function createIntegrationsHost({
  pool,
  authz,
  sessionSecret,
  github,
}: IntegrationsHostOptions) {
  const evaluator = createEvaluator();
  const integrations = createIntegrationService({
    pool,
    authz,
    evaluator,
    blueprints: createBlueprintService({ pool, authz }),
    stateKey: deriveStateKey(sessionSecret),
    sources: {
      github: {
        objectKinds: GITHUB_OBJECT_KINDS,
        defaults: GITHUB_DEFAULTS,
        connection: github === undefined ? null : createGithubConnection(github),
      },
    },
  });
  return {
    router: createIntegrationRouter({ integrations }),
    /** Ends the thread that checks a mapping. */
    close: () => evaluator.close(),
  };
}

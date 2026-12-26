/**
 * The oRPC router of the integrations (004 design D9). It gives each call to the service with the raw
 * context of the host, which only the pipeline of the catalog reads and checks.
 */
import { implement } from '@orpc/server';
import { withApiErrors } from '@tayzu/catalog/pipeline';

import type { IntegrationService } from '../service/integrations.js';
import { integrationsContract } from './contract-definition.js';

export interface IntegrationRouterServices {
  readonly integrations: IntegrationService;
}

export function createIntegrationRouter({ integrations: service }: IntegrationRouterServices) {
  const os = implement(integrationsContract).$context<Record<string, unknown>>().integrations;

  return {
    integrations: {
      list: os.list.handler(({ context, input }) =>
        withApiErrors(() => service.list(context, input)),
      ),
      get: os.get.handler(({ context, input }) => withApiErrors(() => service.get(context, input))),
      startConnection: os.startConnection.handler(({ context, input }) =>
        withApiErrors(() => service.startConnection(context, input)),
      ),
      finishConnection: os.finishConnection.handler(({ context, input }) =>
        withApiErrors(() => service.finishConnection(context, input)),
      ),
      updateMapping: os.updateMapping.handler(({ context, input }) =>
        withApiErrors(() => service.updateMapping(context, input)),
      ),
      sync: os.sync.handler(({ context, input }) =>
        withApiErrors(() => service.sync(context, input)),
      ),
      acceptDeletions: os.acceptDeletions.handler(({ context, input }) =>
        withApiErrors(() => service.acceptDeletions(context, input)),
      ),
      listRuns: os.listRuns.handler(({ context, input }) =>
        withApiErrors(() => service.listRuns(context, input)),
      ),
      disconnect: os.disconnect.handler(({ context, input }) =>
        withApiErrors(() => service.disconnect(context, input)),
      ),
    },
  };
}

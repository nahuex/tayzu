/** The pages of `/settings/integrations` (004 design D12), in one chunk. */
import { administratorPage } from './administrator-page.js';

const load = () => import('./integrations-pages.js');

export const IntegrationsPage = administratorPage(async () => (await load()).IntegrationsPage);
export const IntegrationPage = administratorPage(async () => (await load()).IntegrationPage);
export const IntegrationConnectedPage = administratorPage(
  async () => (await load()).IntegrationConnectedPage,
);

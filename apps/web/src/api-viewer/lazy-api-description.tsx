import { lazyPage } from '../settings/lazy-page.js';

/** In a chunk of its own: few entities have the description of an API. */
export const ApiDescriptionView = lazyPage<{ readonly source: string | object }>(
  async () => (await import('./api-description.js')).ApiDescriptionView,
);

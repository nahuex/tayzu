/** The tab "History" of an entity (015 design D6), in its own chunk. */
import { lazyPage } from '../settings/lazy-page.js';

export const EntityHistory = lazyPage<{ readonly blueprint: string; readonly entity: string }>(
  async () => (await import('./entity-history.js')).EntityHistory,
);

/** `/settings/audit-log` (015 design D6), in its own chunk. */
import { administratorPage } from './administrator-page.js';

export const AuditLogPage = administratorPage(
  async () => (await import('./audit-log-page.js')).AuditLogPage,
);

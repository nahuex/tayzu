/** `/settings/teams` and `/settings/teams/$team` (053 design D7), in one chunk. */
import { administratorPage } from './administrator-page.js';

const load = () => import('./teams-pages.js');

export const TeamsPage = administratorPage(async () => (await load()).TeamsPage);
export const TeamPage = administratorPage(async () => (await load()).TeamPage);

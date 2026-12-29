/** The pages of the definitions of the blueprints (061 design D1), in one chunk. */
import { administratorPage } from '../settings/administrator-page.js';

const load = () => import('./blueprints-pages.js');

export const BlueprintsPage = administratorPage(async () => (await load()).BlueprintsPage);
export const BlueprintPage = administratorPage(async () => (await load()).BlueprintPage);
export const NewBlueprintPage = administratorPage(async () => (await load()).NewBlueprintPage);

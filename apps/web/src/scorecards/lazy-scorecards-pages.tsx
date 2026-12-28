/** The pages of the scorecards (012 design D8), in one chunk. */
import { lazyPage } from '../settings/lazy-page.js';

const load = () => import('./scorecards-pages.js');

export const ScorecardsPage = lazyPage(async () => (await load()).ScorecardsPage);
export const ScorecardPage = lazyPage(async () => (await load()).ScorecardPage);
export const NewScorecardPage = lazyPage(async () => (await load()).NewScorecardPage);
export const GroupPage = lazyPage(async () => (await load()).GroupPage);
export const NewGroupPage = lazyPage(async () => (await load()).NewGroupPage);

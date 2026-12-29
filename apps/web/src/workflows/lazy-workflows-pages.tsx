/** The pages of the workflows (006 design D14), in one chunk. */
import { administratorPage } from '../settings/administrator-page.js';
import { lazyPage } from '../settings/lazy-page.js';

import type { Choice } from './input-values.js';

const load = () => import('./workflows-pages.js');

/** A tab of the page of an entity. */
export const EntityRuns = lazyPage(async () => (await load()).EntityRuns);
/** Next to the title of an entity, and of a table. */
export const EntityActions = lazyPage<{ readonly blueprint: string; readonly entity: Choice }>(
  async () => (await load()).EntityActions,
);
export const CreateActions = lazyPage<{ readonly blueprint: string }>(
  async () => (await load()).CreateActions,
);
export const WorkflowsPage = lazyPage(async () => (await load()).WorkflowsPage);
export const WorkflowPage = lazyPage(async () => (await load()).WorkflowPage);
export const WorkflowRunPage = lazyPage(async () => (await load()).WorkflowRunPage);
export const NewWorkflowPage = administratorPage(async () => (await load()).NewWorkflowPage);
export const WorkflowSecretsPage = administratorPage(
  async () => (await load()).WorkflowSecretsPage,
);

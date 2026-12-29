/** What the tests of the forms of a workflow (010 tasks 5.1 to 5.5) do on a page. */
import { act, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { expect } from 'vitest';

import { main } from './integrations-ui.js';
import {
  NEW_RUN_PATH,
  ROUTES,
  inputFixture,
  type InputFixture,
  type createWorkflowsServer,
} from './workflows-server.js';

type Server = ReturnType<typeof createWorkflowsServer>;

export const ENVIRONMENT = inputFixture('environment', 'Environment', {
  definition: { enum: ['test', 'production'] },
});
export const REASON = inputFixture('reason', 'Reason');
export const NOTE = inputFixture('note', 'Note');
export const required = (input: InputFixture): InputFixture => ({ ...input, required: true });

/** What a launch says when it is dangerous. */
export const DANGER = 'It is marked as dangerous. It starts now, with your name.';

export const textBox = (name: string): HTMLElement => main().getByRole('textbox', { name });

/** Longer than what a form waits for before it asks, so what had to happen did. */
export const pause = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 450)));

export const launches = (server: Server) => server.sentTo(ROUTES.run);

/** What the form was asked with, each time. */
export const asked = (server: Server): readonly unknown[] =>
  server.sentTo(ROUTES.getForm).map((body) => body?.['inputs'] ?? {});

/** The inputs of the only launch, once the page is the one of its run. */
export async function launched(
  server: Server,
  history: { readonly location: { readonly pathname: string } },
): Promise<unknown> {
  await waitFor(() => {
    expect(history.location.pathname).toBe(NEW_RUN_PATH);
  });
  const [sent, ...more] = launches(server);
  expect(more).toEqual([]);
  return sent?.['inputs'];
}

/** The dialog that asks before something dangerous starts. */
export async function findDanger() {
  const dialog = (await screen.findByText(DANGER)).closest<HTMLElement>('[role="dialog"]');
  if (dialog === null) throw new Error('The warning is in no dialog');
  return within(dialog);
}

/** The button that opens the list of `title`. One that clears it can name it too. */
export const openerOf = (title: string, within_ = main()): HTMLElement =>
  within_.getByRole('button', {
    name: (name) => name.includes(title) && !name.startsWith('Clear'),
  });

/** Chooses the option `title` in the dialog that is open. */
export async function chooseOption(user: UserEvent, title: string): Promise<void> {
  await user.click(await screen.findByRole('option', { name: new RegExp(title) }));
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
}

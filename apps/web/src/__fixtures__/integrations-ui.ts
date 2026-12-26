/** What the tests of the integrations pages (004 tasks 10.1 to 10.5) do on a page. */
import { act, screen, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { vi } from 'vitest';

import { localeText } from './customization-server.js';
import { VALID_CODE } from './teams-server.js';

type Values = Readonly<Record<string, string>>;

/** A text of `common.json`, below `integrations`. */
export const en = (key: string, values?: Values): string =>
  localeText('en', 'common', `integrations.${key}`, values);
export const es = (key: string, values?: Values): string =>
  localeText('es', 'common', `integrations.${key}`, values);

export const main = () => within(screen.getByRole('main'));
export const button = (name: string): HTMLElement => main().getByRole('button', { name });
export const findButton = (name: string): Promise<HTMLElement> =>
  main().findByRole('button', { name });

const stepUpText = (key: string): string => localeText('en', 'auth', `stepUp.${key}`);
const findStepUp = () => screen.findByRole('dialog', { name: stepUpText('title') });

export async function verify(user: UserEvent): Promise<void> {
  const dialog = await findStepUp();
  await user.type(await within(dialog).findByLabelText(stepUpText('code')), VALID_CODE);
  await user.click(within(dialog).getByRole('button', { name: stepUpText('verify') }));
}

export async function cancelVerification(user: UserEvent): Promise<void> {
  const dialog = await findStepUp();
  await user.click(within(dialog).getByRole('button', { name: stepUpText('cancel') }));
}

const realSetTimeout = globalThis.setTimeout;

/**
 * From now on only `pass` moves the time. `vi.useRealTimers()` ends it. Call it after the first
 * render, because i18next needs the real time to start.
 */
export function stopTime(): void {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
}

/** Lets what waits for the network go on. The time does not move. */
async function turn(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => realSetTimeout(resolve, 0));
    await vi.advanceTimersByTimeAsync(0);
  });
}

/**
 * Moves the time second by second, with the answers of each one. What a page does with an answer
 * can need a millisecond more, so a test waits a second more than the page.
 */
export async function pass(seconds: number): Promise<void> {
  for (let second = 0; second < seconds; second += 1) {
    await act(() => vi.advanceTimersByTimeAsync(1000));
    for (let count = 0; count < 5; count += 1) await turn();
  }
}

/** `waitFor` with the time stopped. */
export async function eventually<Result>(check: () => Result): Promise<Result> {
  for (let count = 0; count < 1000; count += 1) {
    try {
      return check();
    } catch {
      await turn();
    }
  }
  return check();
}

/**
 * The page of another site in its tab (060 task 4.4, design D5; spec catalog-ui-core, "Pages inside
 * of an entity"). The sites are the `embedHosts` of `GET /v1/me`.
 *
 * Left open: which of the two reasons an address has when both are true.
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubBrowser } from '../__fixtures__/catalog-app.js';
import { ENTITY_PATH, findPanel, openAt, tabPath } from '../__fixtures__/entity-values.js';
import { SAFE_LINK_REL, SAFE_LINK_TARGET } from '../lib/safe-link.js';

const properties = {
  guide: {
    type: 'string',
    format: 'url',
    spec: 'embedded-url',
    title: { en: 'Guide', es: 'Guía' },
  },
};
const ADDRESS_REASON = 'Only https addresses with no port and no user name can be shown here.';
const siteReason = (host: string): string =>
  `This installation does not show pages of ${host} inside of Tayzu.`;
const NOTE = 'If it stays empty, the site does not let others show it: open it with the link.';

const given = (guide: string, embedHosts: readonly string[] | undefined = ['good.example']) => ({
  properties,
  values: { guide },
  embedHosts,
});

async function openGuide(...args: Parameters<typeof given>): Promise<HTMLElement> {
  await openAt(tabPath('page:guide'), given(...args));
  return findPanel('Guide');
}

const frameIn = (root: HTMLElement): HTMLIFrameElement | null => root.querySelector('iframe');

/** The only link, which is safe and says `host` where nothing before it can hide it. */
function expectLink(panel: HTMLElement, host: string): HTMLAnchorElement {
  const link = within(panel).getByRole<HTMLAnchorElement>('link');
  expect(link.host).toBe(host);
  expect(link).toHaveAttribute('rel', SAFE_LINK_REL);
  expect(link).toHaveAttribute('target', SAFE_LINK_TARGET);
  // With its port or without it.
  const said = link.textContent.split(/[\s()/]+/);
  expect(said.includes(host) || said.includes(link.hostname), link.textContent).toBe(true);
  return link;
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a page of a site in the list', () => {
  it('is in a frame that can do little, with a link to it and a note', async () => {
    const panel = await openGuide('https://good.example/guide?a=1#top');

    const frame = within(panel).getByTitle('Guide');
    expect(frame).toBe(frameIn(panel));
    expect(frame).toHaveAttribute('src', 'https://good.example/guide?a=1#top');
    expect(frame.getAttribute('sandbox')?.split(' ').toSorted()).toEqual([
      'allow-forms',
      'allow-popups',
      'allow-same-origin',
      'allow-scripts',
    ]);
    expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(frame).toHaveAttribute('loading', 'lazy');
    expect(frame).not.toHaveAttribute('allow');
    expect(expectLink(panel, 'good.example').href).toBe('https://good.example/guide?a=1#top');
    expect(within(panel).getByText(NOTE)).toBeVisible();
  });

  it('is the same site in capital letters, with its normal address', async () => {
    const panel = await openGuide('https://GOOD.example');

    expect(frameIn(panel)).toHaveAttribute('src', 'https://good.example/');
    expectLink(panel, 'good.example');
  });

  it('is asked for only when somebody opens its tab', async () => {
    await openAt(ENTITY_PATH, given('https://good.example/'));
    await findPanel('Details');
    expect(frameIn(document.body)).toBeNull();

    await userEvent.setup().click(screen.getByRole('tab', { name: 'Guide' }));
    expect(frameIn(await findPanel('Guide'))).not.toBeNull();
  });
});

describe('a page that is not shown', () => {
  it.each([
    ['another site', 'https://bad.example/a', 'bad.example'],
    ['a site below it', 'https://sub.good.example/', 'sub.good.example'],
    ['a site that starts as it', 'https://good.example.bad.example/', 'good.example.bad.example'],
    ['a final dot', 'https://good.example./', 'good.example.'],
  ])('A site that is not in the list: %s', async (_what, address, host) => {
    const panel = await openGuide(address);

    expect(frameIn(panel)).toBeNull();
    expect(within(panel).getByText(siteReason(host))).toBeVisible();
    expectLink(panel, host);
    expect(within(panel).queryByText(NOTE)).toBeNull();
  });

  it.each([
    ['none', []],
    ['an answer that does not say it', undefined],
  ])('is every one when the installation names %s', async (_what, embedHosts) => {
    await openAt(tabPath('page:guide'), { ...given('https://good.example/'), embedHosts });
    const panel = await findPanel('Guide');

    expect(frameIn(panel)).toBeNull();
    expect(within(panel).getByText(siteReason('good.example'))).toBeVisible();
    expectLink(panel, 'good.example');
  });

  it.each([
    ['http', 'http://good.example/', 'good.example'],
    ['a port', 'https://good.example:8443/', 'good.example:8443'],
    ['a user', 'https://me@good.example/', 'good.example'],
    ['a user and a password', 'https://me:word@good.example/', 'good.example'],
  ])('has %s in its address', async (_what, address, host) => {
    const panel = await openGuide(address);

    expect(frameIn(panel)).toBeNull();
    expect(within(panel).getByText(ADDRESS_REASON)).toBeVisible();
    expectLink(panel, host);
    expect(within(panel).queryByText(NOTE)).toBeNull();
  });

  it('An address that only looks as one of the list', async () => {
    // GIVEN an installation that names `good.example`; WHEN the value is this one
    const panel = await openGuide('https://good.example@bad.example');

    // THEN it is not shown, and the link says `bad.example`
    expect(frameIn(panel)).toBeNull();
    expectLink(panel, 'bad.example');
    const reasons = [ADDRESS_REASON, siteReason('bad.example')];
    expect(reasons.filter((reason) => within(panel).queryByText(reason) !== null)).toHaveLength(1);
  });

  it.each(['javascript:alert(1)', 'not an address'])('has no link when it is %s', async (value) => {
    const panel = await openGuide(value);

    expect(frameIn(panel)).toBeNull();
    expect(within(panel).queryByRole('link')).toBeNull();
    expect(panel.querySelector('[href]')).toBeNull();
    expect(panel).toHaveTextContent(value);
    expect(within(panel).getByText(ADDRESS_REASON)).toBeVisible();
  });
});

it.each([
  [
    'https://good.example/',
    'Si queda vacía, el sitio no permite que otros la muestren: ábrela con el enlace.',
  ],
  ['https://bad.example/', 'Esta instalación no muestra páginas de bad.example dentro de Tayzu.'],
  [
    'http://good.example/',
    'Aquí solo se pueden mostrar direcciones https sin puerto ni nombre de usuario.',
  ],
])('says it in Spanish: %s', async (address, text) => {
  window.localStorage.setItem('tayzu.locale', 'es');
  await openAt(tabPath('page:guide'), given(address));

  expect(within(await findPanel('Guía')).getByText(text)).toBeVisible();
});

/**
 * The viewer of an OpenAPI description (task 4.5, 060 design D6).
 *
 * Spec, "The description of an API": GIVEN an API with its OpenAPI description, WHEN somebody opens
 * its tab, THEN they see its operations, what each one needs and what it answers, and no request
 * goes to another site.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Suspense } from 'react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LOCALE_STORAGE_KEY, createI18n, type Locale } from '../i18n/i18n.js';
import { SAFE_LINK_REL, SAFE_LINK_TARGET } from '../lib/safe-link.js';
import { ApiDescriptionView } from './api-description.js';

const CUT = {
  en: 'This description is too long: only a part is shown.',
  es: 'Esta descripción es demasiado larga: solo se muestra una parte.',
};
const NOT_READ = {
  en: 'This is not an OpenAPI 3.0 or 3.1 description that Tayzu can read. This is its text.',
  es: 'Esto no es una descripción OpenAPI 3.0 o 3.1 que Tayzu pueda leer. Este es su texto.',
};

const fakeFetch = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', fakeFetch);
});

afterEach(() => {
  // No request, in any test of this file.
  expect(fakeFetch).not.toHaveBeenCalled();
  fakeFetch.mockReset();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

async function show(source: string | object, locale: Locale = 'en'): Promise<HTMLElement> {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  const i18n = await createI18n();
  const { container } = render(
    <I18nextProvider i18n={i18n}>
      <Suspense fallback={null}>
        <ApiDescriptionView source={source} />
      </Suspense>
    </I18nextProvider>,
  );
  return container;
}

/** The list items that start with `name`, as a property of a shape does. */
function propertyItem(root: HTMLElement, name: string): HTMLElement {
  const item = within(root)
    .getAllByRole('listitem')
    .find((candidate) => candidate.textContent.trimStart().startsWith(name));
  if (item === undefined) throw new Error(`No item for ${name}`);
  return item;
}

const PETS = `
openapi: 3.0.3
info:
  title: Pet store
  version: 1.2.0
  description: All about **pets**, see [the guide](https://docs.example.com/pets)
servers:
  - url: https://pets.example.com/v1
tags:
  - name: pets
paths:
  /health:
    get:
      summary: Is it up
      deprecated: true
      responses:
        200: { description: It is up }
  /pets/{petId}:
    put:
      tags: [pets]
      summary: Change a pet
      parameters:
        - { name: petId, in: path, required: true, description: Which pet, schema: { type: string } }
        - { name: dryRun, in: query, description: Only try, schema: { type: boolean } }
        - { name: X-Trace, in: header, schema: { type: string, format: uuid } }
        - { name: session, in: cookie, schema: { type: string } }
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                nickname: { type: string }
      responses:
        200:
          description: The pet as it is now
          content:
            application/json:
              schema:
                type: object
                required: [owner]
                properties:
                  owner:
                    type: object
                    properties:
                      email: { type: string, format: email }
        404: { description: No such pet }
`;

describe('The description of an API', () => {
  it('shows its title, its version, its description and its servers', async () => {
    const container = await show(PETS);

    expect(await screen.findByRole('heading', { name: /Pet store/ })).toBeVisible();
    expect(container).toHaveTextContent('1.2.0');
    expect(screen.getByText('pets', { selector: 'strong' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'the guide' })).toHaveAttribute(
      'href',
      'https://docs.example.com/pets',
    );
    const server = screen.getByRole('link', { name: 'https://pets.example.com/v1' });
    expect(server).toHaveAttribute('rel', SAFE_LINK_REL);
    expect(server).toHaveAttribute('target', SAFE_LINK_TARGET);
  });

  it('shows its operations by group, closed at first', async () => {
    await show(PETS);
    const pets = await screen.findByRole('region', { name: 'pets' });
    const others = screen.getByRole('region', { name: 'Other operations' });

    expect(within(pets).getByRole('heading', { name: 'pets' })).toBeVisible();
    expect(within(others).getByRole('heading', { name: 'Other operations' })).toBeVisible();

    const change = within(pets).getByRole('button', { name: /put.*\/pets\/\{petId\}/i });
    expect(change).toHaveAccessibleName(/Change a pet/);
    expect(change).toHaveAttribute('aria-expanded', 'false');
    expect(within(others).getByRole('button', { name: /get.*\/health/i })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText('No such pet')).not.toBeInTheDocument();
  });

  it('shows what an operation needs and what it answers when it is open', async () => {
    const user = userEvent.setup();
    await show(PETS);
    const pets = await screen.findByRole('region', { name: 'pets' });
    const change = within(pets).getByRole('button', { name: /\/pets\/\{petId\}/ });
    await user.click(change);

    expect(change).toHaveAttribute('aria-expanded', 'true');
    const table = within(pets).getByRole('table');
    const row = (name: string): HTMLElement =>
      within(table).getByRole('row', { name: new RegExp(name) });
    expect(within(table).getAllByRole('columnheader')).toHaveLength(5);
    expect(row('petId')).toHaveTextContent(/Path/);
    expect(row('petId')).toHaveTextContent(/string/);
    expect(row('petId')).toHaveTextContent(/Which pet/);
    expect(row('dryRun')).toHaveTextContent(/Query/);
    expect(row('dryRun')).toHaveTextContent(/boolean/);
    expect(row('X-Trace')).toHaveTextContent(/Header/);
    expect(row('X-Trace')).toHaveTextContent(/string \(uuid\)/);
    expect(row('session')).toHaveTextContent(/Cookie/);

    expect(pets).toHaveTextContent('application/json');
    expect(propertyItem(pets, 'nickname')).toHaveTextContent(/string/);
    expect(pets).toHaveTextContent('200');
    expect(pets).toHaveTextContent('The pet as it is now');
    expect(pets).toHaveTextContent('404');
    expect(pets).toHaveTextContent('No such pet');
    // The shape is a list inside of a list.
    const owner = propertyItem(pets, 'owner');
    expect(propertyItem(owner, 'email')).toHaveTextContent(/string \(email\)/);

    await user.click(change);
    expect(change).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('says which parameters are required', async () => {
    const user = userEvent.setup();
    const parameter = { in: 'query', description: 'Same', schema: { type: 'string' } };
    await show({
      openapi: '3.1.0',
      info: { title: 'T', version: '1' },
      paths: {
        '/a': {
          get: {
            parameters: [
              { ...parameter, name: 'first', required: true },
              { ...parameter, name: 'second' },
            ],
          },
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: /\/a/ }));
    const textOf = (name: string): string =>
      screen.getByRole('row', { name: new RegExp(name) }).textContent.replace(name, '');

    expect(textOf('first')).not.toBe(textOf('second'));
  });

  it('says that an operation is deprecated', async () => {
    await show(PETS);
    const others = await screen.findByRole('region', { name: 'Other operations' });

    expect(within(others).getByText('Deprecated')).toBeVisible();
    expect(
      within(screen.getByRole('region', { name: 'pets' })).queryByText('Deprecated'),
    ).not.toBeInTheDocument();
  });

  it('speaks Spanish', async () => {
    await show(PETS, 'es');
    const others = await screen.findByRole('region', { name: 'Otras operaciones' });

    expect(within(others).getByText('En desuso')).toBeVisible();
  });

  it('shows one that goes in a circle, and stops', async () => {
    const user = userEvent.setup();
    await show({
      openapi: '3.0.0',
      info: { title: 'Trees', version: '1' },
      paths: {
        '/tree': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          Node: { type: 'object', properties: { parent: { $ref: '#/components/schemas/Node' } } },
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: /\/tree/ }));

    expect(
      screen
        .getAllByRole('listitem')
        .filter((item) => item.textContent.trimStart().startsWith('parent')),
    ).toHaveLength(1);
  });
});

describe('Addresses', () => {
  it('are text when they are not safe, or when they are a $ref to another place', async () => {
    const user = userEvent.setup();
    const bad = '[press](javascript:alert(1)) ![](https://track.example/p.png) <b>raw</b>';
    const elsewhere = 'https://other.example/pet.json';
    const container = await show({
      openapi: '3.0.0',
      info: {
        title: 'T',
        version: '1',
        description: bad,
        termsOfService: 'javascript:alert(2)',
        contact: { url: 'javascript:alert(3)' },
      },
      servers: [{ url: 'javascript:alert(4)' }, { url: '/v1' }],
      externalDocs: { url: 'javascript:alert(5)' },
      paths: {
        '/a': {
          get: {
            description: bad,
            parameters: [{ name: 'q', in: 'query', description: bad, schema: { type: 'string' } }],
            responses: {
              '200': {
                description: bad,
                content: { 'application/json': { schema: { $ref: elsewhere } } },
              },
            },
          },
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: /\/a/ }));

    expect(container).toHaveTextContent('javascript:alert(4)');
    expect(container).toHaveTextContent('/v1');
    expect(container).toHaveTextContent('press');
    expect(container).toHaveTextContent(elsewhere);
    expect(screen.queryAllByRole('link')).toEqual([]);
    expect(container.querySelectorAll('[href], [src], img, iframe, script, b')).toHaveLength(0);
  });
});

describe('One that is too long', () => {
  function growing(): object {
    const schemas: Record<string, object> = { L20: { type: 'string' } };
    for (let level = 0; level < 20; level += 1) {
      const next = { $ref: `#/components/schemas/L${String(level + 1)}` };
      schemas[`L${String(level)}`] = {
        type: 'object',
        properties: Object.fromEntries(
          Array.from({ length: 10 }, (_, index) => [`p${String(index)}`, next]),
        ),
      };
    }
    const schema = { $ref: '#/components/schemas/L0' };
    return {
      openapi: '3.0.0',
      info: { title: 'Big', version: '1' },
      paths: {
        '/big': { get: { responses: { '200': { content: { 'application/json': { schema } } } } } },
      },
      components: { schemas },
    };
  }

  it.each(['en', 'es'] as const)('says that only a part is shown (%s)', async (locale) => {
    await show(growing(), locale);

    expect(await screen.findByText(CUT[locale])).toBeVisible();
    expect(screen.getByRole('button', { name: /\/big/ })).toBeVisible();
  });

  it('does not say it of a short one', async () => {
    await show(PETS);
    await screen.findByRole('region', { name: 'pets' });

    expect(screen.queryByText(CUT.en)).not.toBeInTheDocument();
  });
});

describe('One that cannot be read', () => {
  const broken = 'openapi: [3.0\n  <script>alert(1)</script>\n';

  it.each(['en', 'es'] as const)('says so and shows its text (%s)', async (locale) => {
    const container = await show(broken, locale);

    expect(await screen.findByText(NOT_READ[locale])).toBeVisible();
    expect(container.querySelector('code')?.textContent).toBe(broken);
    expect(container.querySelector('script')).toBeNull();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows an object as JSON with its format', async () => {
    const old = { swagger: '2.0', info: { title: 'Old', version: '1' }, paths: {} };
    const container = await show(old);

    expect(await screen.findByText(NOT_READ.en)).toBeVisible();
    expect(container.querySelector('code')?.textContent).toBe(JSON.stringify(old, null, 2));
  });
});

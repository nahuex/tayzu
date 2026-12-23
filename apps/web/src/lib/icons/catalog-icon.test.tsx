/**
 * The catalog icon (047 task 10.1, design D2; spec "Icons and enum colors are drawn from
 * fixed sets").
 *
 * Spec: "A name the library does not have MUST show a default icon." Scenario "An unknown
 * icon name": "THEN the default icon is drawn, and no request leaves the page for it".
 * The sidebar half of that scenario is in `src/catalog/catalog-icons.test.tsx`.
 *
 * Assumed API of `./catalog-icon.js`:
 *
 * ```ts
 * // The default icon while `import('./icon-map.js')` is pending, when it fails, and for an
 * // absent or unknown name. It needs no `Suspense` or error boundary around it.
 * export function CatalogIcon(props: { readonly name: string | undefined }): React.JSX.Element;
 * ```
 *
 * Which icon is the default is left open. Every icon is one `<svg aria-hidden="true">`.
 */
import { act, render, waitFor } from '@testing-library/react';
import { DatabaseIcon, ServerIcon } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { shapeOfIcon, shapesIn } from '../../__fixtures__/icon-shapes.js';

const SERVER = shapeOfIcon(ServerIcon);

/** A fresh module, so each test controls how its icon chunk loads. */
async function loadComponent() {
  return (await import('./catalog-icon.js')).CatalogIcon;
}

/** Lets a settled import and the state it sets reach the page. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

/** The one icon drawn in `container`. */
function drawn(container: Element): string {
  const shapes = shapesIn(container);
  expect(shapes).toHaveLength(1);
  return shapes[0] ?? '';
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.doUnmock('./icon-map.js');
  vi.unstubAllGlobals();
});

describe('CatalogIcon', () => {
  it('draws the icon of a known name, hidden from assistive technology', async () => {
    const CatalogIcon = await loadComponent();
    const { container, rerender } = render(<CatalogIcon name="server" />);
    await waitFor(() => {
      expect(drawn(container)).toBe(SERVER);
    });
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(container.textContent).toBe('');

    rerender(<CatalogIcon name="database" />);
    await waitFor(() => {
      expect(drawn(container)).toBe(shapeOfIcon(DatabaseIcon));
    });
  });

  it('An unknown icon name: draws the default icon, with no request and no trace of the name', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const CatalogIcon = await loadComponent();
    // A known name first, so the chunk is loaded when the unknown ones are drawn.
    const known = render(<CatalogIcon name="server" />);
    await waitFor(() => {
      expect(drawn(known.container)).toBe(SERVER);
    });
    const absent = render(<CatalogIcon name={undefined} />);
    await settle();
    const defaultShape = drawn(absent.container);
    expect(defaultShape).not.toBe(SERVER);

    for (const name of [
      'not-an-icon',
      '',
      'Server',
      ' server',
      'https://evil.example/icon.svg',
      '../../v1/me',
      'x" onload="alert(1)',
      'constructor',
      '__proto__',
      'prototype',
      'toString',
      'hasOwnProperty',
    ]) {
      const { container } = render(<CatalogIcon name={name} />);
      await settle();
      expect(drawn(container), name).toBe(defaultShape);
      expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
      expect(container.querySelector('img, image, use, [href], [src]')).toBeNull();
      const values = Array.from(container.querySelectorAll('*')).flatMap((element) =>
        Array.from(element.attributes, (attribute) => attribute.value),
      );
      if (name !== '') expect(values.filter((value) => value.includes(name))).toEqual([]);
      expect(container.textContent).toBe('');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('draws the default icon while the chunk loads, then the named one', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    vi.doMock('./icon-map.js', async () => {
      await gate;
      return { ICONS: { server: ServerIcon } };
    });
    const CatalogIcon = await loadComponent();
    const named = render(<CatalogIcon name="server" />);
    const absent = render(<CatalogIcon name={undefined} />);
    await settle();
    expect(drawn(named.container)).toBe(drawn(absent.container));
    expect(drawn(named.container)).not.toBe(SERVER);

    open();
    await waitFor(() => {
      expect(drawn(named.container)).toBe(SERVER);
    });
    expect(drawn(absent.container)).not.toBe(SERVER);
  });

  it('keeps the default icon when the chunk fails to load', async () => {
    const load = vi.fn(() => {
      throw new Error('The chunk is gone');
    });
    vi.doMock('./icon-map.js', load);
    const CatalogIcon = await loadComponent();
    const named = render(<CatalogIcon name="server" />);
    const absent = render(<CatalogIcon name={undefined} />);
    await waitFor(() => {
      expect(load).toHaveBeenCalled();
    });
    await settle();
    expect(drawn(named.container)).toBe(drawn(absent.container));
    expect(drawn(named.container)).not.toBe(SERVER);
  });
});

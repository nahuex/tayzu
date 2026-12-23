/**
 * The icon of a blueprint, an entity or a property (047 design D2).
 *
 * The library, `icon-map.ts`, is a chunk of its own that the first icon on the page loads.
 * Until it arrives, if it fails, and for a name it does not have, the default icon is
 * drawn. The name is tenant text: it is only a key of the fixed map, and never reaches the
 * DOM or a URL. Icons are decorative, so assistive technology does not see them.
 */
import { BoxIcon, type LucideIcon } from 'lucide-react';
import { createElement, useSyncExternalStore } from 'react';

type IconLibrary = Readonly<Record<string, LucideIcon>>;

const DEFAULT_ICON = BoxIcon;

let library: IconLibrary | undefined;
let loading = false;
const listeners = new Set<() => void>();

async function loadLibrary(): Promise<void> {
  if (library !== undefined || loading) return;
  loading = true;
  try {
    library = (await import('./icon-map.js')).ICONS;
    for (const listener of listeners) listener();
  } catch {
    // The default icon stays; the next icon that mounts tries again.
  } finally {
    loading = false;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  void loadLibrary();
  return () => {
    listeners.delete(listener);
  };
}

function currentLibrary(): IconLibrary | undefined {
  return library;
}

/** Every name of the library, in its order; none until the library arrives. */
export function useIconNames(): readonly string[] {
  return Object.keys(useSyncExternalStore(subscribe, currentLibrary) ?? {});
}

function iconFor(icons: IconLibrary | undefined, name: string | undefined): LucideIcon {
  if (icons === undefined || name === undefined || !Object.hasOwn(icons, name)) {
    return DEFAULT_ICON;
  }
  return icons[name] ?? DEFAULT_ICON;
}

/** The icon called `name`, a little larger than the text around it. */
export function CatalogIcon({ name }: { readonly name: string | undefined }): React.JSX.Element {
  const icons = useSyncExternalStore(subscribe, currentLibrary);
  return createElement(iconFor(icons, name), {
    'aria-hidden': 'true',
    className: 'size-[1.15em] shrink-0 text-muted-foreground',
  });
}

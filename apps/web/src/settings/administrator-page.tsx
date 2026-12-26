/**
 * A page of the settings for administrators (053 design D7, 004 design D12): anyone else gets
 * the not-found page, and never loads the chunk of the page. The role only decides what is
 * shown; the server decides what is allowed.
 */
import type { ComponentType } from 'react';

import { NotFoundPage } from '../app/not-found-page.js';
import { isAdministrator } from '../app/session-gate.js';
import { useMe } from '../app/use-me.js';

import { lazyPage } from './lazy-page.js';

export function administratorPage(load: () => Promise<ComponentType>): ComponentType {
  const Page = lazyPage(load);
  return function AdministratorPage(): React.JSX.Element | null {
    const me = useMe();
    if (me === undefined) return null;
    return isAdministrator(me) ? <Page /> : <NotFoundPage />;
  };
}

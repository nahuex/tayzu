import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { sidebarBlueprintsQuery } from '../app/blueprint-sidebar.js';
import { currentLocale, localizedText } from '../i18n/i18n.js';

/** The title of a blueprint, or its identifier when nobody knows it. */
export function useBlueprintTitle(): (blueprint: string) => string {
  const { i18n } = useTranslation('scorecards');
  const locale = currentLocale(i18n);
  const blueprints = useQuery(sidebarBlueprintsQuery(useApiClient())).data?.items;
  return (blueprint) => {
    const found = blueprints?.find(({ identifier }) => identifier === blueprint);
    return found === undefined ? blueprint : localizedText(found.title, locale);
  };
}

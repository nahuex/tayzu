/** In place of a value that is a page: the link to its tab (060 design D4). */
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { localizedText, type Locale } from '../i18n/i18n.js';

import { firstLine, shortened } from './cells.js';
import type { Page } from './property-pages.js';

export function PageLink(props: {
  readonly page: Page;
  readonly blueprint: string;
  readonly entity: string;
  readonly locale: Locale;
}): React.JSX.Element {
  const { page, blueprint, entity, locale } = props;
  const { t } = useTranslation('catalog');
  return (
    <Link
      to="/catalog/$blueprint/$entity"
      params={{ blueprint, entity }}
      search={{ tab: page.tab }}
      className="wrap-anywhere underline underline-offset-4"
    >
      {page.kind === 'markdown'
        ? shortened(firstLine(page.source))
        : t('entity.page.open', { title: localizedText(page.title, locale) })}
    </Link>
  );
}

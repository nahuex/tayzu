/** What the tab of a property that is a page has (060 design D4). */
import { useTranslation } from 'react-i18next';

import { ApiDescriptionView } from '../api-viewer/lazy-api-description.js';
import { localizedText, type Locale } from '../i18n/i18n.js';
import { CodeText } from '../lib/code-text.js';
import { Markdown } from '../lib/markdown.js';

import { EmbeddedPage, PageAddress } from './embedded-page.js';
import type { Page } from './property-pages.js';

export function PagePanel(props: {
  readonly page: Page;
  readonly locale: Locale;
}): React.JSX.Element {
  const { page, locale } = props;
  const { t } = useTranslation('catalog');
  if (page.kind === 'markdown') return <Markdown source={page.source} />;
  if (!('isAddress' in page)) {
    return <EmbeddedPage address={page.source} title={localizedText(page.title, locale)} />;
  }
  if (page.isAddress && typeof page.source === 'string') {
    return (
      <div className="flex flex-col gap-3">
        <PageAddress address={page.source} />
        <p className="text-muted-foreground">{t('entity.page.notRead')}</p>
      </div>
    );
  }
  return page.kind === 'open-api' ? (
    <ApiDescriptionView source={page.source} />
  ) : (
    <CodeText source={page.source} />
  );
}

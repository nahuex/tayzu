/**
 * A page of another site inside of Tayzu (060 design D5). It is code of others: only the sites that the
 * installation names are shown, in a frame that can do little. The header `frame-src` says the same.
 */
import { useTranslation } from 'react-i18next';

import { useMe } from '../app/use-me.js';
import { SAFE_LINK_REL, SAFE_LINK_TARGET } from '../lib/safe-link.js';

/** The link says the name of the site, and never the address as it was written: it can deceive. */
export function PageAddress({ address }: { readonly address: string }): React.JSX.Element {
  const { t } = useTranslation('catalog');
  const url = URL.parse(address);
  if (url === null || !['http:', 'https:'].includes(url.protocol)) {
    return <p className="font-mono wrap-anywhere">{address}</p>;
  }
  return (
    <p>
      <a
        href={url.href}
        rel={SAFE_LINK_REL}
        target={SAFE_LINK_TARGET}
        className="wrap-anywhere underline underline-offset-4"
      >
        {t('entity.page.openAt', { host: url.host })}
      </a>
    </p>
  );
}

export function EmbeddedPage(props: {
  readonly address: string;
  readonly title: string;
}): React.JSX.Element {
  const { address, title } = props;
  const { t } = useTranslation('catalog');
  const hosts = useMe()?.embedHosts ?? [];
  const url = URL.parse(address);
  const isPlain =
    url?.protocol === 'https:' && url.port === '' && url.username === '' && url.password === '';
  const src = isPlain && hosts.includes(url.hostname) ? url.href : undefined;
  const reason = isPlain ? t('entity.page.site', { host: url.hostname }) : t('entity.page.address');
  return (
    <div className="flex flex-col gap-3">
      <PageAddress address={address} />
      <p className="text-muted-foreground">{src === undefined ? reason : t('entity.page.note')}</p>
      {src !== undefined && (
        <iframe
          title={title}
          src={src}
          sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
          referrerPolicy="no-referrer"
          loading="lazy"
          className="h-[70vh] min-h-96 w-full rounded-lg border bg-white"
        />
      )}
    </div>
  );
}

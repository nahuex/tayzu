/** A text with its catalog icon in front of it. */
import type { ReactNode } from 'react';

import { CatalogIcon } from './catalog-icon.js';

export function IconText(props: {
  readonly icon: string | undefined;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <span className="flex items-center gap-2">
      <CatalogIcon name={props.icon} />
      <span className="min-w-0 break-words">{props.children}</span>
    </span>
  );
}

/** The same for a property, which has no icon unless its definition names one. */
export function PropertyLabel(props: {
  readonly icon: string | undefined;
  readonly children: ReactNode;
}): React.JSX.Element {
  return props.icon === undefined ? (
    <>{props.children}</>
  ) : (
    <IconText icon={props.icon}>{props.children}</IconText>
  );
}

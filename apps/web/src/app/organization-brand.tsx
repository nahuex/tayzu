/**
 * The organization's icon and name in the header (047 design D6), after "Tayzu" and never
 * instead of it. Both are optional, and the name is plain text.
 */
import { CatalogIcon } from '../lib/icons/catalog-icon.js';

import type { Appearance } from './appearance.js';

export function OrganizationBrand({
  appearance,
}: {
  readonly appearance: Appearance | undefined;
}): React.JSX.Element | null {
  const { displayName, icon } = appearance ?? {};
  if (displayName === undefined && icon === undefined) return null;
  return (
    <>
      <span aria-hidden="true" className="h-5 w-px shrink-0 bg-border" />
      <span className="flex min-w-0 items-center gap-2">
        {icon !== undefined && <CatalogIcon name={icon} />}
        {displayName !== undefined && (
          <span title={displayName} className="truncate font-medium">
            {displayName}
          </span>
        )}
      </span>
    </>
  );
}

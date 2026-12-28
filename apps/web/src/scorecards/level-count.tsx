/** How many entities have a level, as a number, a part of them all, and a bar. */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { currentLocale, type Locale } from '../i18n/i18n.js';

function percent(part: number, total: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(
    total === 0 ? 0 : part / total,
  );
}

/** Beside a text that says the same. */
export function Bar({ part, total }: { readonly part: number; readonly total: number }) {
  const width = total === 0 ? 0 : (100 * part) / total;
  return (
    <svg aria-hidden="true" className="h-2 w-full overflow-hidden rounded-full">
      <rect width="100%" height="100%" className="fill-muted" />
      <rect width={`${String(width)}%`} height="100%" className="fill-primary" />
    </svg>
  );
}

export function LevelCount(props: {
  readonly count: number;
  readonly total: number;
  /** The level. */
  readonly children: ReactNode;
}): React.JSX.Element {
  const { count, total } = props;
  const { i18n } = useTranslation('scorecards');
  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        {props.children}
        <span>{`${String(count)} (${percent(count, total, currentLocale(i18n))})`}</span>
      </div>
      <Bar part={count} total={total} />
    </li>
  );
}

/** What a sync did: a row for each kind of object, a column for each result. */
import { useTranslation } from 'react-i18next';

import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

import { currentLocale } from '../i18n/i18n.js';
import { formatNumber } from '../lib/format.js';

import { useLabelOf } from './integration-labels.js';
import type { Run } from './integration-queries.js';

const RESULTS = ['created', 'updated', 'unchanged', 'deleted', 'failed'] as const;

export function RunCounts({ counts }: { readonly counts: Run['counts'] }): React.JSX.Element {
  const { t, i18n } = useTranslation('common');
  const kindOf = useLabelOf('kind');
  const kinds = Object.entries(counts);
  const hasHeld = kinds.some(([, results]) => (results['held'] ?? 0) > 0);
  const columns = hasHeld ? [...RESULTS, 'held'] : RESULTS;
  return (
    <div
      role="group"
      aria-label={t('integrations.runs.counts')}
      // On a small screen the table scrolls sideways, also with the keyboard.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a region that scrolls
      tabIndex={0}
      className="overflow-x-auto rounded-md outline-none *:data-[slot=table-container]:overflow-visible focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <Table>
        <TableCaption className="sr-only">{t('integrations.runs.counts')}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>{t('integrations.runs.kind')}</TableHead>
            {columns.map((result) => (
              <TableHead key={result} className="text-right">
                {t(`integrations.result.${result}`)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {kinds.map(([kind, results]) => (
            <TableRow key={kind}>
              <TableHead scope="row">{kindOf(kind) ?? kind}</TableHead>
              {columns.map((result) => (
                <TableCell key={result} className="text-right tabular-nums">
                  {formatNumber(results[result] ?? 0, currentLocale(i18n))}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** The fields that changed in one record, before and after (015 design D6, Q17). */
import { Fragment, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { AuditRecord } from './audit-queries.js';
import { changedFields, type ComparedValue } from './compare.js';

const MAX_ROWS = 200;

function Value({ value }: { readonly value: ComparedValue }): React.JSX.Element {
  const { t } = useTranslation('catalog');
  switch (value.type) {
    case 'text':
      return <span className="whitespace-pre-wrap">{value.text}</span>;
    case 'boolean':
      return <>{t(value.value ? 'history.compare.yes' : 'history.compare.no')}</>;
    case 'hidden': {
      const { host, secrets, changed } = value.value;
      const details = [
        ...(host === undefined ? [] : [t('history.compare.host', { host })]),
        ...(secrets === undefined
          ? []
          : [t('history.compare.secrets', { names: secrets.join(', ') })]),
      ];
      return (
        <>
          {t(changed === true ? 'history.compare.hiddenChanged' : 'history.compare.hidden')}
          {details.map((detail) => (
            // The space is for who copies or hears it.
            <Fragment key={detail}>
              {' '}
              <span className="block text-muted-foreground">{detail}</span>
            </Fragment>
          ))}
        </>
      );
    }
    default:
      return (
        <span className="text-muted-foreground">
          {t(value.type === 'none' ? 'history.compare.noValue' : 'history.compare.emptyValue')}
        </span>
      );
  }
}

const CELL = 'p-2 text-left align-top wrap-anywhere';

export function Comparison({ record }: { readonly record: AuditRecord }): React.JSX.Element {
  const { t } = useTranslation('catalog');
  const { before, after, changedFields: names } = record;
  const fields = useMemo(() => changedFields(before, after), [before, after]);
  if (before === null && after === null && names.length > 0) {
    return (
      <div className="flex flex-col gap-1 wrap-anywhere">
        <p>{t('history.compare.tooLarge')}</p>
        <p>{t('history.compare.fields', { names: names.join(', ') })}</p>
      </div>
    );
  }
  if (fields.length === 0) return <p>{t('history.compare.same')}</p>;
  return (
    <div className="flex flex-col gap-2">
      {/* Its columns have a fixed width and its texts wrap, so that nothing scrolls to the side. */}
      <table className="w-full table-fixed rounded-lg border text-xs">
        <thead className="bg-muted/50">
          <tr>
            {(['field', 'before', 'after'] as const).map((column) => (
              <th key={column} scope="col" className={`${CELL} font-medium`}>
                {t(`history.compare.${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fields.slice(0, MAX_ROWS).map((field) => (
            <tr key={field.path} className="border-t">
              <th scope="row" className={`${CELL} font-mono font-normal`}>
                {field.path}
              </th>
              <td className={CELL}>
                <Value value={field.before} />
              </td>
              <td className={CELL}>
                <Value value={field.after} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {fields.length > MAX_ROWS && (
        <p className="text-muted-foreground">
          {t('history.compare.more', { number: fields.length - MAX_ROWS })}
        </p>
      )}
    </div>
  );
}

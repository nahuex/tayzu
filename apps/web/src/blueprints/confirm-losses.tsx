/** The question before a save that takes something away (061 design D5). */
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import type { ScorecardDetail } from '../scorecards/scorecard-queries.js';
import { ConfirmDialog } from '../settings/confirm-dialog.js';

import { itemTitle } from './catalog.js';
import type { Loss } from './compare.js';
import type { Definition } from './definition.js';
import type { Locale } from '../i18n/i18n.js';

export interface Losses {
  readonly losses: readonly Loss[];
  /** Those that use one. `undefined` when they could not be read. */
  readonly scorecards: readonly ScorecardDetail[] | undefined;
}

export function ConfirmLosses(props: {
  readonly asked: Losses;
  /** As it is saved. */
  readonly before: Definition;
  readonly locale: Locale;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
}): React.JSX.Element {
  const { losses, scorecards } = props.asked;
  const { t } = useTranslation('blueprints');
  return (
    <ConfirmDialog
      title={t('confirm.title')}
      description={t('confirm.text')}
      confirm={t('confirm.save')}
      cancel={t('cancel')}
      onConfirm={props.onConfirm}
      onClose={props.onClose}
      fallbackFocus={props.fallbackFocus}
    >
      <div className="flex max-h-80 flex-col gap-3 overflow-y-auto text-sm">
        <ul aria-label={t('confirm.label')} className="list-disc pl-5 wrap-anywhere">
          {losses.map(({ kind, name, why }) => (
            <li key={`${kind} ${name}`}>
              {t(`confirm.${why}`, { title: itemTitle(props.before, kind, name, props.locale) })}
            </li>
          ))}
        </ul>
        {scorecards === undefined && <p>{t('confirm.unknown')}</p>}
        {scorecards?.length === 0 && <p>{t('confirm.none')}</p>}
        {scorecards !== undefined && scorecards.length > 0 && (
          <>
            <p>{t('confirm.scorecards')}:</p>
            <ul aria-label={t('confirm.scorecards')} className="list-disc pl-5 wrap-anywhere">
              {scorecards.map(({ identifier, title }) => (
                <li key={identifier}>{title}</li>
              ))}
            </ul>
          </>
        )}
        <p className="text-muted-foreground">{t('confirm.others')}</p>
      </div>
    </ConfirmDialog>
  );
}

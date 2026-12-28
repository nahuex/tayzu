/**
 * "Columns" (047 design D8): the panel that shows, hides and moves the columns of the
 * table. It is not modal, so the table behind it changes at once and stays reachable.
 *
 * A change is kept in memory until it is saved. The layout's own actions are here, and only
 * for who may change it; without them the panel only discards.
 */
import { Columns3Icon } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

import { SCORECARD_PREFIX, type CatalogColumn } from './columns.js';
import { ItemOrderEditor } from './item-order-editor.js';
import type { ResolvedColumn } from './resolve-columns.js';
import { SteadyButton } from './steady-button.js';

/** What the panel can do to the layout, for who may change it. */
export interface LayoutActions {
  readonly isSaving: boolean;
  readonly save: () => void;
  /** Absent when there is no layout to reset. */
  readonly reset: (() => void) | undefined;
}

export function ColumnMenu(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  /** Every column of the blueprint, for the names. */
  readonly columns: readonly CatalogColumn[];
  readonly resolved: readonly ResolvedColumn[];
  readonly hasChanges: boolean;
  readonly onChange: (columns: readonly ResolvedColumn[]) => void;
  readonly onDiscard: () => void;
  readonly layoutActions: LayoutActions | undefined;
  /** Why the layout was not saved. */
  readonly failure: ReactNode;
}): React.JSX.Element {
  const { open, onOpenChange, triggerRef, columns, resolved, hasChanges } = props;
  const { onChange, onDiscard, layoutActions, failure } = props;
  const { t } = useTranslation('catalog');
  const headers = new Map(columns.map(({ id, header }) => [id as string, header]));
  const title = t('table.columnMenu.open');

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button ref={triggerRef} type="button" variant="outline">
          <Columns3Icon aria-hidden="true" />
          {title}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={title}
        collisionPadding={8}
        className="w-80 max-w-[calc(100vw-1rem)]"
      >
        {failure}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ItemOrderEditor
            items={resolved.map(({ id, hidden }) => ({
              id,
              hidden,
              label: headers.get(id) ?? id.replace(SCORECARD_PREFIX, ''),
              alwaysShown: id === 'identifier',
            }))}
            labels={{
              moveUp: (column) => t('table.columnMenu.moveUp', { column }),
              moveDown: (column) => t('table.columnMenu.moveDown', { column }),
              moved: (column, position, total) =>
                t('table.columnMenu.moved', { column, position, total }),
            }}
            onChange={onChange}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t pt-2.5">
          <SteadyButton variant="outline" size="sm" inactive={!hasChanges} onClick={onDiscard}>
            {t('table.columnMenu.discard')}
          </SteadyButton>
          {layoutActions !== undefined && (
            <SteadyButton
              size="sm"
              inactive={!hasChanges || layoutActions.isSaving}
              onClick={layoutActions.save}
            >
              {t('table.layout.save')}
            </SteadyButton>
          )}
          {layoutActions?.reset !== undefined && (
            <Button type="button" variant="ghost" size="sm" onClick={layoutActions.reset}>
              {t('table.layout.reset.open')}
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

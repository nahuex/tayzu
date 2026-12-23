/**
 * What is above the table (047 design D8): the view selector, the actions on views and the
 * column panel, then the notices and why a save was refused.
 *
 * The changes are saved in the active view, or in the layout when no view is active. After
 * a version conflict nothing is lost: "Load the new version" is what drops the changes.
 */
import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { distinctErrorCode } from '../api/errors.js';

import { ActionDialog } from './action-dialog.js';
import { ColumnMenu } from './column-menu.js';
import type { CatalogColumn } from './columns.js';
import { layoutErrorKey, viewErrorKey } from './customization-errors.js';
import { useCustomizationCache } from './customization-queries.js';
import type { LayoutAnswer, ResolvedTable, SavedView } from './resolve-columns.js';
import { ViewActions, ViewSelector, type ViewConfig } from './saved-views.js';
import type { TableDraft } from './use-table-draft.js';

/** Why the changes were not saved, and the way out of a version conflict. */
function SaveFailure(props: {
  readonly error: unknown;
  readonly errorKey: (error: unknown) => string | undefined;
  readonly isLoading: boolean;
  readonly onLoadNewVersion: () => void;
}): React.JSX.Element | null {
  const { t } = useTranslation('catalog');
  const key = props.errorKey(props.error);
  if (key === undefined) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center gap-2">
        <span>{t(key)}</span>
        {distinctErrorCode(props.error) === 'CATALOG_VERSION_CONFLICT' && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-foreground"
            disabled={props.isLoading}
            onClick={props.onLoadNewVersion}
          >
            {t('table.layout.loadNewVersion')}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

export function TableToolbar(props: {
  readonly blueprint: string;
  /** Every column of the blueprint, for the names. */
  readonly columns: readonly CatalogColumn[];
  readonly table: ResolvedTable;
  readonly draft: TableDraft;
  readonly views: readonly SavedView[];
  readonly notices: readonly string[];
  /** Opens a view, or the default, with nothing else in the URL. */
  readonly onOpenView: (id: string | undefined) => Promise<void>;
  /** Takes out of the URL the sort and page size that are unsaved changes. */
  readonly onDropChoices: () => void;
  /** Reads the active view, or the layout, again. It rejects when it cannot be read. */
  readonly onReload: () => Promise<unknown>;
}): React.JSX.Element {
  const { blueprint, columns, table, draft, views, onOpenView } = props;
  const { layout, view } = draft.base;
  const { t } = useTranslation('catalog');
  const apiClient = useApiClient();
  const cache = useCustomizationCache(blueprint);
  const selectRef = useRef<HTMLSelectElement>(null);
  const columnsRef = useRef<HTMLButtonElement>(null);
  const [isPanelOpen, setPanelOpen] = useState(false);
  const [isResetting, setResetting] = useState(false);

  const canUpdateLayout = layout?.canUpdate === true;
  const sort = { field: table.sort, order: table.order };
  const shown: ViewConfig = {
    formatVersion: 1,
    columns: table.columns,
    sort,
    pageSize: table.pageSize,
  };

  const saveLayout = useMutation({
    mutationFn: async (over: LayoutAnswer) => {
      const finish = draft.startSave();
      const saved = await apiClient.layouts.set({
        blueprint,
        layout: {
          table: { columns: table.columns, sort },
          // The entity page's part is not edited here, so it is sent as it was read.
          ...(over.layout === null ? {} : { details: over.layout.details }),
        },
        ...(over.version === null ? {} : { expectedVersion: over.version }),
      });
      await cache.setLayout(saved);
      finish({ layout: saved });
    },
  });
  const updateView = useMutation({
    mutationFn: async (over: SavedView) => {
      const finish = draft.startSave();
      const saved = await apiClient.views.update({
        view: over.id,
        name: over.name,
        config: shown,
        expectedVersion: over.version,
      });
      await cache.setView(saved);
      finish({ view: saved });
    },
  });

  const discard = (): void => {
    saveLayout.reset();
    updateView.reset();
    draft.discard();
    props.onDropChoices();
  };
  const reload = useMutation({
    mutationFn: props.onReload,
    onSuccess: () => {
      discard();
      // The pressed button goes away with the alert.
      columnsRef.current?.focus();
    },
  });
  const loadNewVersion = (): void => {
    reload.mutate();
  };
  const onDiscard = (): void => {
    discard();
    // After a refused save, what was kept is known to be old.
    if (view === undefined ? saveLayout.isError : updateView.isError) {
      void props.onReload().catch(() => undefined);
    }
  };

  // A failure belongs to the changes that were not saved, so it goes away with them.
  const layoutFailure = view === undefined && draft.hasChanges && saveLayout.error !== null && (
    <SaveFailure
      error={saveLayout.error}
      errorKey={layoutErrorKey}
      isLoading={reload.isPending}
      onLoadNewVersion={loadNewVersion}
    />
  );
  const viewFailure = updateView.error !== null &&
    draft.hasChanges &&
    updateView.variables.id === view?.id && (
      <SaveFailure
        error={updateView.error}
        errorKey={viewErrorKey}
        isLoading={reload.isPending}
        onLoadNewVersion={loadNewVersion}
      />
    );

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-2">
        <ViewSelector
          views={views}
          active={view}
          selectRef={selectRef}
          onSelect={(id) => {
            void onOpenView(id);
          }}
        />
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <ViewActions
            blueprint={blueprint}
            active={view}
            shown={shown}
            canShare={canUpdateLayout}
            canUpdateNow={draft.hasChanges && !updateView.isPending}
            onUpdate={(over) => {
              updateView.mutate(over);
            }}
            onRenamed={(renamed) => {
              draft.rebase({ view: renamed });
            }}
            onOpen={onOpenView}
            fallbackFocus={selectRef}
          />
          <ColumnMenu
            open={isPanelOpen}
            onOpenChange={setPanelOpen}
            triggerRef={columnsRef}
            columns={columns}
            resolved={table.columns}
            hasChanges={draft.hasChanges}
            onChange={draft.setColumns}
            onDiscard={onDiscard}
            layoutActions={
              view === undefined && canUpdateLayout
                ? {
                    isSaving: saveLayout.isPending,
                    save: () => {
                      saveLayout.mutate(layout);
                    },
                    reset:
                      layout.layout === null
                        ? undefined
                        : () => {
                            setPanelOpen(false);
                            setResetting(true);
                          },
                  }
                : undefined
            }
            failure={isPanelOpen && layoutFailure}
          />
        </div>
      </div>
      <div role="status" className="text-sm text-muted-foreground">
        {props.notices.map((notice) => (
          <p key={notice} className="pt-2">
            {notice}
          </p>
        ))}
      </div>
      <div className="*:mt-2">
        {!isPanelOpen && layoutFailure}
        {viewFailure}
      </div>
      {isResetting && (
        <ActionDialog
          title={t('table.layout.reset.title')}
          description={t('table.layout.reset.description')}
          confirm={t('table.layout.reset.confirm')}
          destructive
          action={async () => {
            await apiClient.layouts.reset({ blueprint });
            await cache.setLayout({ layout: null, version: null, canUpdate: true });
            draft.discard();
          }}
          onDone={() => {
            setResetting(false);
          }}
          errorKey={layoutErrorKey}
          onClose={() => {
            setResetting(false);
          }}
          fallbackFocus={columnsRef}
        />
      )}
    </div>
  );
}

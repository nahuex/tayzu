/**
 * The saved views of a blueprint (047 design D5 and D8): the selector, and the actions on
 * views. The server decides what a user may do: the actions follow each view's `canUpdate`,
 * and sharing follows the layout's.
 *
 * "Share a copy" and a new view keep what is shown, unsaved changes included, and open the
 * new view. "Rename view" sends the stored configuration, so it saves no other change.
 */
import { PencilIcon, Share2Icon, Trash2Icon, type LucideIcon } from 'lucide-react';
import { useId, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

import { useApiClient } from '../api/api-client-context.js';

import { ActionDialog } from './action-dialog.js';
import { viewErrorKey } from './customization-errors.js';
import { useCustomizationCache } from './customization-queries.js';
import type { SavedView } from './resolve-columns.js';
import { SteadyButton } from './steady-button.js';

export type ViewConfig = SavedView['config'];

/** The option of no view: the layout. No view has an empty id. */
const DEFAULT_OPTION = '';

export function ViewSelector(props: {
  readonly views: readonly SavedView[];
  readonly active: SavedView | undefined;
  readonly selectRef: RefObject<HTMLSelectElement | null>;
  readonly onSelect: (id: string | undefined) => void;
}): React.JSX.Element {
  const { views, active, selectRef, onSelect } = props;
  const { t } = useTranslation('catalog');
  const id = useId();
  // Announced only after a change: the first one is read with the page.
  const [announced, setAnnounced] = useState({ id: active?.id, changed: false });
  if (announced.id !== active?.id) setAnnounced({ id: active?.id, changed: true });

  const groups = [
    { label: t('table.views.mine'), visibility: 'personal' },
    { label: t('table.views.shared'), visibility: 'shared' },
  ].map(({ label, visibility }) => ({
    label,
    items: views.filter((view) => view.visibility === visibility),
  }));

  return (
    <div className="flex items-center gap-2 text-sm">
      <label htmlFor={id}>{t('table.views.label')}</label>
      <select
        ref={selectRef}
        id={id}
        value={active?.id ?? DEFAULT_OPTION}
        onChange={(event) => {
          const { value } = event.target;
          onSelect(value === DEFAULT_OPTION ? undefined : value);
        }}
        className="h-8 w-48 max-w-full rounded-lg border border-input bg-background px-2 text-ellipsis"
      >
        <option value={DEFAULT_OPTION}>{t('table.views.default')}</option>
        {groups.map(
          ({ label, items }) =>
            items.length > 0 && (
              <optgroup key={label} label={label}>
                {items.map((view) => (
                  <option key={view.id} value={view.id}>
                    {view.name}
                  </option>
                ))}
              </optgroup>
            ),
        )}
      </select>
      <p role="status" className="sr-only">
        {announced.changed &&
          t('table.views.active', { name: active?.name ?? t('table.views.default') })}
      </p>
    </div>
  );
}

function IconAction(props: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly onClick: () => void;
}): React.JSX.Element {
  const { icon: Icon, label, onClick } = props;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label={label} onClick={onClick}>
          <Icon aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** A dialog with the "Name" field, and "Share with everyone" when `offerSharing`. */
function NameDialog(props: {
  readonly title: string;
  readonly confirm: string;
  readonly initialName: string;
  readonly offerSharing?: boolean;
  /** The view is shared, with no question. */
  readonly isShared?: boolean;
  /** Who can see a shared view can read the values of its filter, so the dialog says it. */
  readonly hasFilter?: boolean;
  readonly save: (name: string, shared: boolean) => Promise<SavedView>;
  readonly onSaved: (view: SavedView) => void;
  readonly onClose: () => void;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
}): React.JSX.Element {
  const { t } = useTranslation('catalog');
  const id = useId();
  const [name, setName] = useState(props.initialName);
  const [shared, setShared] = useState(false);

  return (
    <ActionDialog
      title={props.title}
      confirm={props.confirm}
      action={() => props.save(name, shared)}
      onDone={props.onSaved}
      errorKey={viewErrorKey}
      onClose={props.onClose}
      fallbackFocus={props.fallbackFocus}
    >
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-name`}>{t('table.views.name')}</Label>
        <Input
          id={`${id}-name`}
          autoComplete="off"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </div>
      {props.offerSharing === true && (
        <div className="flex items-center gap-2">
          <input
            id={`${id}-shared`}
            type="checkbox"
            className="size-4 accent-primary"
            checked={shared}
            onChange={(event) => {
              setShared(event.target.checked);
            }}
          />
          <label htmlFor={`${id}-shared`}>{t('table.views.save.shared')}</label>
        </div>
      )}
      {props.hasFilter === true && (
        // Always there, so that the text is announced; with no text it takes no room.
        <div role="status" className="text-sm text-muted-foreground empty:absolute">
          {(shared || props.isShared === true) && t('table.filter.shared')}
        </div>
      )}
    </ActionDialog>
  );
}

/** The open dialog. It keeps the view it was opened for, and so its version. */
type OpenDialog =
  { readonly kind: 'save' } | { readonly kind: 'rename' | 'share' | 'delete'; view: SavedView };

export function ViewActions(props: {
  readonly blueprint: string;
  readonly active: SavedView | undefined;
  /** What the table shows, to be saved. Absent when it cannot be: only a name can change. */
  readonly shown: ViewConfig | undefined;
  readonly canShare: boolean;
  /** "Update view" can be pressed. */
  readonly canUpdateNow: boolean;
  readonly onUpdate: (view: SavedView, config: ViewConfig) => void;
  readonly onRenamed: (view: SavedView) => void;
  /** Opens a view, or the default. */
  readonly onOpen: (id: string | undefined) => Promise<void>;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
}): React.JSX.Element {
  const { blueprint, active, shown, canShare, onOpen, fallbackFocus } = props;
  const { t } = useTranslation('catalog');
  const apiClient = useApiClient();
  const cache = useCustomizationCache(blueprint);
  const [dialog, setDialog] = useState<OpenDialog>();
  const close = (): void => {
    setDialog(undefined);
  };

  const create = async (config: ViewConfig, name: string, shared: boolean): Promise<SavedView> => {
    const created = await apiClient.views.create({
      blueprint,
      visibility: shared ? 'shared' : 'personal',
      name,
      config,
    });
    await cache.setView(created);
    return created;
  };
  const openCreated = (view: SavedView): void => {
    void onOpen(view.id).then(close);
  };

  return (
    <>
      {active?.canUpdate === true && (
        <div className="flex items-center gap-1">
          <IconAction
            icon={PencilIcon}
            label={t('table.views.rename.open')}
            onClick={() => {
              setDialog({ kind: 'rename', view: active });
            }}
          />
          {canShare && shown !== undefined && active.visibility === 'personal' && (
            <IconAction
              icon={Share2Icon}
              label={t('table.views.share.open')}
              onClick={() => {
                setDialog({ kind: 'share', view: active });
              }}
            />
          )}
          <IconAction
            icon={Trash2Icon}
            label={t('table.views.delete.open')}
            onClick={() => {
              setDialog({ kind: 'delete', view: active });
            }}
          />
        </div>
      )}
      {active?.canUpdate === true && (
        <SteadyButton
          inactive={!props.canUpdateNow || shown === undefined}
          onClick={() => {
            if (shown !== undefined) props.onUpdate(active, shown);
          }}
        >
          {t('table.views.update')}
        </SteadyButton>
      )}
      <SteadyButton
        variant="outline"
        inactive={shown === undefined}
        onClick={() => {
          setDialog({ kind: 'save' });
        }}
      >
        {t('table.views.save.open')}
      </SteadyButton>
      {dialog?.kind === 'save' && shown !== undefined && (
        <NameDialog
          title={t('table.views.save.open')}
          confirm={t('table.views.save.confirm')}
          initialName=""
          offerSharing={canShare}
          hasFilter={'filter' in shown}
          save={(name, shared) => create(shown, name, shared)}
          onSaved={openCreated}
          onClose={close}
          fallbackFocus={fallbackFocus}
        />
      )}
      {dialog?.kind === 'share' && shown !== undefined && (
        <NameDialog
          title={t('table.views.share.open')}
          confirm={t('table.views.share.confirm')}
          initialName={dialog.view.name}
          isShared
          hasFilter={'filter' in shown}
          save={(name) => create(shown, name, true)}
          onSaved={openCreated}
          onClose={close}
          fallbackFocus={fallbackFocus}
        />
      )}
      {dialog?.kind === 'rename' && (
        <NameDialog
          title={t('table.views.rename.open')}
          confirm={t('table.views.rename.confirm')}
          initialName={dialog.view.name}
          save={async (name) => {
            const { id, config, version } = dialog.view;
            const renamed = await apiClient.views.update({
              view: id,
              name,
              config,
              expectedVersion: version,
            });
            await cache.setView(renamed);
            return renamed;
          }}
          onSaved={(view) => {
            props.onRenamed(view);
            close();
          }}
          onClose={close}
          fallbackFocus={fallbackFocus}
        />
      )}
      {dialog?.kind === 'delete' && (
        <ActionDialog
          title={t('table.views.delete.title')}
          description={t('table.views.delete.description')}
          confirm={t('table.views.delete.confirm')}
          destructive
          action={() => apiClient.views.delete({ view: dialog.view.id })}
          onDone={() => {
            // Out of the URL before it leaves the list, so its absence is not reported.
            void onOpen(undefined).then(async () => {
              await cache.removeView(dialog.view);
              close();
            });
          }}
          errorKey={viewErrorKey}
          onClose={close}
          fallbackFocus={fallbackFocus}
        />
      )}
    </>
  );
}

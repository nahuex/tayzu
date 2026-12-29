/**
 * "Edit layout" (047 design D4 and D8): the order of the properties of the entity page and
 * which ones it hides, for everyone. It is mounted only while open.
 *
 * The edit keeps the layout it started from. A save sends that version and that `table`
 * part, so a newer layout that a background read brings is never overwritten: the server
 * refuses the save, and "Load the new version" is what drops the changes.
 */
import { useMutation } from '@tanstack/react-query';
import { useId, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';
import { localizedText, type Locale } from '../i18n/i18n.js';

import type { PropertyDefinition } from './columns.js';
import { computedDefinitions } from './computed-properties.js';
import { entityLayoutErrorKey } from './customization-errors.js';
import { useCustomizationCache } from './customization-queries.js';
import { ItemOrderEditor } from './item-order-editor.js';
import type { LayoutAnswer, ShownItem } from './resolve-columns.js';
import { propertyName, resolveDetails, type ResolvedDetails } from './resolve-details.js';
import { SaveFailure } from './save-failure.js';
import { SteadyButton } from './steady-button.js';

type Blueprint = Awaited<ReturnType<ApiClient['blueprints']['get']>>;

/** The properties of one region, as a group named by its title. */
function RegionEditor(props: {
  readonly title: string;
  readonly properties: Readonly<Record<string, PropertyDefinition>>;
  readonly items: readonly ShownItem[];
  readonly locale: Locale;
  readonly disabled: boolean;
  readonly onChange: (items: ShownItem[]) => void;
}): React.JSX.Element | null {
  const { title, properties, items, locale, disabled, onChange } = props;
  const { t } = useTranslation('catalog');
  if (items.length === 0) return null;
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="px-1.5 pb-1 text-xs font-medium text-muted-foreground">{title}</legend>
      <ItemOrderEditor
        items={items.map(({ id, hidden }) => {
          const definition = properties[propertyName(id)];
          return {
            id,
            hidden,
            label: definition === undefined ? id : localizedText(definition.title, locale),
          };
        })}
        labels={{
          moveUp: (property) => t('entity.layout.moveUp', { property }),
          moveDown: (property) => t('entity.layout.moveDown', { property }),
          moved: (property, position, total) =>
            t('entity.layout.moved', { property, position, total }),
        }}
        onChange={onChange}
      />
    </fieldset>
  );
}

export function EntityLayoutDialog(props: {
  readonly blueprint: Blueprint;
  /** The layout as it is when the dialog opens. */
  readonly layout: LayoutAnswer;
  readonly locale: Locale;
  readonly onClose: () => void;
  /** The button that opened the dialog, for the focus. */
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
}): React.JSX.Element {
  const { blueprint, layout, locale, onClose, triggerRef } = props;
  const { t } = useTranslation('catalog');
  const apiClient = useApiClient();
  const cache = useCustomizationCache(blueprint.identifier);
  const contentRef = useRef<HTMLDivElement>(null);
  const hideEmptyId = useId();
  const [base, setBase] = useState(layout);
  const [details, setDetails] = useState(() => resolveDetails({ blueprint, layout }));

  const save = useMutation({
    mutationFn: async () => {
      const saved = await apiClient.layouts.set({
        blueprint: blueprint.identifier,
        layout: {
          // The table's part is not edited here, so it is sent as it was read.
          ...(base.layout === null ? {} : { table: base.layout.table }),
          details: {
            properties: [...details.spec, ...details.status],
            hideEmpty: details.hideEmpty,
          },
        },
        ...(base.version === null ? {} : { expectedVersion: base.version }),
      });
      await cache.setLayout(saved);
    },
  });
  const reload = useMutation({
    mutationFn: cache.readLayout,
    onSuccess: (newer) => {
      setBase(newer);
      setDetails(resolveDetails({ blueprint, layout: newer }));
      save.reset();
      // The pressed button goes away with the alert.
      contentRef.current?.focus();
    },
  });
  const isBusy = save.isPending || reload.isPending;

  const change = (part: Partial<ResolvedDetails>): void => {
    setDetails((current) => ({ ...current, ...part }));
  };

  return (
    <Dialog
      open
      onOpenChange={() => {
        if (!save.isPending) onClose();
      }}
    >
      <DialogContent
        ref={contentRef}
        showCloseButton={false}
        className="sm:max-w-md"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          triggerRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('entity.layout.edit')}</DialogTitle>
          <DialogDescription>{t('entity.layout.description')}</DialogDescription>
        </DialogHeader>
        {save.error !== null && (
          <SaveFailure
            error={save.error}
            errorKey={entityLayoutErrorKey}
            isLoading={reload.isPending}
            onLoadNewVersion={() => {
              reload.mutate();
            }}
          />
        )}
        <div className="-mx-1.5 flex max-h-[50vh] flex-col gap-4 overflow-y-auto">
          <RegionEditor
            title={t('entity.details.spec.title')}
            properties={{ ...blueprint.schema.properties, ...computedDefinitions(blueprint) }}
            items={details.spec}
            locale={locale}
            disabled={isBusy}
            onChange={(spec) => {
              change({ spec });
            }}
          />
          <RegionEditor
            title={t('entity.details.status.title')}
            properties={blueprint.statusSchema?.properties ?? {}}
            items={details.status}
            locale={locale}
            disabled={isBusy}
            onChange={(status) => {
              change({ status });
            }}
          />
        </div>
        <div className="flex items-center gap-2 border-t pt-4">
          <input
            id={hideEmptyId}
            type="checkbox"
            className="size-4 shrink-0 accent-primary disabled:opacity-50"
            checked={details.hideEmpty}
            disabled={isBusy}
            onChange={(event) => {
              change({ hideEmpty: event.target.checked });
            }}
          />
          <label htmlFor={hideEmptyId}>{t('entity.layout.hideEmpty')}</label>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
            {t('entity.layout.cancel')}
          </Button>
          <SteadyButton
            inactive={isBusy}
            onClick={() => {
              save.mutate(undefined, { onSuccess: onClose });
            }}
          >
            {t('entity.layout.save')}
          </SteadyButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

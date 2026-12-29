/** The items of one kind, in their order, with the panel of the one that is open (061 design D2). */
import { defaultCatalogLimits } from '@tayzu/catalog/filter';
import { ArrowDownIcon, ArrowUpIcon, Trash2Icon } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { CatalogIcon } from '../lib/icons/catalog-icon.js';
import { FormField } from '../settings/form-field.js';
import { asText, type Json } from '../workflow-graph/json.js';

import { type Catalog, titleIn, titleOf } from './catalog.js';
import {
  addItem,
  type Definition,
  isRequired,
  itemsOf,
  type Kind,
  moveItem,
  removeItem,
} from './definition.js';
import { typeOf } from './property-types.js';

const { blueprint, computed } = defaultCatalogLimits;
const MAX: Record<Kind, number> = {
  properties: blueprint.maxProperties,
  status: blueprint.maxProperties,
  relations: blueprint.maxRelations,
  mirrors: computed.maxMirrors,
  calculations: computed.maxCalculations,
  aggregations: computed.maxAggregations,
};

/** What a new one starts as, after its title. */
const START: Record<Kind, Json> = {
  properties: { type: 'string' },
  status: { type: 'string' },
  relations: { target: '', many: false, required: false },
  mirrors: { path: '' },
  calculations: { type: 'string', calculation: '' },
  aggregations: { target: '', calculationSpec: { calculationBy: 'entities', func: 'count' } },
};

export interface OpenItem {
  readonly kind: Kind;
  readonly name: string;
}

/** What an item is, in a few words. */
function useSummary(catalog: Catalog): (kind: Kind, item: Json) => string {
  const { t } = useTranslation('blueprints');
  return (kind, item) => {
    if (kind === 'mirrors') return asText(item['path']) ?? '';
    const target = asText(item['target']);
    if (kind === 'relations' || kind === 'aggregations') {
      if (target === undefined || target === '') return t('choose');
      const title = titleOf(catalog, target);
      if (kind === 'aggregations') return title;
      return t(item['many'] === true ? 'relation.toMany' : 'relation.toOne', { title });
    }
    return t(`type.${typeOf(item) ?? 'other'}`);
  };
}

export function ItemList(props: {
  readonly kind: Kind;
  readonly definition: Definition;
  readonly catalog: Catalog;
  readonly open: OpenItem | undefined;
  readonly onOpen: (item: OpenItem | undefined) => void;
  readonly onChange: (definition: Definition) => void;
  readonly panel: (name: string, item: Json) => ReactNode;
}): React.JSX.Element {
  const { kind, definition, catalog, open, onOpen, onChange } = props;
  const { t } = useTranslation('blueprints');
  const headingId = useId();
  const listRef = useRef<HTMLOListElement>(null);
  const newRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [said, setSaid] = useState('');
  const summaryOf = useSummary(catalog);
  const items = itemsOf(definition, kind);
  const isFull = items.length >= MAX[kind];

  function add(): void {
    const text = title.trim();
    if (text === '' || isFull) return;
    const added = addItem(definition, kind, text, START[kind]);
    flushSync(() => {
      setTitle('');
      setSaid('');
      onChange(added.definition);
      onOpen({ kind, name: added.name });
    });
    listRef.current?.querySelector<HTMLElement>('[role="group"]')?.focus();
  }

  function move(name: string, by: -1 | 1): void {
    const next = moveItem(definition, kind, name, by);
    if (next === definition) return;
    const order = itemsOf(next, kind).map(([each]) => each);
    const item = Object.fromEntries(items)[name];
    flushSync(() => {
      onChange(next);
      setSaid(
        t('row.moved', {
          title: titleIn(item, catalog.locale) || name,
          number: order.indexOf(name) + 1,
          count: order.length,
        }),
      );
    });
    // Its row is another one now.
    for (const button of listRef.current?.querySelectorAll<HTMLElement>('[data-move]') ?? []) {
      if (button.dataset['move'] === `${String(by)} ${name}`) button.focus();
    }
  }

  function remove(name: string, text: string): void {
    flushSync(() => {
      setSaid(t('row.removed', { title: text }));
      onChange(removeItem(definition, kind, name));
    });
    newRef.current?.focus();
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-lg font-semibold">
          {t(`kind.${kind}.title`)}
        </h2>
        <p className="text-sm text-muted-foreground">{t(`kind.${kind}.hint`)}</p>
      </div>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t(`kind.${kind}.empty`)}</p>
      ) : (
        <ol
          ref={listRef}
          aria-labelledby={headingId}
          className="flex flex-col divide-y rounded-lg border"
        >
          {items.map(([name, item], index) => {
            const text = titleIn(item, catalog.locale) || name;
            const isOpen = open?.kind === kind && open.name === name;
            return (
              <li key={index} className="flex flex-col gap-3 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 basis-48 flex-col">
                    <span className="flex items-center gap-2 font-medium wrap-anywhere">
                      {asText(item['icon']) !== undefined && (
                        <CatalogIcon name={asText(item['icon'])} />
                      )}
                      {text}
                    </span>
                    <span className="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
                      <span className="font-mono text-xs leading-5 wrap-anywhere">{name}</span>
                      <span className="wrap-anywhere">{summaryOf(kind, item)}</span>
                      {isRequired(definition, kind, name) && <span>{t('row.required')}</span>}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-expanded={isOpen}
                      aria-label={t('row.edit', { title: text })}
                      onClick={() => {
                        onOpen(isOpen ? undefined : { kind, name });
                      }}
                    >
                      {t('row.editShort')}
                    </Button>
                    {([-1, 1] as const).map((by) => {
                      const isAtTheEnd = items[index + by] === undefined;
                      const Icon = by === -1 ? ArrowUpIcon : ArrowDownIcon;
                      return (
                        <Button
                          key={by}
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          data-move={`${String(by)} ${name}`}
                          // Not `disabled`, so that it keeps the focus.
                          aria-disabled={isAtTheEnd || undefined}
                          className="aria-disabled:opacity-50"
                          aria-label={t(by === -1 ? 'row.up' : 'row.down', { title: text })}
                          onClick={() => {
                            move(name, by);
                          }}
                        >
                          <Icon aria-hidden="true" />
                        </Button>
                      );
                    })}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('row.remove', { title: text })}
                      onClick={() => {
                        remove(name, text);
                      }}
                    >
                      <Trash2Icon aria-hidden="true" />
                    </Button>
                  </div>
                </div>
                {isOpen && (
                  <div
                    role="group"
                    tabIndex={-1}
                    aria-label={text}
                    className="flex flex-col gap-4 rounded-md border-l-2 pl-4 outline-none focus-visible:border-ring"
                  >
                    {props.panel(name, item)}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {said}
      </p>
      {isFull ? (
        <p className="text-sm text-muted-foreground">{t('row.full')}</p>
      ) : (
        <FormField label={t(`kind.${kind}.new`)} error={undefined}>
          {(control) => (
            <div className="flex flex-wrap gap-2">
              <Input
                {...control}
                ref={newRef}
                className="min-w-48 flex-1"
                autoComplete="off"
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  add();
                }}
              />
              <Button type="button" variant="outline" onClick={add}>
                {t(`kind.${kind}.add`)}
              </Button>
            </div>
          )}
        </FormField>
      )}
    </section>
  );
}

/**
 * The entity page's Details tab (design D13, Q82 and Q86).
 *
 * Two regions side by side, Spec and Status, each labelled by its level-2 heading. Spec
 * is a description list of the properties of `schema.properties`, with full values: no
 * truncation. One that is a page is a link to its own tab (060 design D4). Status, when the entity
 * has one, lists the properties of `statusSchema.properties` the same way, then the whole status's observed generation,
 * source and observed time, once each. A status schema is its own property schema, so
 * status values are never paired with spec values by key. With no status, the region
 * shows a note and no term.
 *
 * The blueprint's layout says the order of the properties and which ones are left out
 * (047 design D4 and D8); with none, every property is shown in the order the API returns
 * them. The ones that Tayzu works out are with the spec, with a mark (011 design D6). "Show all properties" shows the rest in their place, and "Edit layout" is there
 * for who may change the layout, as the API says.
 */
import { CheckIcon, EyeIcon, Settings2Icon } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import type { ApiClient } from '../api/client.js';
import { localizedText, type Locale } from '../i18n/i18n.js';
import { formatDate } from '../lib/format.js';
import { PropertyLabel } from '../lib/icons/icon-text.js';

import { PropertyValue } from './cells.js';
import type { PropertyDefinition } from './columns.js';
import { COMPUTED_PREFIX, computedDefinitions, shownComputed } from './computed-properties.js';
import {
  ComputedMark,
  ComputedValueText,
  useComputedValues,
  type FoundValue,
} from './computed-value.js';
import { EntityLayoutDialog } from './entity-layout-dialog.js';
import { Field } from './field.js';
import type { LayoutAnswer, ShownItem } from './resolve-columns.js';
import { PageLink } from './page-link.js';
import { pageOf } from './property-pages.js';
import { propertyName, resolveDetails } from './resolve-details.js';

type Blueprint = Awaited<ReturnType<ApiClient['blueprints']['get']>>;
type Entity = Awaited<ReturnType<ApiClient['entities']['get']>>;

/** The value of `key` in a raw JSON value record, own keys only. */
function valueOf(values: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.hasOwn(values, key) ? values[key] : undefined;
}

/** Whether the page shows `value` as "No value". */
function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
}

/** One `Field` per item of `items`, in their order. */
function PropertyFields(props: {
  readonly items: readonly ShownItem[];
  readonly properties: Readonly<Record<string, PropertyDefinition>>;
  readonly values: Readonly<Record<string, unknown>>;
  /** Of the ones that Tayzu works out, by their name. */
  readonly computed?: (name: string) => FoundValue;
  readonly entity: Entity;
  readonly part?: 'page' | 'status-page';
  readonly locale: Locale;
}): React.JSX.Element {
  const { items, properties, values, computed, entity, part = 'page', locale } = props;
  const { t } = useTranslation('catalog');
  const ignored = part === 'page' ? entity.ignoredTimers : undefined;
  return (
    <>
      {items.map(({ id }) => {
        const name = propertyName(id);
        const definition = properties[name];
        if (definition === undefined) return null;
        const isComputed = id.startsWith(COMPUTED_PREFIX);
        const value = valueOf(values, name);
        const page = isComputed ? undefined : pageOf(name, definition, value, part);
        return (
          <Field
            key={id}
            label={
              <PropertyLabel icon={definition.icon}>
                {localizedText(definition.title, locale)}
                {isComputed && <ComputedMark />}
              </PropertyLabel>
            }
          >
            {isComputed ? (
              <ComputedValueText
                found={computed?.(name)}
                schema={definition}
                locale={locale}
                full
              />
            ) : page === undefined ? (
              <PropertyValue value={value} schema={definition} locale={locale} full />
            ) : (
              <PageLink
                page={page}
                blueprint={entity.blueprint}
                entity={entity.identifier}
                locale={locale}
              />
            )}
            {!isComputed && ignored?.includes(name) === true && (
              <span className="block text-muted-foreground">{t('cells.timer.ignored')}</span>
            )}
          </Field>
        );
      })}
    </>
  );
}

/** A region labelled by its level-2 heading. */
function Section(props: {
  readonly title: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-3">
      <h2 id={headingId} className="text-base font-semibold">
        {props.title}
      </h2>
      {props.children}
    </section>
  );
}

/** The Details panel's content: the Spec and Status regions of `entity`. */
export function EntityDetails(props: {
  readonly blueprint: Blueprint;
  readonly entity: Entity;
  /** The answer of `layouts.get`, or `undefined` when it could not be read. */
  readonly layout: LayoutAnswer | undefined;
  readonly locale: Locale;
}): React.JSX.Element {
  const { blueprint, entity, layout, locale } = props;
  const { t } = useTranslation('catalog');
  const [isShowingAll, setShowingAll] = useState(false);
  const [isEditing, setEditing] = useState(false);
  const editRef = useRef<HTMLButtonElement>(null);
  const status = entity.status;

  const details = resolveDetails({ blueprint, layout });
  const ofEntity = useComputedValues({
    blueprint: blueprint.identifier,
    entities: [entity.identifier],
    // A hidden one costs nothing until somebody asks for it.
    properties: shownComputed(
      isShowingAll ? details.spec.map(({ id }) => ({ id, hidden: false })) : details.spec,
    ),
  });
  const computed = (name: string): FoundValue => ofEntity(entity.identifier, name);
  /** One that is late or failed says so, so it is not empty. */
  const isEmptyItem = (id: string, values: Readonly<Record<string, unknown>>): boolean => {
    const name = propertyName(id);
    if (!id.startsWith(COMPUTED_PREFIX)) return isEmpty(valueOf(values, name));
    const found = computed(name);
    return found === undefined || (!('state' in found) && !found.problem && isEmpty(found.value));
  };
  const defaultItems = (
    items: readonly ShownItem[],
    values: Readonly<Record<string, unknown>>,
  ): readonly ShownItem[] =>
    items.filter(({ id, hidden }) => !hidden && !(details.hideEmpty && isEmptyItem(id, values)));
  const all = { spec: details.spec, status: status === null ? [] : details.status };
  const byDefault = {
    spec: defaultItems(all.spec, entity.spec.properties),
    status: defaultItems(all.status, status?.properties ?? {}),
  };
  const leftOut =
    all.spec.length + all.status.length - byDefault.spec.length - byDefault.status.length;
  const shown = isShowingAll ? all : byDefault;

  return (
    <div className="relative flex flex-col items-start gap-4 pt-4">
      {layout?.canUpdate === true && (
        <>
          {/* On the line of the first heading, so that it takes no line of its own. */}
          <Button
            ref={editRef}
            type="button"
            variant="ghost"
            size="sm"
            aria-haspopup="dialog"
            className="absolute top-3.5 right-0 text-muted-foreground"
            onClick={() => {
              setEditing(true);
            }}
          >
            <Settings2Icon aria-hidden="true" />
            {t('entity.layout.edit')}
          </Button>
          {isEditing && (
            <EntityLayoutDialog
              blueprint={blueprint}
              layout={layout}
              locale={locale}
              onClose={() => {
                setEditing(false);
              }}
              triggerRef={editRef}
            />
          )}
        </>
      )}
      <div className="grid w-full gap-6 md:grid-cols-2">
        <Section title={t('entity.details.spec.title')}>
          <dl className="flex flex-col gap-3 text-sm">
            <PropertyFields
              items={shown.spec}
              properties={{ ...blueprint.schema.properties, ...computedDefinitions(blueprint) }}
              values={entity.spec.properties}
              computed={computed}
              entity={entity}
              locale={locale}
            />
          </dl>
        </Section>
        <Section title={t('entity.details.status.title')}>
          {status === null ? (
            <p className="text-sm text-muted-foreground">{t('entity.details.status.none')}</p>
          ) : (
            <dl className="flex flex-col gap-3 text-sm">
              <PropertyFields
                items={shown.status}
                properties={blueprint.statusSchema?.properties ?? {}}
                values={status.properties}
                entity={entity}
                part="status-page"
                locale={locale}
              />
              <Field label={t('entity.details.status.observedGeneration')}>
                {String(status.observedGeneration)}
              </Field>
              <Field label={t('entity.details.status.source')}>{status.source}</Field>
              <Field label={t('entity.details.status.observedAt')}>
                {formatDate(status.observedAt, locale)}
              </Field>
            </dl>
          )}
        </Section>
      </div>
      {leftOut > 0 && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-pressed={isShowingAll}
          className="-ml-2.5 text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
          onClick={() => {
            setShowingAll(!isShowingAll);
          }}
        >
          {isShowingAll ? <CheckIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
          {t('entity.details.showAll', { count: leftOut })}
        </Button>
      )}
    </div>
  );
}

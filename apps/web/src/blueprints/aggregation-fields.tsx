/** The fields of an aggregation (061 design D3). */
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { filterFieldsOf } from '../catalog/filter-fields.js';
import { asList, asObject, asText, type Json } from '../workflow-graph/json.js';

import { type Option, titleOf } from './catalog.js';
import { Conditions } from './conditions.js';
import { without } from './definition.js';
import { type Editing, isRefusedAt } from './editing.js';
import { Choice, Fields } from './fields.js';
import { PathFields, reached } from './path-fields.js';
import { useTargets } from './relation-fields.js';
import { targetFor } from './target.js';

const CREATED = '$createdAt';
const PERIODS = ['hour', 'day', 'week', 'month'] as const;

const FUNCTIONS = ['count', 'rate', 'sum', 'min', 'max', 'median', 'average'] as const;
type Func = (typeof FUNCTIONS)[number];

/** `undefined` for one that is only for the JSON. */
function functionOf({ calculationBy, func }: Json): Func | undefined {
  if (calculationBy === 'entities') {
    return func === 'count' ? 'count' : func === 'average' ? 'rate' : undefined;
  }
  if (calculationBy !== 'property' || func === 'count') return undefined;
  return FUNCTIONS.find((each) => each === func);
}

/** `before`: with the same number, when there is one. */
export function specFor(func: Func, before: Json): Json {
  if (func === 'count') return { calculationBy: 'entities', func };
  if (func === 'rate') {
    return {
      calculationBy: 'entities',
      func: 'average',
      averageOf: 'day',
      measureTimeBy: CREATED,
    };
  }
  const property = asText(before['property']) ?? '';
  return {
    calculationBy: 'property',
    func,
    property,
    ...(func === 'average' && { averageOf: 'total' }),
  };
}

function Spec(props: { readonly editing: Editing; readonly target: string }): React.JSX.Element {
  const { editing, target } = props;
  const { catalog } = editing;
  const { t } = useTranslation('blueprints');
  const { t: tCatalog } = useTranslation('catalog');
  const spec = asObject(editing.item['calculationSpec']) ?? {};
  const func = functionOf(spec);
  const fields = useMemo(() => {
    const blueprint = targetFor(catalog, target);
    if (blueprint === undefined) return [];
    return filterFieldsOf(blueprint, catalog.locale, tCatalog).flatMap((group) => group.fields);
  }, [catalog, target, tCatalog]);
  const optionsWith = (type: string): Option[] =>
    fields.flatMap(({ valueType, isList, target: own, label }) =>
      valueType === type && !isList && 'property' in own
        ? [{ value: own.property, text: label }]
        : [],
    );

  const choice = (name: string, label: string, options: readonly Option[]) => {
    const path = ['calculationSpec', name];
    return (
      <Choice
        label={label}
        value={asText(spec[name]) ?? ''}
        options={options}
        error={isRefusedAt(editing, path) ? t('fault.field') : undefined}
        onChange={(value) => {
          const next = { ...spec, [name]: value };
          // Only a period needs a date.
          if (name !== 'averageOf') editing.set(path, value);
          else if (value === 'total') {
            editing.set(['calculationSpec'], without(next, 'measureTimeBy'));
          } else {
            editing.set(['calculationSpec'], {
              ...next,
              measureTimeBy: spec['measureTimeBy'] ?? CREATED,
            });
          }
        }}
      />
    );
  };

  const hasPeriod = func === 'rate' || func === 'average';
  const periods = func === 'average' ? (['total', ...PERIODS] as const) : PERIODS;
  const isTimed = hasPeriod && (spec['averageOf'] ?? 'total') !== 'total';
  return (
    <>
      <Choice
        label={t('aggregation.func')}
        value={func ?? 'other'}
        options={FUNCTIONS.map((value) => ({ value, text: t(`aggregation.${value}`) }))}
        nameOf={() => t('aggregation.other')}
        error={
          isRefusedAt(editing, ['calculationSpec', 'func']) ||
          isRefusedAt(editing, ['calculationSpec', 'calculationBy'])
            ? t('fault.field')
            : undefined
        }
        onChange={(value) => {
          const next = FUNCTIONS.find((each) => each === value);
          if (next !== undefined) editing.set(['calculationSpec'], specFor(next, spec));
        }}
      />
      {spec['calculationBy'] === 'property' &&
        func !== undefined &&
        choice('property', t('aggregation.property'), optionsWith('number'))}
      {hasPeriod &&
        choice(
          'averageOf',
          t('aggregation.period'),
          periods.map((value) => ({ value, text: t(`aggregation.${value}`) })),
        )}
      {isTimed && choice('measureTimeBy', t('aggregation.time'), optionsWith('date'))}
    </>
  );
}

function Way(props: { readonly editing: Editing; readonly target: string }): React.JSX.Element {
  const { editing, target } = props;
  const { catalog } = editing;
  const { t } = useTranslation('blueprints');
  const filter = asObject(asList(editing.item['pathFilter'])?.[0]);
  const isFromTarget = filter?.['fromBlueprint'] !== undefined;
  const steps = (asList(filter?.['path']) ?? []).map(String);
  const [start, goal] = isFromTarget ? [target, catalog.own] : [catalog.own, target];
  const hasArrived = steps.length > 0 && reached(catalog, start, steps).at(-1) === goal;
  const isRefused = isRefusedAt(editing, ['pathFilter']);

  const write = (path: readonly string[], isFrom: boolean): void => {
    editing.set(['pathFilter'], [{ path, ...(isFrom && { fromBlueprint: target }) }]);
  };
  const way = filter === undefined ? 'direct' : isFromTarget ? 'to' : 'from';
  return (
    <Fields title={t('path.title')}>
      <Choice
        label={t('aggregation.way')}
        value={way}
        options={(['direct', 'from', 'to'] as const).map((value) => ({
          value,
          text: t(`aggregation.${value}`),
        }))}
        error={undefined}
        onChange={(value) => {
          if (value === 'direct') editing.set(['pathFilter'], undefined);
          else write([], value === 'to');
        }}
      />
      {filter !== undefined && (
        <>
          <PathFields
            catalog={catalog}
            start={start}
            steps={steps}
            isRefused={isRefused}
            onChange={(next) => {
              write(next, isFromTarget);
            }}
          />
          {!hasArrived && (
            <p className="text-sm text-muted-foreground">
              {t('aggregation.arrives', { title: titleOf(catalog, goal) })}
            </p>
          )}
        </>
      )}
    </Fields>
  );
}

export function AggregationFields({ editing }: { readonly editing: Editing }): React.JSX.Element {
  const { t } = useTranslation('blueprints');
  const target = asText(editing.item['target']) ?? '';
  const targets = useTargets(editing.catalog, false);
  return (
    <>
      <Choice
        label={t('aggregation.target')}
        value={target}
        options={targets}
        nameOf={(name) => t('relation.gone', { name })}
        error={isRefusedAt(editing, ['target']) ? t('fault.field') : undefined}
        onChange={(next) => {
          // What it reads is of the other blueprint.
          const spec = asObject(editing.item['calculationSpec']) ?? {};
          const func = functionOf(spec);
          editing.replace({
            ...without(editing.item, 'query', 'pathFilter'),
            target: next,
            ...(func !== undefined && { calculationSpec: specFor(func, {}) }),
          });
        }}
      />
      <Spec editing={editing} target={target} />
      {target !== '' && (
        <>
          <Way editing={editing} target={target} />
          <Conditions editing={editing} target={target} />
        </>
      )}
    </>
  );
}

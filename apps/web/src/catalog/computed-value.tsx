/**
 * The values of the properties that Tayzu works out (011 design D6). They arrive after the entities,
 * and some are ready some seconds after a change, so they are asked for again until they are.
 */
import { useQuery } from '@tanstack/react-query';
import { FunctionSquareIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';
import type { Locale } from '../i18n/i18n.js';

import { PropertyValue } from './cells.js';
import type { PropertyDefinition } from './columns.js';

type Answer = Awaited<ReturnType<ApiClient['entities']['computed']>>;
type ComputedValue = Answer['items'][number]['values'][string];

/** `undefined` for none, as in a written property. */
export type FoundValue = ComputedValue | { readonly state: 'loading' | 'unavailable' } | undefined;

export type ComputedValues = (entity: string, property: string) => FoundValue;

const ASK_AGAIN_MS = 3_000;
/** A worker that is stopped would be asked for ever. */
const MAX_ANSWERS = 21;

const isWaiting = ({ items }: Answer): boolean =>
  items.some(({ values }) =>
    Object.values(values).some((value) => value.stale === true || value.problem === 'not_ready'),
  );

export function useComputedValues(input: {
  readonly blueprint: string;
  readonly entities: readonly string[] | undefined;
  /** The names of the ones to show. With none, nothing is asked. */
  readonly properties: readonly string[];
}): ComputedValues {
  const { blueprint, entities = [], properties } = input;
  const apiClient = useApiClient();
  const { data, isError } = useQuery({
    queryKey: ['entities', 'computed', { blueprint, entities, properties }],
    queryFn: () =>
      apiClient.entities.computed({
        blueprint,
        identifiers: [...entities],
        properties: [...properties],
      }),
    enabled: entities.length > 0 && properties.length > 0,
    refetchInterval: ({ state }) =>
      state.data !== undefined &&
      state.dataUpdateCount + state.errorUpdateCount < MAX_ANSWERS &&
      isWaiting(state.data)
        ? ASK_AGAIN_MS
        : false,
  });
  return (entity, property) => {
    if (data === undefined) return { state: isError ? 'unavailable' : 'loading' };
    const values = data.items.find(({ identifier }) => identifier === entity)?.values;
    return values !== undefined && Object.hasOwn(values, property) ? values[property] : undefined;
  };
}

function Note({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return <span className="text-muted-foreground">{children}</span>;
}

export function ComputedValueText(props: {
  readonly found: FoundValue;
  readonly schema: PropertyDefinition;
  readonly locale: Locale;
  readonly full?: boolean;
}): React.JSX.Element {
  const { found, ...rest } = props;
  const { t } = useTranslation('catalog');
  if (found !== undefined && 'state' in found) {
    if (found.state === 'unavailable') return <Note>{t('computed.unavailable')}</Note>;
    return (
      <>
        <span aria-hidden="true">…</span>
        <span className="sr-only">{t('computed.loading')}</span>
      </>
    );
  }
  if (found?.problem !== undefined) {
    return <Note>{t(`computed.problem.${found.problem}`)}</Note>;
  }
  const value = <PropertyValue value={found?.value} {...rest} />;
  if (found?.stale !== true) return value;
  return (
    <>
      {value} <Note>{t('computed.stale')}</Note>
    </>
  );
}

/** Next to the name of a property that nobody writes. */
export function ComputedMark(): React.JSX.Element {
  const { t } = useTranslation('catalog');
  return (
    <span className="ml-1 inline-flex align-text-bottom" title={t('computed.mark')}>
      <FunctionSquareIcon aria-hidden="true" className="size-3.5" />
      <span className="sr-only">{t('computed.mark')}</span>
    </span>
  );
}

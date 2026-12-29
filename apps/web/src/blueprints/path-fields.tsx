/**
 * A way through the relations, one step at a time (061 design D3): each step offers only what the
 * blueprint that it has reached has.
 */
import { useTranslation } from 'react-i18next';

import { type Catalog, isSystem, optionsOf, targetOf, titleOf } from './catalog.js';
import { Choice, type OptionGroup } from './fields.js';

/** The limit of the API. */
const MAX_STEPS = 5;

/** Before what is shown at the end, so that a relation with the same name is another option. */
const END = '=';

const META = ['$identifier', '$title', '$team', '$createdAt', '$updatedAt'] as const;

/** Where the way is before each of its `steps`, and at its end. `undefined`: nowhere. */
export function reached(
  catalog: Catalog,
  start: string,
  steps: readonly string[],
): readonly (string | undefined)[] {
  const places: (string | undefined)[] = [start];
  for (const step of steps) {
    const at = places.at(-1);
    places.push(at === undefined ? undefined : targetOf(catalog, at, step));
  }
  return places;
}

export function PathFields(props: {
  readonly catalog: Catalog;
  readonly start: string;
  readonly steps: readonly string[];
  /** What is shown at the end. `undefined` for a way that shows nothing. */
  readonly end?: string;
  readonly isRefused: boolean;
  readonly onChange: (steps: readonly string[], end: string) => void;
}): React.JSX.Element {
  const { catalog, steps, end } = props;
  const { locale, all } = catalog;
  const { t } = useTranslation('blueprints');
  const places = reached(catalog, props.start, steps);

  function groupsAt(index: number): OptionGroup[] {
    const place = places[index];
    const definition = place === undefined ? undefined : all.get(place);
    if (place === undefined || definition === undefined) return [];
    const relations = optionsOf(definition, 'relations', locale).filter(({ value }) => {
      const target = targetOf(catalog, place, value);
      // A way does not go through a blueprint of Tayzu. It can end at a team.
      return (
        target !== undefined && (!isSystem(target) || (end !== undefined && target === '_team'))
      );
    });
    const through =
      index < MAX_STEPS && !isSystem(place)
        ? [{ label: t('path.through'), options: relations }]
        : [];
    if (end === undefined || index === 0) return through;
    const shown = (['properties', 'status', 'calculations', 'aggregations'] as const).flatMap(
      (kind) =>
        optionsOf(definition, kind, locale).map(({ value, text }) => ({
          value: `${END}${kind === 'status' ? 'status:' : ''}${value}`,
          text,
        })),
    );
    const meta = META.map((name) => ({ value: `${END}${name}`, text: t(`meta.${name}`) }));
    return [...through, { label: t('path.show'), options: [...shown, ...meta] }];
  }

  const written = end === undefined || end === '' ? steps : [...steps, `${END}${end}`];
  // One more, to go on.
  const isOpen = end === undefined ? steps.length < MAX_STEPS : end === '';
  const shown = isOpen ? [...written, ''] : written;
  return (
    <>
      {shown.map((value, index) => {
        const groups = groupsAt(index);
        // Nothing to go on with: the way is whole.
        if (value === '' && index > 0 && groups.every(({ options }) => options.length === 0)) {
          return null;
        }
        const isGone =
          value !== '' &&
          !groups.some(({ options }) => options.some((option) => option.value === value));
        const name = value.startsWith(END) ? value.slice(1) : value;
        return (
          <Choice
            key={index}
            label={t('path.step', { number: index + 1 })}
            value={value}
            groups={groups}
            {...(end === undefined &&
              index > 0 && {
                none: t('path.end', { title: titleOf(catalog, places[index] ?? '') }),
              })}
            nameOf={() => name}
            error={
              isGone
                ? t('path.gone', { name })
                : props.isRefused && index === shown.length - 1
                  ? t('fault.field')
                  : undefined
            }
            onChange={(next) => {
              const before = steps.slice(0, index);
              if (next === '') props.onChange(before, '');
              else if (next.startsWith(END)) props.onChange(before, next.slice(1));
              else props.onChange([...before, next], '');
            }}
          />
        );
      })}
    </>
  );
}

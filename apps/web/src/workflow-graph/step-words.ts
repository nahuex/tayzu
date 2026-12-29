/** The words for the steps, which the list, the panel and the canvas share. */
import { useTranslation } from 'react-i18next';

import type { Outlet } from './changes.js';
import type { Graph, GraphConnection, GraphStep } from './graph.js';

export const byOf = ({ outlet, fallback }: GraphConnection): Outlet =>
  fallback ? { fallback: true } : outlet === null ? undefined : { outlet };

export function waysOf({ outlets, hasFallback }: GraphStep): readonly NonNullable<Outlet>[] {
  return [
    ...outlets.map(({ identifier }) => ({ outlet: identifier })),
    ...(hasFallback ? [{ fallback: true } as const] : []),
  ];
}

export interface StepWords {
  readonly typeText: (type: string) => string;
  /** Of the way for when there was no other, in a step of `type`. */
  readonly fallbackText: (type: string | undefined) => string;
  /** The name of a way out of `step`. Null when there is only one. */
  readonly wayText: (step: GraphStep, by: Outlet) => string | null;
  /** What follows `step`, such as "Yes: Deploy". */
  readonly nextTexts: (graph: Graph, step: GraphStep) => readonly string[];
}

export function useStepWords(): StepWords {
  const { t } = useTranslation('workflows');
  const types = t('graph.type', { returnObjects: true }) as unknown as Readonly<
    Record<string, string>
  >;
  const fallbackText = (type: string | undefined): string =>
    t(`graph.fallback.${type === 'INPUT' ? 'INPUT' : 'CONDITION'}`);
  const wayText = (step: GraphStep, by: Outlet): string | null => {
    if (by === undefined) return null;
    if ('fallback' in by) return fallbackText(step.type);
    return step.outlets.find(({ identifier }) => identifier === by.outlet)?.title ?? by.outlet;
  };
  return {
    // Not `t` with the type: `constructor` would find something that is not a text.
    typeText: (type) => (Object.hasOwn(types, type) ? types[type] : undefined) ?? type,
    fallbackText,
    wayText,
    nextTexts: (graph, step) =>
      graph.connections
        .filter(({ source }) => source === step.identifier)
        .map((connection) => {
          const target = graph.steps.find(({ identifier }) => identifier === connection.target);
          const title = target?.title ?? connection.target;
          const way = wayText(step, byOf(connection));
          return way === null ? title : t('graph.way', { way, step: title });
        }),
  };
}

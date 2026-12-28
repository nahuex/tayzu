/** What comes after a step, and how to connect it to another one with no dragging (008 design D4). */
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { FormField } from '../settings/form-field.js';

import { connect, connectRefusal, type Definition, disconnect, type Outlet } from './changes.js';
import type { Graph, GraphStep } from './graph.js';
import { byOf, useStepWords, waysOf } from './step-words.js';
import type { Steps } from './use-steps.js';

const SELECT = 'h-9 w-full rounded-md border bg-background px-2 text-sm';

export function NextSteps(props: {
  readonly step: GraphStep;
  readonly graph: Graph;
  readonly definition: Definition;
  readonly steps: Steps;
  readonly isReadOnly: boolean;
}): React.JSX.Element {
  const { step, graph, definition, steps, isReadOnly } = props;
  const { t } = useTranslation('workflows');
  const { wayText } = useStepWords();
  const headingId = useId();
  const [way, setWay] = useState('');
  const [target, setTarget] = useState('');

  const ways = waysOf(step);
  const linkTo = (other: string, by: Outlet) => ({ source: step.identifier, target: other, by });
  const targetsBy = (by: Outlet): readonly GraphStep[] =>
    graph.steps.filter(
      ({ identifier }) => connectRefusal(definition, linkTo(identifier, by)) === undefined,
    );
  const open = (ways.length === 0 ? [undefined] : ways).map((by) => ({ by, to: targetsBy(by) }));
  const chosen = ways.length === 0 ? open[0] : open[way === '' ? -1 : Number(way)];
  const targets = chosen?.to ?? [];
  const isGood = targets.some(({ identifier }) => identifier === target);

  const own = graph.connections.filter(({ source }) => source === step.identifier);
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h4 id={headingId} tabIndex={-1} data-focus="next" className="font-medium outline-none">
        {t('graph.next')}
      </h4>
      {own.length > 0 && (
        <ul aria-labelledby={headingId} className="flex flex-col divide-y rounded-lg border">
          {own.map((connection) => {
            const other = graph.steps.find(({ identifier }) => identifier === connection.target);
            const title = other?.title ?? connection.target;
            const text = wayText(step, byOf(connection));
            return (
              <li
                key={connection.index}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              >
                <span className="min-w-0 wrap-anywhere">
                  {text === null ? title : t('graph.way', { way: text, step: title })}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isReadOnly}
                  aria-label={
                    text === null
                      ? t('graph.disconnect', { step: title })
                      : t('graph.disconnectWay', { step: title, way: text })
                  }
                  onClick={() => {
                    steps.change(disconnect(definition, connection.index));
                    steps.show(step.identifier, { on: 'next' });
                  }}
                >
                  {t('graph.disconnectShort')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {open.some(({ to }) => to.length > 0) && (
        <>
          {ways.length > 0 && (
            <FormField label={t('graph.whichWay')} error={undefined}>
              {(control) => (
                <select
                  {...control}
                  className={SELECT}
                  value={way}
                  disabled={isReadOnly}
                  onChange={(event) => {
                    setWay(event.target.value);
                  }}
                >
                  <option value="">{t('graph.choose')}</option>
                  {ways.map((by, index) => (
                    <option key={index} value={index}>
                      {wayText(step, by)}
                    </option>
                  ))}
                </select>
              )}
            </FormField>
          )}
          <FormField label={t('graph.nextStep')} error={undefined}>
            {(control) => (
              <select
                {...control}
                className={SELECT}
                value={isGood ? target : ''}
                disabled={isReadOnly}
                onChange={(event) => {
                  setTarget(event.target.value);
                }}
              >
                <option value="">{t('graph.choose')}</option>
                {targets.map(({ identifier, title }) => (
                  <option key={identifier} value={identifier}>
                    {title}
                  </option>
                ))}
              </select>
            )}
          </FormField>
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={!isGood || isReadOnly}
            onClick={() => {
              steps.change(connect(definition, linkTo(target, chosen?.by)));
              setTarget('');
              // The button has nothing to connect any more.
              steps.show(step.identifier, { on: 'next' });
            }}
          >
            {t('graph.connect')}
          </Button>
        </>
      )}
    </section>
  );
}

/** The words for what the API sends as a code, an identifier or a moment. */
import { useTranslation } from 'react-i18next';

import { useMe } from '../app/use-me.js';
import { currentLocale } from '../i18n/i18n.js';
import { formatDate } from '../lib/format.js';
import { stateOf } from '../workflow-graph/run-graph.js';

import type { NodeRun, RunSummary, WorkflowSummary } from './workflow-queries.js';

/** The text of a code of `group`, or `undefined`: the API can know one that this page does not. */
function useLabelOf(group: 'reason' | 'step.type'): (code: string) => string | undefined {
  const { t } = useTranslation('workflows');
  const labels = t(group, { returnObjects: true }) as unknown as Readonly<Record<string, string>>;
  // Not `t` with the code: `constructor` would find something that is not a text.
  return (code) => (Object.hasOwn(labels, code) ? labels[code] : undefined);
}

/** Why something failed. A code is never shown. */
export function useReasonText(): (reason: string | null) => string {
  const { t } = useTranslation('workflows');
  const labelOf = useLabelOf('reason');
  return (reason) => (reason === null ? undefined : labelOf(reason)) ?? t('unknownReason');
}

export function useStepType(): (type: string) => string | undefined {
  return useLabelOf('step.type');
}

const WAITS_FOR: Readonly<Partial<Record<NodeRun['type'], 'answer' | 'run'>>> = {
  INPUT: 'answer',
  EXECUTE_WORKFLOW: 'run',
};

export function useStepState(): (step: NodeRun) => string {
  const { t } = useTranslation('workflows');
  return (step) => {
    const waitsFor = WAITS_FOR[step.type];
    return step.state === 'waiting' && waitsFor !== undefined
      ? t(`step.waitsFor.${waitsFor}`)
      : t(`step.state.${stateOf(step)}`);
  };
}

export function useDateText(): (moment: string) => string {
  const { i18n } = useTranslation('workflows');
  return (moment) => formatDate(moment, currentLocale(i18n));
}

/** The API does not give every name, and the app only knows the one of who is signed in. */
export function usePersonName(): (
  person: { readonly id: string; readonly name?: string | null } | null,
) => string {
  const { t } = useTranslation('workflows');
  const me = useMe();
  return (person) =>
    me !== undefined && person?.id === me.user.id
      ? me.user.name
      : (person?.name ?? t('someoneElse'));
}

/** Who or what started a run. */
export function useStarterText(): (run: RunSummary) => string {
  const { t } = useTranslation('workflows');
  const nameOf = usePersonName();
  return ({ triggerType, launchedBy }) =>
    triggerType === 'manual'
      ? t('run.startedBy.person', { name: nameOf(launchedBy) })
      : t(`run.startedBy.${triggerType}`);
}

/** Nobody can start it, and nothing says that it starts by itself. */
export function isUnpublished({ triggers, management }: WorkflowSummary): boolean {
  if (management === null || triggers.length > 0) return false;
  return management.triggerTypes.every((type) => type === 'manual');
}

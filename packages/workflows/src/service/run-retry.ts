/** Whether a run can be tried again, and what it would repeat (007 design D2). */
import type { WorkflowDefinition } from '../definition/parse.js';
import { parseDefinition } from '../definition/parse.js';
import { isRepeated, mayRepeatRequest } from '../engine/repeat.js';
import type { NodeRunRow, RunWithVersionRow } from '../persistence/runs-repository.js';

const MAX_RETRIES = 10;
/** The same would happen again. */
const HOPELESS: readonly (string | null)[] = ['chain_too_long', 'definition_invalid'];

export type RetryRefusal =
  | 'not_failed'
  /** The run that called it is the one to try again. */
  | 'called_by_another'
  | 'not_possible'
  | 'old_version'
  | 'not_published'
  | 'too_many'
  | 'too_late'
  | 'not_concluded'
  /** A run that one of the steps called did not end. */
  | 'called_run_open';

export interface RepeatedStep {
  readonly node: string;
  /** Its receiver may have the request already. */
  readonly mayRepeatRequest: boolean;
}

export interface RetryPlan {
  readonly refusal: RetryRefusal | null;
  /** In the order in which they started. */
  readonly steps: RepeatedStep[];
}

/** Undefined for one that a later version of Tayzu does not accept. */
function readOwnDefinition({ definition }: RunWithVersionRow) {
  try {
    return parseDefinition(definition);
  } catch {
    return undefined;
  }
}

function lastTriesOf(tries: readonly NodeRunRow[]): readonly NodeRunRow[] {
  const last = new Map(tries.map(({ node }) => [node, 0]));
  for (const { node, attempt } of tries) last.set(node, Math.max(attempt, last.get(node) ?? 0));
  return tries.filter(({ node, attempt }) => attempt === last.get(node));
}

function refusalOf(
  run: RunWithVersionRow,
  definition: WorkflowDefinition | undefined,
  repeated: readonly NodeRunRow[],
): RetryRefusal | null {
  if (run.state !== 'failed') return 'not_failed';
  if (run.trigger_type === 'workflow') return 'called_by_another';
  if (definition === undefined || HOPELESS.includes(run.reason)) return 'not_possible';
  if (run.version !== run.current_version) return 'old_version';
  const trigger = definition.nodes.find(({ identifier }) => identifier === run.trigger);
  if (trigger === undefined || !('published' in trigger.config) || !trigger.config.published) {
    return 'not_published';
  }
  if (run.retries >= MAX_RETRIES) return 'too_many';
  if (run.is_too_late) return 'too_late';
  if (!run.concluded) return 'not_concluded';
  return repeated.some((step) => step.calls_open_run) ? 'called_run_open' : null;
}

/** `tries` are all of the run. */
export function planRetry(run: RunWithVersionRow, tries: readonly NodeRunRow[]): RetryPlan {
  const definition = readOwnDefinition(run);
  const nodes = new Map(definition?.nodes.map((node) => [node.identifier, node]));
  const repeated = lastTriesOf(tries).flatMap((step) => {
    const node = nodes.get(step.node);
    return node && isRepeated(node.config, step) ? [{ node, step }] : [];
  });
  return {
    refusal: refusalOf(
      run,
      definition,
      repeated.map(({ step }) => step),
    ),
    steps: repeated.map(({ node, step }) => ({
      node: node.identifier,
      mayRepeatRequest: mayRepeatRequest(node, step),
    })),
  };
}

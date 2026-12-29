/** The nodes that join workflows: calling one, being called, and starting at its end (055 design D3, D4). */
import { readUserInputs, type UserInputs } from './inputs.js';
import { MAX_WAIT_MINUTES } from './input-node.js';
import {
  childPath,
  IDENTIFIER_PATTERN,
  mapNamed,
  readBoolean,
  readChoice,
  readInteger,
  readList,
  readMatch,
  readStructure,
  refuse,
} from './read.js';
import { readTemplateValue, type TemplateValue } from './values.js';

const DEFAULT_WAIT_MINUTES = 24 * 60;
const RUN_RESULTS = ['SUCCESS', 'FAILED', 'CANCELLED'] as const;
/** What the node that calls has beside the output of the called run. */
const OWN_OUTPUTS = ['workflowRunIdentifier', 'status', 'error'];

export type RunResult = (typeof RUN_RESULTS)[number];

export interface ExecuteWorkflowConfig {
  readonly type: 'EXECUTE_WORKFLOW';
  readonly workflowIdentifier: string;
  readonly triggerIdentifier: string;
  readonly input: Readonly<Record<string, TemplateValue>>;
  readonly wait: boolean;
  readonly onFailure: 'terminate' | 'continue';
  /** Only when it waits. */
  readonly timeoutMinutes?: number;
}

export interface WorkflowTriggerConfig {
  readonly type: 'WORKFLOW_TRIGGER';
  readonly published: boolean;
  readonly userInputs?: UserInputs;
  /** What the caller gets, from the outputs of the whole run. */
  readonly output: Readonly<Record<string, TemplateValue>>;
}

export interface RunConcludedTriggerConfig {
  readonly type: 'WORKFLOW_RUN_CONCLUDED_TRIGGER';
  readonly published: boolean;
  readonly workflowIdentifier: string;
  readonly results: readonly RunResult[];
}

const readValues = (value: unknown, path: string) =>
  mapNamed(value ?? {}, path, (item, at) => readTemplateValue(item, at, { secrets: false }));

export function readExecuteWorkflow(value: unknown, path: string): ExecuteWorkflowConfig {
  const config = readStructure(value, path, [
    'type',
    'workflowIdentifier',
    'triggerIdentifier',
    'input',
    'wait',
    'onFailure',
    'timeoutMinutes',
  ]);
  const wait = readBoolean(config.wait, `${path}/wait`, true);
  for (const key of ['onFailure', 'timeoutMinutes'] as const) {
    if (!wait && config[key] !== undefined) refuse(`${path}/${key}`, 'Is only for one that waits');
  }
  return {
    type: 'EXECUTE_WORKFLOW',
    workflowIdentifier: readMatch(
      config.workflowIdentifier,
      `${path}/workflowIdentifier`,
      IDENTIFIER_PATTERN,
    ),
    triggerIdentifier: readMatch(
      config.triggerIdentifier,
      `${path}/triggerIdentifier`,
      IDENTIFIER_PATTERN,
    ),
    input: readValues(config.input, `${path}/input`),
    wait,
    onFailure: readChoice(
      config.onFailure,
      `${path}/onFailure`,
      ['terminate', 'continue'],
      'terminate',
    ),
    ...(wait && {
      timeoutMinutes: readInteger(config.timeoutMinutes, `${path}/timeoutMinutes`, {
        from: 1,
        to: MAX_WAIT_MINUTES,
        byDefault: DEFAULT_WAIT_MINUTES,
      }),
    }),
  };
}

export function readWorkflowTrigger(value: unknown, path: string): WorkflowTriggerConfig {
  const { published, userInputs, output } = readStructure(value, path, [
    'type',
    'published',
    'userInputs',
    'output',
  ]);
  const at = `${path}/output`;
  const values = readValues(output, at);
  const own = OWN_OUTPUTS.find((name) => Object.hasOwn(values, name));
  if (own !== undefined) refuse(childPath(at, own), 'Is a name that the platform writes');
  return {
    type: 'WORKFLOW_TRIGGER',
    published: readBoolean(published, `${path}/published`, true),
    ...(userInputs !== undefined && {
      userInputs: readUserInputs(userInputs, `${path}/userInputs`, { isLive: true }),
    }),
    output: values,
  };
}

export function readRunConcludedTrigger(value: unknown, path: string): RunConcludedTriggerConfig {
  const { published, workflowIdentifier, results } = readStructure(value, path, [
    'type',
    'published',
    'workflowIdentifier',
    'results',
  ]);
  const at = `${path}/results`;
  const seen = new Set<RunResult>();
  for (const [index, item] of readList(results ?? RUN_RESULTS, at).entries()) {
    const result = readChoice(item, childPath(at, index), RUN_RESULTS);
    if (seen.has(result)) refuse(childPath(at, index), 'Is already there');
    seen.add(result);
  }
  if (seen.size === 0) refuse(at, 'Must have at least one result');
  return {
    type: 'WORKFLOW_RUN_CONCLUDED_TRIGGER',
    published: readBoolean(published, `${path}/published`, true),
    workflowIdentifier: readMatch(
      workflowIdentifier,
      `${path}/workflowIdentifier`,
      IDENTIFIER_PATTERN,
    ),
    results: [...seen],
  };
}

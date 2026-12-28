/**
 * Unit tests for task 6.1 of 006-workflow-engine-core (design D3, D8): the condition, with the real jq.
 */
import { createJqRunner, type JqRunner } from '@tayzu/expressions';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graph, link, trigger, webhook } from '../definition/__fixtures__/definition.js';
import type { ConditionConfig, WorkflowNode } from '../definition/nodes.js';
import { parseDefinition } from '../definition/parse.js';
import { type NodeContext, NodeFailure, type NodeResult } from '../engine/node-executor.js';
import { createEvaluate } from '../engine/node-output.js';
import { planRun } from '../engine/plan.js';
import type { LoadedRun } from '../engine/run-store.js';
import { conditionExecutor } from './condition.js';

let jq: JqRunner;

beforeAll(() => {
  jq = createJqRunner();
});

afterAll(async () => {
  await jq.close();
});

/** `check` has these outlets, in order, and each leads to a node of its own. */
function definitionOf(outlets: Readonly<Record<string, string>>) {
  const names = Object.keys(outlets);
  const config = {
    type: 'CONDITION',
    outlets: Object.entries(outlets).map(([identifier, expression]) => ({
      identifier,
      expression,
    })),
  };
  return parseDefinition(
    graph(
      [
        trigger('form'),
        { identifier: 'check', config },
        ...names.map((name) => webhook(`to-${name}`)),
      ],
      [
        link('form', 'check'),
        ...names.map((name) => link('check', `to-${name}`, { sourceOutletIdentifier: name })),
      ],
    ),
  );
}

/** What it decides with the input `replicas: 3`. */
async function decide(outlets: Readonly<Record<string, string>>): Promise<NodeResult> {
  const node = definitionOf(outlets).nodes.find(({ identifier }) => identifier === 'check');
  const context: NodeContext = {
    run: {} as LoadedRun,
    nodeRunId: 'node-run-1',
    webhookId: 'node-run-1',
    since: new Date(0),
    evaluate: createEvaluate(jq, {
      outputs: { trigger: { replicas: 3 } },
      workflowNodeRun: { id: 'node-run-1', identifier: 'check' },
    }),
    signal: new AbortController().signal,
  };
  try {
    return await conditionExecutor.start(node as WorkflowNode<ConditionConfig>, context);
  } catch (error: unknown) {
    // The engine reads both in the same way.
    if (error instanceof NodeFailure) return { state: 'failed', reason: error.reason };
    throw error;
  }
}

const chose = (outlet: string) => ({ state: 'succeeded', output: { outlet }, outlet });

describe('6.1 the condition', () => {
  it('can execute again', () => {
    expect(conditionExecutor.repeatable).toBe(true);
  });

  it('No outlet matches: that path ends and the run can succeed', async () => {
    const outlets = { many: '.outputs.trigger.replicas > 5', none: 'false' };

    const result = await decide(outlets);

    expect(result).toMatchObject({ state: 'succeeded', output: { outlet: null } });
    expect((result as { readonly outlet?: string }).outlet).toBeUndefined();
    const progress = new Map([['check', { state: 'done' }]] as const);
    expect(planRun(definitionOf(outlets), 'form', progress)).toEqual({ ready: [], finished: true });
  });

  it('chooses the first of two that are true, in the order of the definition', async () => {
    const some = '.outputs.trigger.replicas > 1';

    expect(await decide({ no: 'false', z: some, a: 'true' })).toEqual(chose('z'));
    expect(await decide({ no: 'false', a: 'true', z: some })).toEqual(chose('a'));
  });

  it.each(['1', '"true"', '{}', '[true]', 'null', 'empty'])(
    'only true is true: %s is not',
    async (expression) => {
      expect(await decide({ almost: expression, yes: 'true' })).toEqual(chose('yes'));
    },
  );

  it('one that fails before one is true fails the node', async () => {
    const failed = { state: 'failed', reason: 'expression_failed' };

    expect(await decide({ broken: 'error("no")', yes: 'true' })).toMatchObject(failed);
    expect(await decide({ no: 'false', broken: 'error("no")' })).toMatchObject(failed);
  });

  it('one that fails after one is true does not matter', async () => {
    expect(await decide({ yes: 'true', broken: 'error("no")' })).toEqual(chose('yes'));
  });
});

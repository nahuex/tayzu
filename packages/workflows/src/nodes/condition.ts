/** Chooses the first outlet that gives `true` (006 design D3). */
import type { ConditionConfig } from '../definition/nodes.js';
import { type NodeExecutor, NodeFailure } from '../engine/node-executor.js';

export const conditionExecutor: NodeExecutor<ConditionConfig> = {
  repeatable: true,
  async start({ config }, { evaluate }) {
    const results = await evaluate(config.outlets.map(({ expression }) => expression.code));
    for (const { identifier, expression } of config.outlets) {
      const result = results.get(expression.code);
      if (!result?.ok) throw new NodeFailure('expression_failed');
      if (result.value === true) {
        return { state: 'succeeded', outlet: identifier, output: { outlet: identifier } };
      }
    }
    return { state: 'succeeded', output: { outlet: null } };
  },
};

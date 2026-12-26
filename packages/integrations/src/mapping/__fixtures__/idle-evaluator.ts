/** A process that uses an evaluator and does not close it. It must end by itself. */
import { createEvaluator } from '../evaluator.js';
import { parseMapping } from '../parse.js';

const { resources } = parseMapping(
  {
    resources: [
      {
        kind: 'repository',
        selector: { query: 'true' },
        port: { entity: { mappings: { identifier: '.name', blueprint: '"service"' } } },
      },
    ],
  },
  { kinds: ['repository'] },
);
const [resource] = resources;
if (resource === undefined) throw new Error('the mapping has no resource');
const [result] = await createEvaluator().evaluate(resource, [{ name: 'api' }]);
process.stdout.write(result?.entities[0]?.identifier ?? 'nothing');

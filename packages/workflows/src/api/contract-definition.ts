/**
 * The oRPC contract of the workflows (006 design D12). It imports only `@orpc/contract`, `zod` and
 * the contract of the catalog, so a browser can use it; its document is in `./contract.ts`.
 *
 * The objects are strict, so an unknown field is an error. The service checks the rest of an input,
 * with its own codes. No input says who calls or for which tenant: `contract:check` fails if one does.
 */
import { oc, type ContractRouterClient } from '@orpc/contract';
import { markHighRisk, queryIntegerSchema } from '@tayzu/catalog/contract';
import { z } from 'zod';

const triggerTypeSchema = z.enum(['manual', 'event', 'schedule']);

const launchInputSchema = z.strictObject({
  identifier: z.string(),
  /** As a property of the catalog. */
  definition: z.record(z.string(), z.unknown()),
  description: z.string().nullable(),
  required: z.boolean(),
  reference: z
    .union([
      z.strictObject({ type: z.literal('entity'), blueprint: z.string() }),
      z.strictObject({ type: z.enum(['user', 'team']) }),
    ])
    .nullable(),
});

const managementSchema = z.strictObject({
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastProblem: z.unknown(),
  skippedEvents: z.number().int(),
});

const workflowSummarySchema = z.strictObject({
  identifier: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  icon: z.string().nullable(),
  /** The published ones that the caller may launch. */
  triggers: z.array(
    z.strictObject({
      identifier: z.string(),
      title: z.string().nullable(),
      inputs: z.array(launchInputSchema),
    }),
  ),
  /** Null for who may not see the definition. */
  management: managementSchema.extend({ triggerTypes: z.array(triggerTypeSchema) }).nullable(),
});

const workflowDetailSchema = managementSchema.extend({
  identifier: z.string(),
  title: z.string(),
  definition: z.record(z.string(), z.unknown()),
});

const runSummarySchema = z.strictObject({
  id: z.string(),
  workflow: z.string(),
  workflowTitle: z.string(),
  version: z.number().int(),
  trigger: z.string(),
  triggerType: triggerTypeSchema,
  state: z.enum(['queued', 'running', 'waiting', 'succeeded', 'failed']),
  reason: z.string().nullable(),
  failedNode: z.string().nullable(),
  launchedBy: z.strictObject({ type: z.string(), id: z.string() }).nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});

const nodeRunSchema = z.strictObject({
  node: z.string(),
  title: z.string().nullable(),
  type: z.string(),
  attempt: z.number().int(),
  state: z.enum(['started', 'waiting', 'succeeded', 'failed']),
  output: z.unknown(),
  outlet: z.string().nullable(),
  request: z.unknown(),
  reason: z.string().nullable(),
  deadline: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
});

const runDetailSchema = runSummarySchema.extend({
  triggerOutput: z.unknown(),
  nodes: z.array(nodeRunSchema),
});

const personSchema = z.strictObject({ type: z.string(), id: z.string() });

const secretDatesSchema = z.strictObject({
  createdAt: z.string(),
  createdBy: personSchema,
  updatedAt: z.string(),
  updatedBy: personSchema,
});

const secretSummarySchema = secretDatesSchema.extend({ name: z.string() });

const secretInputSchema = z.strictObject({ name: z.string() });

const workflowInputSchema = z.strictObject({ workflow: z.string() });

export const workflowsContract = oc.router({
  workflows: {
    list: oc
      .route({ method: 'GET', path: '/v1/workflows' })
      .input(z.strictObject({ workflow: z.string().optional(), cursor: z.string().optional() }))
      .output(
        z.strictObject({ items: z.array(workflowSummarySchema), cursor: z.string().optional() }),
      ),
    get: oc
      .route({ method: 'GET', path: '/v1/workflows/{workflow}' })
      .input(workflowInputSchema)
      .output(workflowDetailSchema),
    // The definition stays unknown: the operation checks its size before its shape.
    create: oc
      .route({ method: 'POST', path: '/v1/workflows', spec: markHighRisk })
      .input(z.strictObject({ definition: z.unknown() }))
      .output(workflowDetailSchema),
    update: oc
      .route({ method: 'PUT', path: '/v1/workflows/{workflow}', spec: markHighRisk })
      .input(
        workflowInputSchema.extend({ definition: z.unknown(), expectedVersion: z.number().int() }),
      )
      .output(workflowDetailSchema),
    delete: oc
      .route({ method: 'DELETE', path: '/v1/workflows/{workflow}', spec: markHighRisk })
      .input(workflowInputSchema)
      .output(z.void()),
    run: oc
      .route({ method: 'POST', path: '/v1/workflows/{workflow}/runs' })
      .input(workflowInputSchema.extend({ trigger: z.string(), inputs: z.unknown().optional() }))
      .output(runSummarySchema),
    listRuns: oc
      .route({ method: 'GET', path: '/v1/workflow-runs' })
      .input(
        z.strictObject({
          workflow: z.string().optional(),
          pageSize: queryIntegerSchema.optional(),
          cursor: z.string().optional(),
        }),
      )
      .output(z.strictObject({ items: z.array(runSummarySchema), cursor: z.string().optional() })),
    getRun: oc
      .route({ method: 'GET', path: '/v1/workflow-runs/{run}' })
      .input(z.strictObject({ run: z.string() }))
      .output(runDetailSchema),
  },
  workflowSecrets: {
    list: oc
      .route({ method: 'GET', path: '/v1/workflow-secrets' })
      .input(z.strictObject({}))
      .output(
        z.strictObject({
          items: z.array(secretSummarySchema),
          /** Null when the requests go without a signature. */
          signingKey: secretDatesSchema.nullable(),
          /** False in an environment that cannot save them. */
          available: z.boolean(),
        }),
      ),
    set: oc
      .route({ method: 'PUT', path: '/v1/workflow-secrets/{name}', spec: markHighRisk })
      .input(secretInputSchema.extend({ value: z.string() }))
      .output(secretSummarySchema),
    delete: oc
      .route({ method: 'DELETE', path: '/v1/workflow-secrets/{name}', spec: markHighRisk })
      .input(secretInputSchema)
      .output(z.void()),
    /** The only answer that has the key. */
    rotateSigningKey: oc
      .route({ method: 'POST', path: '/v1/workflow-signing-key', spec: markHighRisk })
      .input(z.strictObject({}))
      .output(z.strictObject({ key: z.string() })),
  },
});

/** The typed client of `workflowsContract`, as that of the integrations. Type-only. */
export type WorkflowsContractClient = ContractRouterClient<typeof workflowsContract>;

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

/** In a query everything is a text. */
const queryBooleanSchema = z.preprocess(
  (raw) => (raw === 'true' ? true : raw === 'false' ? false : raw),
  z.boolean(),
);

const triggerTypeSchema = z.enum(['manual', 'event', 'schedule', 'workflow', 'run']);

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
  /** Of the list of an entity. */
  sort: z
    .strictObject({
      field: z.enum(['identifier', 'title', 'updatedAt']),
      order: z.enum(['asc', 'desc']),
    })
    .nullable(),
});

const managementSchema = z.strictObject({
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastProblem: z.unknown(),
  skippedEvents: z.number().int(),
});

const launchTriggerSchema = z.strictObject({
  identifier: z.string(),
  title: z.string().nullable(),
  inputs: z.array(launchInputSchema),
  /** Whether something of the form is only known with what is written: `getForm` says it. */
  isLive: z.boolean(),
  /** Its pages, or null when it is only one. */
  steps: z.array(z.strictObject({ title: z.string(), order: z.array(z.string()) })).nullable(),
  offers: z.array(
    z.discriminatedUnion('on', [
      z.strictObject({ on: z.literal('entity'), blueprint: z.string(), input: z.string() }),
      z.strictObject({ on: z.literal('create'), blueprint: z.string() }),
    ]),
  ),
  /** Whether it is in the list of the workflows for who only launches. */
  isListed: z.boolean(),
  variant: z.enum(['default', 'alert']),
  /** Of the button that opens the form, and of the one that launches. */
  openText: z.string().nullable(),
  launchText: z.string().nullable(),
});

const workflowSummarySchema = z.strictObject({
  identifier: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  icon: z.string().nullable(),
  /** The published ones that the caller may launch. */
  triggers: z.array(launchTriggerSchema),
  /** Null for who may not see the definition. */
  management: managementSchema
    .extend({
      triggerTypes: z.array(triggerTypeSchema),
      /** The blueprints whose entities it writes. */
      writesTo: z.array(z.string()).readonly(),
    })
    .nullable(),
});

const workflowDetailSchema = managementSchema.extend({
  identifier: z.string(),
  title: z.string(),
  definition: z.record(z.string(), z.unknown()),
  /** Every one that starts by hand, published or not, as who launches it sees it. */
  forms: z.array(launchTriggerSchema),
});

const personSchema = z.strictObject({ type: z.string(), id: z.string() });

/** `name` is `null` for who is not a member now, and for a program. */
const namedPersonSchema = personSchema.extend({ name: z.string().nullable() });

const runStateSchema = z.enum(['queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled']);

const runSummarySchema = z.strictObject({
  id: z.string(),
  workflow: z.string(),
  workflowTitle: z.string(),
  version: z.number().int(),
  trigger: z.string(),
  triggerType: triggerTypeSchema,
  state: runStateSchema,
  reason: z.string().nullable(),
  failedNode: z.string().nullable(),
  launchedBy: personSchema.nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  /** With `running`, its worker did not read it yet. */
  cancelRequestedAt: z.string().nullable(),
  /** How many times it was tried again. */
  retries: z.number().int(),
});

const buttonSchema = z.strictObject({
  identifier: z.string(),
  label: z.string(),
  variant: z.enum(['primary', 'secondary', 'danger']),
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
  /** What it asks to people, and to whom. */
  asks: z
    .strictObject({
      description: z.string(),
      buttons: z.array(buttonSchema),
      responders: z.strictObject({
        roles: z.array(z.string()),
        users: z.array(z.string()),
        teams: z.array(z.string()),
      }),
      allowLauncher: z.boolean(),
    })
    .nullable(),
  /** The oldest first. */
  responses: z.array(
    z.strictObject({
      button: z.string(),
      inputs: z.unknown(),
      responder: namedPersonSchema,
      respondedAt: z.string(),
    }),
  ),
  /** The run that it called. */
  calledRun: z.string().nullable(),
  /** Only `https`. A person sees the whole address. */
  links: z.array(z.string()),
  /** The one that it wrote. */
  entity: z.strictObject({ blueprint: z.string(), identifier: z.string() }).nullable(),
});

/** What people read of a definition, for who can see the run: never a configuration. */
const runGraphSchema = z.strictObject({
  steps: z.array(
    z.strictObject({ node: z.string(), title: z.string().nullable(), type: z.string() }),
  ),
  connections: z.array(
    z.strictObject({
      source: z.string(),
      target: z.string(),
      outlet: z.string().nullable(),
      outletTitle: z.string().nullable(),
      fallback: z.boolean(),
    }),
  ),
});

const runDetailSchema = runSummarySchema.extend({
  triggerOutput: z.unknown(),
  /** A program started it, or made the change that did, and nothing says for whom. */
  unknownCause: z.boolean(),
  /** The run that called it. */
  calledBy: z.string().nullable(),
  cancelledBy: namedPersonSchema.nullable(),
  /** The caller may, and nobody did it yet. */
  canCancel: z.boolean(),
  /** Null when it did not fail, or the caller may not. */
  retry: z
    .strictObject({
      /** Why it cannot be now, or null. */
      refusal: z
        .enum([
          'not_failed',
          'called_by_another',
          'not_possible',
          'old_version',
          'not_published',
          'too_many',
          'too_late',
          'not_concluded',
          'called_run_open',
        ])
        .nullable(),
      /** What it would do again. The receiver of a request can have it already. */
      steps: z.array(z.strictObject({ node: z.string(), mayRepeatRequest: z.boolean() })),
    })
    .nullable(),
  /** Every try of each step. */
  nodes: z.array(nodeRunSchema),
  /** Of the version that it runs. Null when this version of Tayzu cannot read it. */
  graph: runGraphSchema.nullable(),
});

const waitingInputSchema = z.strictObject({
  id: z.string(),
  workflow: z.string(),
  workflowTitle: z.string(),
  node: z.string(),
  title: z.string().nullable(),
  /** A plain text: never HTML. */
  description: z.string(),
  inputs: z.array(launchInputSchema),
  buttons: z.array(buttonSchema),
  launchedBy: namedPersonSchema.nullable(),
  unknownCause: z.boolean(),
  waitingSince: z.string(),
  deadline: z.string(),
});

const secretDatesSchema = z.strictObject({
  createdAt: z.string(),
  createdBy: personSchema,
  updatedAt: z.string(),
  updatedBy: personSchema,
});

const secretSummarySchema = secretDatesSchema.extend({ name: z.string() });

const secretInputSchema = z.strictObject({ name: z.string() });

const formSchema = z.strictObject({
  /** In the order of the form. */
  fields: z.array(
    z.strictObject({
      identifier: z.string(),
      visible: z.boolean(),
      disabled: z.boolean(),
      readOnly: z.boolean(),
      /** Absent when it has none. */
      default: z.unknown().optional(),
      /** Null when it is not a list of entities. With `none`, nothing can be chosen. */
      list: z.enum(['all', 'filtered', 'none']).nullable(),
      /** As the search of the entities takes it, only with `filtered`. */
      filter: z.record(z.string(), z.unknown()).nullable(),
      /** Something of it could not be worked out, so nobody can launch. */
      failed: z.boolean(),
      /** What did. Null when nothing did, and for who may not change the workflow. */
      failedOptions: z
        .array(z.enum(['visible', 'disabled', 'readOnly', 'default', 'dataset']))
        .nullable(),
    }),
  ),
  rules: z.array(
    z.strictObject({
      /** From 0, or null for one of the whole form. */
      page: z.number().int().nullable(),
      message: z.string(),
      state: z.enum(['met', 'not_met', 'failed']),
    }),
  ),
});

const runInputSchema = z.strictObject({ run: z.string() });

const workflowInputSchema = z.strictObject({ workflow: z.string() });

export const workflowsContract = oc.router({
  workflows: {
    list: oc
      .route({ method: 'GET', path: '/v1/workflows' })
      .input(
        z.strictObject({
          workflow: z.string().optional(),
          /** A blueprint: only what is offered on its entities, or when one is created. */
          offeredFor: z.string().optional(),
          cursor: z.string().optional(),
        }),
      )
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
    /** How the form is with what is written in it. A launch works it out again. */
    getForm: oc
      .route({ method: 'POST', path: '/v1/workflows/{workflow}/triggers/{trigger}/form' })
      .input(workflowInputSchema.extend({ trigger: z.string(), inputs: z.unknown().optional() }))
      .output(formSchema),
    listRuns: oc
      .route({ method: 'GET', path: '/v1/workflow-runs' })
      .input(
        z.strictObject({
          workflow: z.string().optional(),
          state: runStateSchema.optional(),
          triggerType: triggerTypeSchema.optional(),
          /** Only those that the caller launched. */
          mine: queryBooleanSchema.optional(),
          /** ISO 8601, of when they were created. `to` is not included. */
          from: z.string().optional(),
          to: z.string().optional(),
          pageSize: queryIntegerSchema.optional(),
          cursor: z.string().optional(),
        }),
      )
      .output(z.strictObject({ items: z.array(runSummarySchema), cursor: z.string().optional() })),
    getRun: oc
      .route({ method: 'GET', path: '/v1/workflow-runs/{run}' })
      .input(runInputSchema)
      .output(runDetailSchema),
    /** The oldest first. A cursor also gives what came after the last page. */
    listRunLogs: oc
      .route({ method: 'GET', path: '/v1/workflow-runs/{run}/logs' })
      .input(runInputSchema.extend({ cursor: z.string().optional() }))
      .output(
        z.strictObject({
          items: z.array(
            z.strictObject({
              node: z.string(),
              attempt: z.number().int(),
              at: z.string(),
              level: z.enum(['DEBUG', 'INFO', 'WARN', 'ERROR']),
              source: z.enum(['receiver', 'tayzu']),
              /** A plain text: never HTML. */
              message: z.string(),
            }),
          ),
          cursor: z.string().nullable(),
          hasMore: z.boolean(),
        }),
      ),
    /** The runs that changed an entity, for who can see it. */
    listEntityRuns: oc
      .route({
        method: 'GET',
        path: '/v1/blueprints/{blueprint}/entities/{entity}/workflow-runs',
      })
      .input(z.strictObject({ blueprint: z.string(), entity: z.string() }))
      .output(
        z.strictObject({
          items: z.array(
            z.strictObject({
              workflowTitle: z.string(),
              changedAt: z.string(),
              /** Null for who may not see the run. */
              run: z.strictObject({ id: z.string(), state: runStateSchema }).nullable(),
            }),
          ),
        }),
      ),
    /** At once, or after the step under way. */
    cancelRun: oc
      .route({ method: 'POST', path: '/v1/workflow-runs/{run}/cancellation' })
      .input(runInputSchema)
      .output(runSummarySchema),
    /** Again from what failed: the same run, with one try more. */
    retryRun: oc
      .route({ method: 'POST', path: '/v1/workflow-runs/{run}/attempts' })
      .input(runInputSchema)
      .output(runSummarySchema),
  },
  workflowInputs: {
    /** What waits for the caller, the oldest first. */
    list: oc
      .route({ method: 'GET', path: '/v1/workflow-inputs' })
      .input(z.strictObject({}))
      .output(z.strictObject({ items: z.array(waitingInputSchema) })),
    respond: oc
      .route({ method: 'POST', path: '/v1/workflow-inputs/{request}/responses' })
      .input(
        z.strictObject({
          request: z.string(),
          button: z.string(),
          inputs: z.unknown().optional(),
        }),
      )
      /** Whether the run goes on with it. */
      .output(z.strictObject({ decided: z.boolean() })),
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

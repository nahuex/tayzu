/**
 * The oRPC contract of the integrations (004 design D9). It imports only `@orpc/contract`, `zod` and
 * the contract of the catalog, so a browser can use it; its document is in `./contract.ts`.
 *
 * The objects are strict, so an unknown field is an error. The service checks the rest of an input,
 * with its own codes. No input says who calls or for which tenant: `contract:check` fails if one does.
 */
import { oc, type ContractRouterClient } from '@orpc/contract';
import { markHighRisk, queryIntegerSchema } from '@tayzu/catalog/contract';
import { z } from 'zod';

const problemSchema = z.strictObject({
  kind: z.string(),
  blueprint: z.string().optional(),
  object: z.string().optional(),
  field: z.string().optional(),
  reason: z.string(),
});

const runSchema = z.strictObject({
  id: z.string(),
  type: z.enum(['full']),
  state: z.enum(['queued', 'running', 'succeeded', 'with_problems', 'failed', 'aborted']),
  acceptDeletions: z.boolean(),
  /** By kind of object, and then by result. */
  counts: z.record(z.string(), z.record(z.string(), z.number().int())),
  problems: z.array(problemSchema),
  reason: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});

const integrationSchema = z.strictObject({
  id: z.string(),
  kind: z.enum(['github']),
  title: z.string(),
  accountName: z.string(),
  state: z.enum(['active', 'suspended', 'needs_attention']),
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastRun: runSchema.nullable(),
});

const integrationWithMappingSchema = integrationSchema.extend({
  mapping: z.record(z.string(), z.unknown()),
});

const noInputSchema = z.strictObject({});
const integrationInputSchema = z.strictObject({ integration: z.string() });

export const integrationsContract = oc.router({
  integrations: {
    list: oc
      .route({ method: 'GET', path: '/v1/integrations' })
      .input(noInputSchema)
      .output(
        z.strictObject({
          items: z.array(integrationSchema),
          sources: z.array(z.strictObject({ kind: z.enum(['github']), available: z.boolean() })),
        }),
      ),
    get: oc
      .route({ method: 'GET', path: '/v1/integrations/{integration}' })
      .input(integrationInputSchema)
      .output(integrationWithMappingSchema),
    startConnection: oc
      .route({ method: 'POST', path: '/v1/integrations/github/connection', spec: markHighRisk })
      .input(noInputSchema)
      .output(z.strictObject({ url: z.string() })),
    // Not high risk: its `state` proves the verification of the start.
    finishConnection: oc
      .route({ method: 'POST', path: '/v1/integrations/github/connection/finish' })
      .input(z.strictObject({ state: z.string(), code: z.string(), installationId: z.string() }))
      .output(integrationWithMappingSchema),
    updateMapping: oc
      .route({
        method: 'PUT',
        path: '/v1/integrations/{integration}/mapping',
        spec: markHighRisk,
      })
      // The mapping stays unknown: the operation checks its size before its shape.
      .input(
        integrationInputSchema.extend({ mapping: z.unknown(), expectedVersion: z.number().int() }),
      )
      .output(integrationWithMappingSchema),
    sync: oc
      .route({ method: 'POST', path: '/v1/integrations/{integration}/runs' })
      .input(integrationInputSchema)
      .output(runSchema),
    acceptDeletions: oc
      .route({
        method: 'POST',
        path: '/v1/integrations/{integration}/runs/accept-deletions',
        spec: markHighRisk,
      })
      .input(integrationInputSchema)
      .output(runSchema),
    listRuns: oc
      .route({ method: 'GET', path: '/v1/integrations/{integration}/runs' })
      .input(
        integrationInputSchema.extend({
          pageSize: queryIntegerSchema.optional(),
          cursor: z.string().optional(),
        }),
      )
      .output(z.strictObject({ items: z.array(runSchema), cursor: z.string().optional() })),
    disconnect: oc
      .route({ method: 'DELETE', path: '/v1/integrations/{integration}', spec: markHighRisk })
      .input(integrationInputSchema)
      .output(z.void()),
  },
});

/**
 * The typed client of `integrationsContract`, so that `@tayzu/web` can name it without depending on
 * `@orpc/contract` itself, as that of the catalog. Type-only: no runtime export is added.
 */
export type IntegrationsContractClient = ContractRouterClient<typeof integrationsContract>;

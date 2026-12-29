/** How the form of a manual trigger is with what somebody wrote in it (010 design D1). */
import { isDeepStrictEqual } from 'node:util';

import type { Filter } from '@tayzu/catalog/filter';
import {
  callerMay,
  type CatalogContext,
  checkEntityFilter,
  defineCatalogOperation,
  isCatalogError,
  parseObject,
} from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';

import type { UserInputs } from '../definition/inputs.js';
import type { FormBudget } from './form-budget.js';
import { type Form, type FormField, type FormOption } from './form.js';
import { readSafely } from './launch-inputs.js';
import { workOutForm } from './work-out-form.js';
import { findTrigger, type RunWorkflowInput } from './workflow-launch.js';
import {
  deniedAs,
  readName,
  workflowCheck,
  workflowNotFound,
  type WorkflowServiceOptions,
} from './workflow-operation.js';

export type GetFormInput = RunWorkflowInput;

export interface FormOutput {
  /** In the order of the form. */
  readonly fields: {
    readonly identifier: string;
    readonly visible: boolean;
    readonly disabled: boolean;
    readonly readOnly: boolean;
    readonly default?: unknown;
    /** Null when it is not a list of entities. With `none`, nothing can be chosen. */
    readonly list: 'all' | 'filtered' | 'none' | null;
    readonly filter: Record<string, unknown> | null;
    readonly failed: boolean;
    /** Null when nothing failed, and for who may not change the workflow. */
    readonly failedOptions: FormOption[] | null;
  }[];
  readonly rules: {
    readonly page: number | null;
    readonly message: string;
    readonly state: 'met' | 'not_met' | 'failed';
  }[];
}

function parseFormInput(input: unknown): void {
  const {
    workflow,
    trigger,
    inputs = {},
  } = parseObject(input, '', ['workflow', 'trigger', 'inputs']);
  readName(workflow, '/workflow');
  readName(trigger, '/trigger');
  readSafely(inputs);
}

export function defineFormOperation(
  { pool, authz, forms }: WorkflowServiceOptions,
  budget: FormBudget,
) {
  /** The fields whose filter does not fit their blueprint, with the values that it has now. */
  function readUnfit(
    ctx: CatalogContext,
    inputs: UserInputs | undefined,
    { fields }: Form,
  ): Promise<ReadonlySet<string>> | ReadonlySet<string> {
    const computed = fields.flatMap(({ identifier, filter }) => {
      const { reference, dataset } = inputs?.properties[identifier] ?? {};
      if (!filter || !dataset?.computed.length || reference?.type !== 'entity') return [];
      return [{ identifier, filter, blueprint: reference.blueprint }];
    });
    if (computed.length === 0) return new Set();
    return withTenantTransaction(pool, ctx, async (client) => {
      const unfit = new Set<string>();
      for (const { identifier, filter, blueprint } of computed) {
        const from = { client, tenantId: ctx.tenantId };
        try {
          await checkEntityFilter(from, { blueprint, filter, computed: [] });
        } catch (error: unknown) {
          if (!isCatalogError(error)) throw error;
          unfit.add(identifier);
        }
      }
      return unfit;
    });
  }

  return defineCatalogOperation<GetFormInput, FormOutput>({
    name: 'getForm',
    spanPrefix: 'workflows',
    pool,
    authz,
    validateInput: parseFormInput,
    authorization: ({ input }) => workflowCheck('execute', input.workflow),
    loadAttributes: async ({ ctx, client, input }) =>
      (await findTrigger(client, ctx, input))?.attributes,
    mapError: deniedAs(workflowNotFound),
    compose: async ({ ctx, input, authorizedAttributes }) => {
      budget.spend(ctx);
      const found = await withTenantTransaction(pool, ctx, (client) =>
        findTrigger(client, ctx, input),
      );
      if (found === undefined || !isDeepStrictEqual(found.attributes, authorizedAttributes)) {
        throw workflowNotFound();
      }
      const { published, userInputs } = found.trigger.config;
      const mayUpdate = () => callerMay(authz, ctx, workflowCheck('update', input.workflow));
      if (!published && !(await mayUpdate())) throw workflowNotFound();

      const question = {
        inputs: userInputs,
        given: input.inputs ?? {},
        email: ctx.principal?.userIdentifier ?? null,
      };
      const form = await workOutForm(question, (work) => forms.use(ctx.tenantId, work));
      const unfit = await readUnfit(ctx, userInputs, form);
      const seesWhy = form.fields.some(({ failed }) => failed.length > 0) && (await mayUpdate());
      return {
        fields: form.fields.map((field) =>
          toFieldOutput(field, {
            isEntity: userInputs?.properties[field.identifier]?.reference?.type === 'entity',
            isUnfit: unfit.has(field.identifier),
            seesWhy,
          }),
        ),
        rules: form.rules.map((rule) => ({ ...rule })),
      };
    },
  });
}

function toFieldOutput(
  { failed, filter, ...field }: FormField,
  { isEntity, isUnfit, seesWhy }: { isEntity: boolean; isUnfit: boolean; seesWhy: boolean },
): FormOutput['fields'][number] {
  const list = isUnfit ? 'none' : listOf(filter);
  return {
    ...field,
    list: isEntity ? list : null,
    filter: list === 'filtered' ? { ...filter } : null,
    failed: failed.length > 0,
    failedOptions: seesWhy ? [...failed] : null,
  };
}

function listOf(filter: Filter | null | undefined): 'all' | 'filtered' | 'none' {
  if (filter === undefined) return 'all';
  return filter === null ? 'none' : 'filtered';
}

/**
 * The form of a launch, worked out again with no connection and no lock (010 design D1, D4, D5).
 * What the page said before does not count.
 */
import { type CatalogErrorIssue, isCatalogError, type MatchQuery } from '@tayzu/catalog/pipeline';
import type { CatalogError } from '@tayzu/catalog';

import { isLiveForm, type UserInputs } from '../definition/inputs.js';
import { childPath } from '../definition/read.js';
import { countFormRefusals } from '../telemetry/instruments.js';
import { effectiveInputs, type Form, type FormQuestion } from './form.js';
import {
  inputInvalid,
  type LaunchInputs,
  readLaunchInputs,
  REFERENCE_IS_MISSING,
} from './launch-inputs.js';
import { type UseRunner, workOutForm } from './work-out-form.js';

const PATH = '/inputs';

export type RefusalReason = 'hidden' | 'read_only' | 'rule' | 'dataset';

export type LaunchForm =
  | { readonly state: 'ready'; readonly inputs: LaunchInputs }
  | { readonly state: 'refused'; readonly error: CatalogError };

/** A form that is ready, and what it was worked out from. */
export interface WorkedOutForm {
  readonly workflowId: string;
  readonly version: number;
  readonly inputs: LaunchInputs;
}

/** Whether `form` is the one of `workflow`, as it is now, or there is none to work out. */
export function isCurrent(
  form: WorkedOutForm | undefined,
  { id, version }: { readonly id: string; readonly version: number },
  inputs: UserInputs | undefined,
): boolean {
  if (!isLiveForm(inputs)) return form === undefined;
  // One that was deleted and made again can have the same version.
  return form?.workflowId === id && form.version === version;
}

export interface LaunchFormOptions {
  /** False when a node of a run asks for it. */
  readonly isOperation?: boolean;
  readonly use: UseRunner;
  /** Those that pass, of the ones that whoever launches can see. */
  readonly match: (query: MatchQuery) => Promise<ReadonlySet<string>>;
}

/** Throws when the form cannot be worked out: nothing starts with a guess. */
function assertWorkedOut({ failure, fields, rules }: Form): void {
  if (failure === null) return;
  const message = 'Could not be worked out';
  throw inputInvalid([
    ...fields
      .filter(({ failed }) => failed.length > 0)
      .map(({ identifier }) => ({ path: childPath(PATH, identifier), message })),
    ...(rules.some(({ state }) => state === 'failed') ? [{ path: PATH, message }] : []),
  ]);
}

/** A value that does not fit the property of a filter: as if no entity had it. */
async function matchOrNone(
  match: LaunchFormOptions['match'],
  query: MatchQuery,
): Promise<ReadonlySet<string>> {
  try {
    return await match(query);
  } catch (error: unknown) {
    if (isCatalogError(error) && error.code === 'CATALOG_VALIDATION_FAILED') return new Set();
    throw error;
  }
}

async function notInTheirList(
  { fields }: Form,
  { references }: LaunchInputs,
  match: LaunchFormOptions['match'],
): Promise<readonly CatalogErrorIssue[]> {
  const issues: CatalogErrorIssue[] = [];
  for (const { identifier, filter } of fields) {
    if (filter === undefined) continue;
    const at = childPath(PATH, identifier);
    const chosen = references.filter(({ path }) => path === at || path.startsWith(`${at}/`));
    const [first] = chosen;
    if (first?.reference.type !== 'entity') continue;
    const { blueprint } = first.reference;
    const identifiers = chosen.map((reference) => reference.identifier);
    const passed =
      filter === null
        ? new Set<string>()
        : await matchOrNone(match, { blueprint, filter, identifiers });
    // The same as one that does not exist, or it would say what an entity has.
    issues.push(
      ...chosen
        .filter((reference) => !passed.has(reference.identifier))
        .map(({ path }) => ({ path, message: REFERENCE_IS_MISSING })),
    );
  }
  return issues;
}

export async function workOutLaunch(
  question: FormQuestion,
  { isOperation, use, match }: LaunchFormOptions,
): Promise<LaunchForm> {
  const form = await workOutForm(question, use, { isOperation });
  const refuse = (reasons: readonly RefusalReason[], issues: readonly CatalogErrorIssue[]) => {
    countFormRefusals(new Set(reasons));
    return { state: 'refused', error: inputInvalid(issues) } as const;
  };

  if (form.refused.length > 0) {
    return refuse(
      form.refused.map(({ reason }) => reason),
      form.refused.map(({ path, message }) => ({ path, message })),
    );
  }
  assertWorkedOut(form);
  const inputs = readLaunchInputs(effectiveInputs(question.inputs, form), question.given);
  const broken = form.rules.filter(({ state }) => state === 'not_met');
  if (broken.length > 0) {
    return refuse(
      ['rule'],
      broken.map(({ message }) => ({ path: PATH, message })),
    );
  }
  const lost = await notInTheirList(form, inputs, match);
  if (lost.length > 0) return refuse(['dataset'], lost);
  return { state: 'ready', inputs };
}

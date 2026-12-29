/** Works out a form for an operation, and says to the telemetry how it went. */
import { limitExceeded } from '@tayzu/catalog/pipeline';
import { ExpressionError, type JqRunner } from '@tayzu/expressions';

import { tellForm } from '../telemetry/instruments.js';
import { evaluateForm, type Form, type FormQuestion } from './form.js';

/** Gives the runner of the organization. */
export type UseRunner = (work: (jq: JqRunner) => Promise<Form>) => Promise<Form>;

/** Throws when too many wait: that says nothing of the form, and the next time can go well. */
export async function workOutForm(question: FormQuestion, use: UseRunner): Promise<Form> {
  let form: Form | undefined;
  try {
    form = await use((jq) => evaluateForm(question, { jq }));
  } catch (error: unknown) {
    if (!(error instanceof ExpressionError && error.code === 'busy')) throw error;
  }
  tellForm(form ?? { expressions: 0, failure: 'busy' });
  if (form === undefined || form.failure === 'busy') {
    limitExceeded('workflows.forms', 'Too many forms wait');
  }
  return form;
}

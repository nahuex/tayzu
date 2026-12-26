/** What is wrong with a text that was sent, for what is said beside it. */
import { toApiError } from '../api/errors.js';

import { lineOf } from './mapping-yaml.js';
import { TextFaultError, type TextFault } from './text-fault.js';

/**
 * `undefined` when the failure is not about what `text`, the one that was sent, says. `root` is
 * where the API has it, such as `/mapping`.
 */
export function textRefusal(error: unknown, text: string, root: string): TextFault | undefined {
  if (error instanceof TextFaultError) return error.fault;
  const failure = toApiError(error);
  // A limit names no part of the text, so it is not about what it says.
  const issue = failure.kind === 'validation' ? failure.issues[0] : undefined;
  if (issue === undefined) return undefined;
  const pointer = issue.path.startsWith(root) ? issue.path.slice(root.length) : issue.path;
  const line = lineOf(text, pointer);
  return line === undefined ? { kind: 'whole' } : { kind: 'refused', line };
}

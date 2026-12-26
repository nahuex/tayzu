/** What is wrong with the mapping that was sent, for the text beside it. */
import { toApiError } from '../api/errors.js';

import { MappingTextError, lineOf, type MappingFault } from './mapping-yaml.js';

/** `undefined` when the failure is not about what `text`, the one that was sent, says. */
export function mappingRefusal(error: unknown, text: string): MappingFault | undefined {
  if (error instanceof MappingTextError) return error.fault;
  const failure = toApiError(error);
  // A limit names no part of the mapping, so it is not about the text.
  const issue = failure.kind === 'validation' ? failure.issues[0] : undefined;
  if (issue === undefined) return undefined;
  const line = lineOf(text, issue.path.replace(/^\/mapping/, ''));
  return line === undefined ? { kind: 'whole' } : { kind: 'refused', line };
}

/** Why a whole page of objects or a whole check fails (004 design D4). */
import { ExpressionError, type ExpressionErrorCode } from '@tayzu/expressions';

/** A stable code, with no text of jq. The runs store it. */
export type MappingErrorCode = `mapping_${ExpressionErrorCode}`;

export class MappingError extends Error {
  readonly code: MappingErrorCode;

  constructor(code: MappingErrorCode) {
    super('The mapping could not be evaluated');
    this.name = 'MappingError';
    this.code = code;
  }
}

/** Runs `work`, and gives the errors of jq as those of a mapping. */
export async function asMappingError<Value>(work: () => Promise<Value>): Promise<Value> {
  try {
    return await work();
  } catch (error: unknown) {
    throw error instanceof ExpressionError ? new MappingError(`mapping_${error.code}`) : error;
  }
}

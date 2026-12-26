/** The inputs of a manual trigger, checked before there is a run (006 design D5, D12). */
import { CatalogError, parseSafeInput } from '@tayzu/catalog';
import {
  type CatalogErrorIssue,
  compileEntityValidator,
  isCatalogError,
  limitExceeded,
  type PropertyDefinition,
} from '@tayzu/catalog/pipeline';

import type { InputReference, UserInputs } from '../definition/inputs.js';
import { childPath, isStorable } from '../definition/read.js';

const PATH = '/inputs';
/** It is the output of the trigger, so it has the limit of an output (design D8). */
const MAX_BYTES = 256 * 1024;

export interface ReferenceAt {
  readonly path: string;
  readonly reference: InputReference;
  readonly identifier: string;
}

export interface LaunchInputs {
  readonly values: Readonly<Record<string, unknown>>;
  /** What must exist. */
  readonly references: readonly ReferenceAt[];
}

export function inputInvalid(issues: readonly CatalogErrorIssue[]): CatalogError {
  return new CatalogError('WORKFLOW_INPUT_INVALID', 'The inputs are not valid', { issues });
}

/** A `CatalogError` that has no issues is about a limit. */
function asInputInvalid(error: unknown, prefix = ''): unknown {
  if (!isCatalogError(error) || error.issues === undefined) return error;
  return inputInvalid(error.issues.map(({ path, message }) => ({ path: prefix + path, message })));
}

function readSafely(values: unknown): unknown {
  const text = JSON.stringify(values);
  if (Buffer.byteLength(text) > MAX_BYTES) {
    limitExceeded('workflow.maxInputBytes', 'The inputs are too large');
  }
  if (!isStorable(text)) {
    throw inputInvalid([{ path: PATH, message: 'Has a character that cannot be stored' }]);
  }
  try {
    return parseSafeInput(values);
  } catch (error: unknown) {
    throw asInputInvalid(error, PATH);
  }
}

/** The inputs with their defaults, or `WORKFLOW_INPUT_INVALID` with every issue. */
export function readLaunchInputs(
  inputs: UserInputs | undefined,
  values: unknown = {},
): LaunchInputs {
  const given = readSafely(values);
  if (typeof given !== 'object' || given === null || Array.isArray(given)) {
    throw inputInvalid([{ path: PATH, message: 'Must be an object' }]);
  }
  const { properties = {}, required = [] } = inputs ?? {};
  const definitions: Record<string, PropertyDefinition> = {};
  for (const [name, { definition }] of Object.entries(properties)) definitions[name] = definition;

  let complete: Record<string, unknown>;
  try {
    const validator = compileEntityValidator({ properties: definitions, required: [...required] });
    complete = validator.validate(given, PATH);
  } catch (error: unknown) {
    throw asInputInvalid(error);
  }

  const references = Object.entries(properties).flatMap(([name, { reference }]) =>
    reference === undefined ? [] : referencesIn(complete[name], childPath(PATH, name), reference),
  );
  return { values: complete, references };
}

/** `value` is a text or a list of texts: it was checked. */
function referencesIn(value: unknown, path: string, reference: InputReference): ReferenceAt[] {
  if (typeof value === 'string') return [{ path, reference, identifier: value }];
  if (!Array.isArray(value)) return [];
  return value.flatMap((item, index) => referencesIn(item, childPath(path, index), reference));
}

/** Which step the server refused, from the path that it gives (008 design D5). */
import { fieldsOf } from './fields.js';
import { readGraph } from './graph.js';
import { asList, asObject, asText, type Json } from './json.js';

export interface Refusal {
  readonly step: string;
  /** Of the field with the error, in the node. Without one it is about the whole step. */
  readonly field?: readonly string[];
  /** It is about one of its connections. */
  readonly isConnection?: true;
}

const startsWith = (path: readonly string[], start: readonly string[]): boolean =>
  start.every((name, index) => path[index] === name);

/** `pointer`: of the API, such as `/definition/nodes/3/config/url`. */
export function refusalAt(definition: Json, pointer: string): Refusal | undefined {
  const [, root, list, index = '', ...path] = pointer
    .split('/')
    .map((name) => name.replaceAll('~1', '/').replaceAll('~0', '~'));
  if (root !== 'definition' || !/^\d+$/.test(index)) return undefined;
  if (list === 'connections') {
    const connection = asObject(asList(definition['connections'])?.[Number(index)]);
    const step = asText(connection?.['sourceIdentifier']);
    const isThere = readGraph(definition)?.steps.some(({ identifier }) => identifier === step);
    return step === undefined || isThere !== true ? undefined : { step, isConnection: true };
  }
  const node = list === 'nodes' ? asList(definition['nodes'])?.[Number(index)] : undefined;
  const step = asText(asObject(node)?.['identifier']);
  if (step === undefined) return undefined;
  const paths = [['title'], ...(fieldsOf(node) ?? []).map((field) => field.path)];
  // Something missing is refused where it should be, or in the object that should have it.
  const field =
    paths.find((one) => startsWith(path, one)) ??
    paths.find((one) => path.length > 1 && startsWith(one, path));
  return { step, ...(field !== undefined && { field }) };
}

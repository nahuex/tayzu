/**
 * The mapping as YAML (004 design D3 and D12): the page edits a text, and the API gets JSON and
 * answers where an error is with a JSON Pointer, which is a line of that text.
 */
import {
  LineCounter,
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  parseDocument,
  stringify,
  visit,
  type Document,
} from 'yaml';

import { UNSAFE_KEYS, toNullPrototype } from '../lib/untrusted.js';

import { TextFaultError } from './text-fault.js';

export function mappingToText(mapping: unknown): string {
  // Expressions stay on their line, however long they are.
  return stringify(mapping, { lineWidth: 0 });
}

function parse(text: string) {
  const lines = new LineCounter();
  const document = parseDocument(text, { lineCounter: lines });
  return { document, lineAt: (offset: number): number => lines.linePos(offset).line };
}

/** Where a key is that no object may have, or `undefined`. */
function unsafeKeyOffset(document: Document): number | undefined {
  let offset: number | undefined;
  visit(document, {
    Pair: (_index, { key }) => {
      if (!isScalar(key) || !UNSAFE_KEYS.has(String(key.value))) return undefined;
      offset = key.range?.[0] ?? 0;
      return visit.BREAK;
    },
  });
  return offset;
}

/** The line of a key that no object may have, or `undefined`. JSON is YAML too. */
export function unsafeKeyLine(text: string): number | undefined {
  const { document, lineAt } = parse(text);
  const offset = unsafeKeyOffset(document);
  return offset === undefined ? undefined : lineAt(offset);
}

function readDocument(text: string): unknown {
  const { document, lineAt } = parse(text);
  const [error] = document.errors;
  if (error !== undefined) throw new TextFaultError({ kind: 'syntax', line: lineAt(error.pos[0]) });
  const unsafe = unsafeKeyOffset(document);
  if (unsafe !== undefined) throw new TextFaultError({ kind: 'refused', line: lineAt(unsafe) });
  // It throws when its aliases grow too much.
  return toNullPrototype(document.toJS() as unknown);
}

/** The value of `text`, or a `TextFaultError`. */
export function readMapping(text: string): unknown {
  try {
    return readDocument(text);
  } catch (error: unknown) {
    // Too many aliases, or too deep to read.
    throw error instanceof TextFaultError ? error : new TextFaultError({ kind: 'whole' });
  }
}

/** The names of a JSON Pointer. */
function namesOf(pointer: string): readonly string[] {
  return pointer
    .split('/')
    .slice(1)
    .map((name) => name.replaceAll('~1', '/').replaceAll('~0', '~'));
}

/** The part of `node` with that name: where it starts, and its value. */
function childOf(node: unknown, name: string): { start: unknown; value: unknown } | undefined {
  if (isSeq(node)) {
    const item = node.items[Number(name)];
    return item === undefined ? undefined : { start: item, value: item };
  }
  if (!isMap(node)) return undefined;
  const pair = node.items.find(({ key }) => isScalar(key) && String(key.value) === name);
  return pair === undefined ? undefined : { start: pair.key, value: pair.value };
}

/**
 * The line of `text` with the part at `pointer`, or with the nearest one above when it is
 * missing. `undefined` for the whole text.
 */
export function lineOf(text: string, pointer: string): number | undefined {
  const { document, lineAt } = parse(text);
  let node: unknown = document.contents;
  let line: number | undefined;
  for (const name of namesOf(pointer)) {
    if (isAlias(node)) node = node.resolve(document);
    const child = childOf(node, name);
    if (child === undefined) break;
    if (isNode(child.start) && child.start.range) line = lineAt(child.start.range[0]);
    node = child.value;
  }
  return line;
}

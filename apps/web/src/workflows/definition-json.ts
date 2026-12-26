/**
 * The definition of a workflow as JSON (006 design D14). `JSON.parse` does not say on which line it
 * stopped, or says it in another way in each browser, so that line is found here.
 */
import { toNullPrototype } from '../lib/untrusted.js';
import { unsafeKeyLine } from '../settings/mapping-yaml.js';
import { TextFaultError } from '../settings/text-fault.js';

/** Space and then one token, or the end. */
const SPACE = /[ \t\n\r]*/y;
const TOKEN =
  /[{}[\],:]|"(?:[ !#-[\]-\uffff]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;

function matchAt(pattern: RegExp, text: string, at: number): string | undefined {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0];
}

/** What can come next. `first`: a value or a name, or the end of what has just been opened. */
type Expected = 'value' | 'firstValue' | 'name' | 'firstName' | 'colon' | 'next';

/** What can come after `token`, or `undefined` when it cannot be there. It changes `open`. */
function step(expected: Expected, token: string, open: string[]): Expected | undefined {
  const inside = open.at(-1);
  if (token === inside) {
    if (expected !== 'next' && !expected.startsWith('first')) return undefined;
    open.pop();
    return 'next';
  }
  switch (expected) {
    case 'next':
      if (token !== ',' || inside === undefined) return undefined;
      return inside === '}' ? 'name' : 'value';
    case 'colon':
      return token === ':' ? 'value' : undefined;
    case 'name':
    case 'firstName':
      return token.startsWith('"') ? 'colon' : undefined;
    default:
      if (token === '{' || token === '[') {
        open.push(token === '{' ? '}' : ']');
        return token === '{' ? 'firstName' : 'firstValue';
      }
      return /^[}\],:]$/.test(token) ? undefined : 'next';
  }
}

/** The line where `text`, which is not JSON, stops being it. */
function faultLine(text: string): number {
  // What is missing at the end is missing after the last thing that was written.
  const written = text.trimEnd();
  const open: string[] = [];
  let expected: Expected | undefined = 'value';
  let at = 0;
  for (;;) {
    at += matchAt(SPACE, written, at)?.length ?? 0;
    const token = matchAt(TOKEN, written, at);
    expected = token === undefined ? undefined : step(expected, token, open);
    if (token === undefined || expected === undefined) break;
    at += token.length;
  }
  return written.slice(0, at).split('\n').length;
}

export function definitionToText(definition: unknown): string {
  return JSON.stringify(definition, null, 2);
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new TextFaultError({ kind: 'syntax', line: faultLine(text) });
  }
}

/** The value of `text`, or a `TextFaultError`. */
export function readDefinition(text: string): unknown {
  try {
    const definition = parse(text);
    const unsafe = unsafeKeyLine(text);
    if (unsafe !== undefined) throw new TextFaultError({ kind: 'refused', line: unsafe });
    return toNullPrototype(definition);
  } catch (error: unknown) {
    // Too deep to read.
    throw error instanceof TextFaultError ? error : new TextFaultError({ kind: 'whole' });
  }
}

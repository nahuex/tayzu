/**
 * Reads the tokens of a jq expression as jq 1.8 does (004 design D3, D4), to refuse the functions
 * that reach outside the input and the expressions that would change what is around them.
 */

/** Functions and directives that are refused when an expression is saved (004 D4). */
const FORBIDDEN_NAMES: ReadonlySet<string> = new Set([
  'env',
  'ENV',
  'input',
  'inputs',
  'input_filename',
  'debug',
  'stderr',
  'halt',
  'halt_error',
  'import',
  'include',
  'modulemeta',
  'get_search_list',
]);

/** Measured: jq-wasm works with 1,000 levels and breaks with 2,000. */
const MAX_NESTING = 200;

const COMMENT = String.raw`#(?:\\(?:\r\n|[^]|$)|[^\\\n])*`;
const NUMBER = String.raw`(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?`;
const NAME = String.raw`(?:[A-Za-z_]\w*::)*[A-Za-z_]\w*`;

/** One token outside a text. The order matters: `..` comes before a field. */
const TOKEN = new RegExp(
  [
    String.raw`(?<space>[ \t\r\n]+)`,
    `(?<comment>${COMMENT})`,
    String.raw`(?<other>\.\.|${NUMBER}|\.[A-Za-z_]\w*|@\w+)`,
    String.raw`\$(?<variable>${NAME})`,
    `(?<name>${NAME})`,
    '[^]',
  ].join('|'),
  'y',
);

/** One part of a text: characters, the start of an interpolation, an escape, or its end. */
const TEXT_PART = /[^"\\]+|\\\(|\\[^]|["\\]/y;

const CLOSERS: ReadonlyMap<string, string> = new Map([
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
  ['"', '"'],
  ['if', 'end'],
]);
const CLOSING: ReadonlySet<string> = new Set([')', ']', '}', 'end']);

export interface JqSource {
  /** The expression with no comments, so none can hide what follows it. */
  readonly code: string;
  readonly usesForbiddenName: boolean;
  /** It closes everything that it opens, nothing else, and is not too deep for jq. */
  readonly contained: boolean;
  /** Everything in it but spaces and comments. A text is its quotes and its parts. */
  readonly tokens: readonly string[];
}

/** `end` is where the braces that close the expression are, if they are there. */
export interface JqTemplateSource extends JqSource {
  readonly end: number | undefined;
}

export function readJqSource(source: string): JqSource {
  const { code, usesForbiddenName, contained, tokens } = readTokens(source, false);
  return { code, usesForbiddenName, contained, tokens };
}

/** Reads one expression up to the first `}}` that is not inside something it opened (006 D8). */
export function readJqTemplate(source: string): JqTemplateSource {
  return readTokens(source, true);
}

function readTokens(source: string, untilBraces: boolean): JqTemplateSource {
  /** What closes each open part. Inside a text, the last one is `"`. */
  const open: string[] = [];
  const tokens: string[] = [];
  let code = '';
  let position = 0;
  let previous = '';
  let usesForbiddenName = false;
  let contained = true;

  /** Opens or closes a part. It gives false when `token` closes what is not open, or goes too deep. */
  function nest(token: string): boolean {
    if (CLOSING.has(token)) {
      if (open.at(-1) !== token) return false;
      open.pop();
    }
    const closer = CLOSERS.get(token);
    if (closer !== undefined) open.push(closer);
    return open.length <= MAX_NESTING;
  }

  let end: number | undefined;
  while (position < source.length) {
    const canEnd = untilBraces && open.length === 0;
    if (canEnd && source.startsWith('}}', position)) {
      end = position;
      break;
    }
    const inText = open.at(-1) === '"';
    const pattern = inText ? TEXT_PART : TOKEN;
    pattern.lastIndex = position;
    const match = pattern.exec(source);
    if (match === null) throw new Error('A pattern of jq tokens does not match every character');
    let [token] = match;
    // A comment does not hide the end.
    if (canEnd && token.startsWith('#') && token.includes('}}')) {
      token = token.slice(0, token.indexOf('}}'));
    }
    position += token.length;

    if (inText) {
      code += token;
      tokens.push(token);
      if (token === '"') open.pop();
      // The parenthesis of an interpolation is code until it closes.
      else if (token === String.raw`\(`) contained = nest('(') && contained;
      continue;
    }

    const { space, comment, variable, name } = (match.groups ?? {}) as Partial<
      Record<string, string>
    >;
    code += comment === undefined ? token : ' ';
    if (space !== undefined || comment !== undefined) continue;
    tokens.push(token);

    // In an object, a name after `{` or `,` is a key, even a reserved word.
    const isKey = open.at(-1) === '}' && (previous === '{' || previous === ',');
    if (name !== undefined && isKey) {
      previous = 'key';
      continue;
    }
    if (variable === 'ENV') usesForbiddenName = true;
    const lastName = name?.split('::').at(-1);
    if (lastName !== undefined && FORBIDDEN_NAMES.has(lastName)) usesForbiddenName = true;
    contained = nest(token) && contained;
    previous = token;
  }
  return { code, usesForbiddenName, contained: contained && open.length === 0, tokens, end };
}

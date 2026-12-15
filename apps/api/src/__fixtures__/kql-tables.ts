/**
 * The tables a KQL query reads (`046` task 8.1; design D10, Q45), for
 * `apps/api/src/infra-alerts.test.ts`: "a test that every table named in
 * `infra/alerts/*.kql` or `docs/security/incident-log-export.md` has 365/730" (Q45). No
 * Kusto parser runs offline (D11), so this is a small reader of the tabular sources of a
 * query, not of its whole grammar:
 *
 * - the first name of a tabular statement (at the start of the query, after `;`, after
 *   `let <name> =`, or after `{` in a function body), when a pipe, `;`, `}`, `)` or the end
 *   follows it;
 * - a name right after `(` that a pipe follows (`toscalar(AppTraces | count)`,
 *   `materialize(...)`, a join's subquery);
 * - the operands of `union` (after its `kind=`, `withsource=` and `isfuzzy=` options), and
 *   the right side of `join` and `lookup` (after their `kind=` and `hint.*=` options);
 * - `table('Name')`.
 *
 * A name bound by `let` is not a table, and neither is a function call, a keyword or a
 * literal. Comments and string literals are dropped first (a `table('...')` argument is read
 * before). A wildcard operand (`union App*`) is returned as written, so a caller that looks
 * it up in a list of tables finds it missing.
 */

const KEYWORDS: ReadonlySet<string> = new Set([
  'let',
  'set',
  'declare',
  'alias',
  'pattern',
  'restrict',
  'print',
  'range',
  'datatable',
  'externaldata',
  'evaluate',
  'search',
  'find',
  'union',
  'true',
  'false',
  'null',
  'and',
  'or',
  'not',
  'by',
  'on',
  'with',
  'view',
]);

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*\*?$/;

type Token =
  | { readonly kind: 'name'; readonly text: string }
  | { readonly kind: 'punct'; readonly text: string }
  | { readonly kind: 'other'; readonly text: string };

/** `table('X')` and `table("X")` arguments, read before strings are dropped. */
function tableFunctionArguments(text: string): string[] {
  return [...text.matchAll(/\btable\s*\(\s*(?:'([^']*)'|"([^"]*)")\s*\)/g)].map(
    (match) => match[1] ?? match[2] ?? '',
  );
}

/** The query with comments and string literals replaced by a space. */
function stripCommentsAndStrings(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const char = text[i] ?? '';
    const next = text[i + 1] ?? '';
    if (char === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (text.startsWith('```', i)) {
      const end = text.indexOf('```', i + 3);
      i = end === -1 ? text.length : end + 3;
      out += ' ""';
      continue;
    }
    const verbatim =
      (char === '@' || char === 'h' || char === 'H') && (next === "'" || next === '"');
    if (char === "'" || char === '"' || verbatim) {
      const quote = verbatim ? next : char;
      i += verbatim ? 2 : 1;
      while (i < text.length && text[i] !== quote) {
        if (!verbatim && text[i] === '\\') i += 1;
        i += 1;
      }
      i += 1;
      out += ' "" ';
      continue;
    }
    out += char;
    i += 1;
  }
  return out;
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  const pattern =
    /\s+|([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*\*?)|(""|[|;(){},=[\]])|(\S)/g;
  for (const match of text.matchAll(pattern)) {
    if (match[1] !== undefined) tokens.push({ kind: 'name', text: match[1] });
    else if (match[2] !== undefined) tokens.push({ kind: 'punct', text: match[2] });
    else if (match[3] !== undefined) tokens.push({ kind: 'other', text: match[3] });
  }
  return tokens;
}

/** The names `let` binds anywhere in the query. */
function letBound(tokens: readonly Token[]): Set<string> {
  const names = new Set<string>();
  tokens.forEach((token, index) => {
    const name = tokens[index + 1];
    if (token.kind === 'name' && token.text === 'let' && name?.kind === 'name') {
      names.add(name.text);
    }
  });
  return names;
}

/** Skips `kind=x`, `withsource=x`, `isfuzzy=x` and `hint.x=y` options from `index`. */
function skipOptions(tokens: readonly Token[], index: number): number {
  let i = index;
  while (tokens[i]?.kind === 'name' && tokens[i + 1]?.text === '=') {
    i += 3;
  }
  return i;
}

const ENDS_SOURCE: ReadonlySet<string> = new Set(['|', ';', '}', ')']);

/** The tables a KQL query reads, by name, in order of first appearance. */
export function kqlTables(query: string): string[] {
  const found: string[] = [...tableFunctionArguments(query)];
  const tokens = tokenize(stripCommentsAndStrings(query));
  const bound = letBound(tokens);

  const isTableName = (token: Token | undefined): token is Token & { kind: 'name' } =>
    token?.kind === 'name' &&
    IDENTIFIER.test(token.text) &&
    !KEYWORDS.has(token.text.toLowerCase()) &&
    !bound.has(token.text);

  /** A source at `index` when a pipe, a statement end or the end of the query follows it. */
  const sourceAt = (index: number): void => {
    const token = tokens[index];
    const after = tokens[index + 1];
    if (!isTableName(token)) return;
    if (after !== undefined && !ENDS_SOURCE.has(after.text)) return;
    found.push(token.text);
  };

  /** Operands of `union`: names or parenthesized subqueries, separated by commas. */
  const unionOperands = (index: number): void => {
    let i = skipOptions(tokens, index);
    for (;;) {
      const token = tokens[i];
      if (token?.text === '(') {
        sourceAt(i + 1);
        let depth = 0;
        for (; i < tokens.length; i += 1) {
          if (tokens[i]?.text === '(') depth += 1;
          if (tokens[i]?.text === ')') depth -= 1;
          if (depth === 0) break;
        }
        i += 1;
      } else if (isTableName(token)) {
        found.push(token.text);
        i += 1;
      } else {
        return;
      }
      if (tokens[i]?.text !== ',') return;
      i += 1;
    }
  };

  tokens.forEach((token, index) => {
    const before = tokens[index - 1];
    const twoBefore = tokens[index - 2];
    const threeBefore = tokens[index - 3];
    if (
      index === 0 ||
      before?.text === ';' ||
      before?.text === '{' ||
      (before?.text === '=' && twoBefore?.kind === 'name' && threeBefore?.text === 'let')
    ) {
      sourceAt(index);
    }
    if (before?.text === '(' && tokens[index + 1]?.text === '|') sourceAt(index);
    if (token.kind === 'name' && token.text === 'union') unionOperands(index + 1);
    if (token.kind === 'name' && (token.text === 'join' || token.text === 'lookup')) {
      const i = skipOptions(tokens, index + 1);
      const right = tokens[i];
      if (right?.text === '(') sourceAt(i + 1);
      else if (isTableName(right)) found.push(right.text);
    }
  });

  return [...new Set(found)];
}

/** The KQL of a Markdown document: the bodies of its fenced `kusto` or `kql` code blocks. */
export function markdownKqlBlocks(markdown: string): string[] {
  const blocks: string[] = [];
  const pattern = /^(`{3,}|~{3,})[ \t]*(kusto|kql)\b[^\n]*\n([\s\S]*?)^\1[ \t]*$/gim;
  for (const match of markdown.matchAll(pattern)) blocks.push(match[3] ?? '');
  return blocks;
}

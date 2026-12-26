/**
 * A small HCL reader and evaluator for the static IaC tests (`046` task 7.1, design D2 and
 * D5), for the questions the pinned Checkov cannot answer: Checkov 3.4.6 does not render a
 * `for_each` derived from `jsondecode(file(...))` (the manifest, `infra/workloads.json`), so
 * it cannot tell which (workload, secret) pairs a module assigns. This reads a module's `.tf`
 * files into blocks and attributes, and evaluates an expression lazily against the module's
 * `locals`, its variables and `path.module`.
 *
 * The parser reads the HCL native syntax the modules use (blocks, attributes, templates,
 * for expressions, conditionals, operators, splats, function calls with `...`). The
 * evaluator covers what the identity rules need: literals, templates, `local.*`, `var.*`,
 * `path.module`, `each.*` and for-expression bindings, attribute and index access, for
 * expressions (with `if` and `...` grouping), conditionals, `==`, `!=`, `&&`, `||`, `!`, and
 * the functions `jsondecode`, `file`, `merge`, `flatten`, `concat`, `toset`, `tolist`,
 * `tomap`, `keys`, `values`, `distinct`, `length`, `contains`, `lookup` and `uuidv5` (046
 * Q93), and, for the variables' validations (`049` task 2.3), `floor`, `regex` (its whole match, not its groups) and
 * `can`, which turns only a failed match into `false`, and `startswith` (`004` task 9.3). Anything else throws with its name, never guesses: a rule built on it then fails
 * with that message.
 *
 * Objects are `Map`s (iterated in lexical key order, as Terraform does), so a manifest key
 * such as `__proto__` is plain data.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export type HclValue = string | number | boolean | null | HclValue[] | HclMap;
export type HclMap = Map<string, HclValue>;

// ---------------------------------------------------------------------------------------
// Tokens.
// ---------------------------------------------------------------------------------------

type TokenKind = 'ident' | 'number' | 'string' | 'punct' | 'nl' | 'eof';

interface Token {
  readonly kind: TokenKind;
  /** The identifier, the number's text, the punctuation, or a string's raw content. */
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

const PUNCTUATION = [
  '...',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '[*]',
  '.*',
  '{',
  '}',
  '[',
  ']',
  '(',
  ')',
  ',',
  '.',
  ':',
  '?',
  '=',
  '!',
  '<',
  '>',
  '+',
  '-',
  '*',
  '/',
  '%',
];

function lineOf(text: string, position: number): number {
  return text.slice(0, position).split('\n').length;
}

function syntaxError(text: string, position: number, message: string): Error {
  return new Error(`hcl-eval: line ${String(lineOf(text, position))}: ${message}`);
}

/** The end (exclusive) of the quoted string starting at `start` (its opening quote). */
function stringEnd(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const char = text[i];
    if (char === '\\') {
      i += 2;
      continue;
    }
    if (char === '"') return i + 1;
    if ((char === '$' || char === '%') && text[i + 1] === '{') {
      if (text[i - 1] === char && text[i - 2] !== char) {
        // `$${` and `%%{` are escapes, not interpolations.
        i += 2;
        continue;
      }
      i = templateEnd(text, i + 2);
      continue;
    }
    if (char === '\n') throw syntaxError(text, start, 'unterminated string');
    i += 1;
  }
  throw syntaxError(text, start, 'unterminated string');
}

/** The end (exclusive, after `}`) of an interpolation whose body starts at `start`. */
function templateEnd(text: string, start: number): number {
  let depth = 1;
  let i = start;
  while (i < text.length) {
    const char = text[i];
    if (char === '"') {
      i = stringEnd(text, i);
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  throw syntaxError(text, start, 'unterminated interpolation');
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const char = text[i] ?? '';
    if (char === ' ' || char === '\t' || char === '\r') {
      i += 1;
      continue;
    }
    if (char === '\n') {
      tokens.push({ kind: 'nl', value: '\n', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (char === '#' || (char === '/' && text[i + 1] === '/')) {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (char === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      if (close < 0) throw syntaxError(text, i, 'unterminated comment');
      i = close + 2;
      continue;
    }
    if (char === '<' && text[i + 1] === '<') {
      throw syntaxError(text, i, 'heredocs are not supported');
    }
    if (char === '"') {
      const end = stringEnd(text, i);
      tokens.push({ kind: 'string', value: text.slice(i + 1, end - 1), start: i, end });
      i = end;
      continue;
    }
    if (/[0-9]/.test(char)) {
      const match = /^[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(i));
      const value = match?.[0] ?? char;
      tokens.push({ kind: 'number', value, start: i, end: i + value.length });
      i += value.length;
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      const match = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(text.slice(i));
      const value = match?.[0] ?? char;
      tokens.push({ kind: 'ident', value, start: i, end: i + value.length });
      i += value.length;
      continue;
    }
    const punct = PUNCTUATION.find((candidate) => text.startsWith(candidate, i));
    if (punct === undefined) throw syntaxError(text, i, `unexpected character ${char}`);
    tokens.push({ kind: 'punct', value: punct, start: i, end: i + punct.length });
    i += punct.length;
  }
  tokens.push({ kind: 'eof', value: '', start: text.length, end: text.length });
  return tokens;
}

// ---------------------------------------------------------------------------------------
// Expressions.
// ---------------------------------------------------------------------------------------

export type TemplatePart =
  | { readonly kind: 'literal'; readonly text: string }
  | { readonly kind: 'interpolation'; readonly expression: Expr };

export type Expr =
  | { readonly kind: 'literal'; readonly value: string | number | boolean | null }
  | { readonly kind: 'template'; readonly parts: readonly TemplatePart[] }
  | { readonly kind: 'ref'; readonly name: string }
  | { readonly kind: 'attr'; readonly target: Expr; readonly name: string }
  | { readonly kind: 'index'; readonly target: Expr; readonly key: Expr }
  | { readonly kind: 'splat'; readonly target: Expr }
  | {
      readonly kind: 'call';
      readonly name: string;
      readonly args: readonly Expr[];
      readonly spread: boolean;
    }
  | { readonly kind: 'tuple'; readonly items: readonly Expr[] }
  | {
      readonly kind: 'object';
      readonly items: readonly { readonly key: Expr; readonly value: Expr }[];
    }
  | {
      readonly kind: 'forTuple';
      readonly keyVar: string | undefined;
      readonly valueVar: string;
      readonly collection: Expr;
      readonly value: Expr;
      readonly condition: Expr | undefined;
    }
  | {
      readonly kind: 'forObject';
      readonly keyVar: string | undefined;
      readonly valueVar: string;
      readonly collection: Expr;
      readonly key: Expr;
      readonly value: Expr;
      readonly grouping: boolean;
      readonly condition: Expr | undefined;
    }
  | {
      readonly kind: 'conditional';
      readonly condition: Expr;
      readonly whenTrue: Expr;
      readonly whenFalse: Expr;
    }
  | {
      readonly kind: 'binary';
      readonly operator: string;
      readonly left: Expr;
      readonly right: Expr;
    }
  | { readonly kind: 'unary'; readonly operator: string; readonly operand: Expr };

export interface HclAttribute {
  readonly name: string;
  readonly expression: Expr;
  /** The expression's source text, comments included, trimmed. */
  readonly source: string;
}

export interface HclBody {
  readonly attributes: readonly HclAttribute[];
  readonly blocks: readonly HclBlock[];
}

export interface HclBlock {
  readonly type: string;
  readonly labels: readonly string[];
  readonly body: HclBody;
}

const BINARY_LEVELS: readonly (readonly string[])[] = [
  ['||'],
  ['&&'],
  ['==', '!='],
  ['<', '>', '<=', '>='],
  ['+', '-'],
  ['*', '/', '%'],
];

class Parser {
  private position = 0;
  /** Inside brackets, parentheses or braces of an expression, newlines are blank. */
  private nesting = 0;
  private readonly text: string;
  private readonly tokens: Token[];

  constructor(text: string) {
    this.text = text;
    this.tokens = tokenize(text);
  }

  private raw(offset = 0): Token {
    const token = this.tokens[Math.min(this.position + offset, this.tokens.length - 1)];
    if (token === undefined) throw new Error('hcl-eval: no tokens');
    return token;
  }

  private skipNewlines(): void {
    while (this.raw().kind === 'nl') this.position += 1;
  }

  peek(offset = 0): Token {
    if (this.nesting > 0) this.skipNewlines();
    if (offset === 0) return this.raw();
    let index = this.position;
    let seen = -1;
    for (;;) {
      const token = this.tokens[index];
      if (token === undefined) return this.raw(this.tokens.length);
      if (!(this.nesting > 0 && token.kind === 'nl')) {
        seen += 1;
        if (seen === offset) return token;
      }
      index += 1;
    }
  }

  next(): Token {
    const token = this.peek();
    this.position += 1;
    return token;
  }

  private isPunct(value: string, offset = 0): boolean {
    const token = this.peek(offset);
    return token.kind === 'punct' && token.value === value;
  }

  private expect(value: string): Token {
    const token = this.next();
    if (token.kind !== 'punct' || token.value !== value) {
      throw syntaxError(this.text, token.start, `expected ${value}, found ${token.value || 'eof'}`);
    }
    return token;
  }

  private expectIdent(): string {
    const token = this.next();
    if (token.kind !== 'ident') {
      throw syntaxError(this.text, token.start, `expected a name, found ${token.value || 'eof'}`);
    }
    return token.value;
  }

  private nested<T>(read: () => T): T {
    this.nesting += 1;
    try {
      return read();
    } finally {
      this.nesting -= 1;
    }
  }

  // Bodies -------------------------------------------------------------------------------

  body(nested: boolean): HclBody {
    const attributes: HclAttribute[] = [];
    const blocks: HclBlock[] = [];
    const saved = this.nesting;
    this.nesting = 0;
    try {
      for (;;) {
        this.skipNewlines();
        const token = this.raw();
        if (token.kind === 'eof') {
          if (nested) throw syntaxError(this.text, token.start, 'unterminated block');
          return { attributes, blocks };
        }
        if (token.kind === 'punct' && token.value === '}') {
          if (!nested) throw syntaxError(this.text, token.start, 'unexpected }');
          this.position += 1;
          return { attributes, blocks };
        }
        const name = this.expectIdent();
        if (this.isPunct('=')) {
          this.position += 1;
          const start = this.peek().start;
          const expression = this.expression();
          const end = this.tokens[this.position - 1]?.end ?? start;
          attributes.push({ name, expression, source: this.text.slice(start, end).trim() });
          const after = this.raw();
          if (!(after.kind === 'nl' || after.kind === 'eof' || after.value === '}')) {
            throw syntaxError(this.text, after.start, `unexpected ${after.value} after ${name}`);
          }
          continue;
        }
        const labels: string[] = [];
        while (this.raw().kind === 'string' || this.raw().kind === 'ident') {
          labels.push(this.next().value);
        }
        this.expect('{');
        blocks.push({ type: name, labels, body: this.body(true) });
      }
    } finally {
      this.nesting = saved;
    }
  }

  // Expressions --------------------------------------------------------------------------

  expression(): Expr {
    const condition = this.binary(0);
    if (!this.isPunct('?')) return condition;
    this.next();
    const whenTrue = this.nested(() => this.expression());
    this.nested(() => this.expect(':'));
    const whenFalse = this.expression();
    return { kind: 'conditional', condition, whenTrue, whenFalse };
  }

  private binary(level: number): Expr {
    const operators = BINARY_LEVELS[level];
    if (operators === undefined) return this.unary();
    let left = this.binary(level + 1);
    for (;;) {
      const token = this.peek();
      if (token.kind !== 'punct' || !operators.includes(token.value)) return left;
      this.next();
      const right = this.binary(level + 1);
      left = { kind: 'binary', operator: token.value, left, right };
    }
  }

  private unary(): Expr {
    if (this.isPunct('!') || this.isPunct('-')) {
      const operator = this.next().value;
      return { kind: 'unary', operator, operand: this.unary() };
    }
    return this.postfix(this.primary());
  }

  private postfix(start: Expr): Expr {
    let expr = start;
    for (;;) {
      // A traversal does not continue across a newline outside brackets.
      const token = this.nesting > 0 ? this.peek() : this.raw();
      if (token.kind !== 'punct') return expr;
      if (token.value === '[*]' || token.value === '.*') {
        this.next();
        expr = { kind: 'splat', target: expr };
      } else if (token.value === '.') {
        this.next();
        const name = this.next();
        if (name.kind !== 'ident' && name.kind !== 'number') {
          throw syntaxError(this.text, name.start, 'expected an attribute name');
        }
        expr =
          name.kind === 'number'
            ? { kind: 'index', target: expr, key: { kind: 'literal', value: Number(name.value) } }
            : { kind: 'attr', target: expr, name: name.value };
      } else if (token.value === '[') {
        this.next();
        const key = this.nested(() => {
          const inner = this.expression();
          this.expect(']');
          return inner;
        });
        expr = { kind: 'index', target: expr, key };
      } else {
        return expr;
      }
    }
  }

  private primary(): Expr {
    const token = this.next();
    switch (token.kind) {
      case 'number':
        return { kind: 'literal', value: Number(token.value) };
      case 'string':
        return this.template(token);
      case 'ident': {
        if (token.value === 'true') return { kind: 'literal', value: true };
        if (token.value === 'false') return { kind: 'literal', value: false };
        if (token.value === 'null') return { kind: 'literal', value: null };
        if (this.raw().kind === 'punct' && this.raw().value === '(') {
          this.next();
          return this.nested(() => this.call(token.value));
        }
        return { kind: 'ref', name: token.value };
      }
      case 'punct': {
        if (token.value === '(') {
          return this.nested(() => {
            const inner = this.expression();
            this.expect(')');
            return inner;
          });
        }
        if (token.value === '[') return this.nested(() => this.tuple());
        if (token.value === '{') return this.nested(() => this.object());
        throw syntaxError(this.text, token.start, `unexpected ${token.value}`);
      }
      case 'nl':
      case 'eof':
        throw syntaxError(this.text, token.start, 'expected an expression');
    }
  }

  private call(name: string): Expr {
    const args: Expr[] = [];
    let spread = false;
    while (!this.isPunct(')')) {
      args.push(this.expression());
      if (this.isPunct('...')) {
        this.next();
        spread = true;
      }
      if (this.isPunct(',')) this.next();
      else break;
    }
    this.expect(')');
    return { kind: 'call', name, args, spread };
  }

  private isFor(): boolean {
    const token = this.peek();
    return token.kind === 'ident' && token.value === 'for' && this.peek(1).kind === 'ident';
  }

  private forHeader(): { keyVar: string | undefined; valueVar: string; collection: Expr } {
    this.next(); // for
    const first = this.expectIdent();
    let keyVar: string | undefined;
    let valueVar = first;
    if (this.isPunct(',')) {
      this.next();
      keyVar = first;
      valueVar = this.expectIdent();
    }
    const keyword = this.expectIdent();
    if (keyword !== 'in') throw syntaxError(this.text, this.peek().start, 'expected in');
    const collection = this.expression();
    this.expect(':');
    return { keyVar, valueVar, collection };
  }

  private forCondition(): Expr | undefined {
    const token = this.peek();
    if (token.kind === 'ident' && token.value === 'if') {
      this.next();
      return this.expression();
    }
    return undefined;
  }

  private tuple(): Expr {
    if (this.isFor()) {
      const header = this.forHeader();
      const value = this.expression();
      const condition = this.forCondition();
      this.expect(']');
      return { kind: 'forTuple', ...header, value, condition };
    }
    const items: Expr[] = [];
    while (!this.isPunct(']')) {
      items.push(this.expression());
      if (this.isPunct(',')) this.next();
      else break;
    }
    this.expect(']');
    return { kind: 'tuple', items };
  }

  private object(): Expr {
    if (this.isFor()) {
      const header = this.forHeader();
      const key = this.expression();
      this.expect('=>');
      const value = this.expression();
      let grouping = false;
      if (this.isPunct('...')) {
        this.next();
        grouping = true;
      }
      const condition = this.forCondition();
      this.expect('}');
      return { kind: 'forObject', ...header, key, value, grouping, condition };
    }
    const items: { key: Expr; value: Expr }[] = [];
    while (!this.isPunct('}')) {
      const token = this.peek();
      let key: Expr;
      if (token.kind === 'ident' && (this.isPunct('=', 1) || this.isPunct(':', 1))) {
        this.next();
        key = { kind: 'literal', value: token.value };
      } else {
        key = this.expression();
      }
      const separator = this.next();
      if (separator.kind !== 'punct' || (separator.value !== '=' && separator.value !== ':')) {
        throw syntaxError(this.text, separator.start, 'expected = or : in an object');
      }
      items.push({ key, value: this.expression() });
      if (this.isPunct(',')) this.next();
    }
    this.expect('}');
    return { kind: 'object', items };
  }

  private template(token: Token): Expr {
    const raw = token.value;
    const parts: TemplatePart[] = [];
    let literal = '';
    let i = 0;
    while (i < raw.length) {
      const char = raw[i] ?? '';
      if (char === '\\') {
        const escaped = raw[i + 1] ?? '';
        const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\' };
        literal += map[escaped] ?? `\\${escaped}`;
        i += 2;
        continue;
      }
      if ((char === '$' || char === '%') && raw[i + 1] === char && raw[i + 2] === '{') {
        literal += `${char}{`;
        i += 3;
        continue;
      }
      if (char === '%' && raw[i + 1] === '{') {
        throw syntaxError(this.text, token.start, 'template directives are not supported');
      }
      if (char === '$' && raw[i + 1] === '{') {
        const end = templateEnd(raw, i + 2);
        if (literal !== '') parts.push({ kind: 'literal', text: literal });
        literal = '';
        const inner = raw.slice(i + 2, end - 1).replace(/^~|~$/g, '');
        parts.push({ kind: 'interpolation', expression: parseExpression(inner) });
        i = end;
        continue;
      }
      literal += char;
      i += 1;
    }
    if (literal !== '' || parts.length === 0) parts.push({ kind: 'literal', text: literal });
    return { kind: 'template', parts };
  }

  atEnd(): boolean {
    this.skipNewlines();
    return this.raw().kind === 'eof';
  }
}

/** One expression, for example an attribute's source text. */
export function parseExpression(text: string): Expr {
  const parser = new Parser(text);
  const expr = parser.expression();
  if (!parser.atEnd()) {
    throw new Error(`hcl-eval: unexpected text after the expression: ${text}`);
  }
  return expr;
}

/** A file's top-level body. */
export function parseHcl(text: string): HclBody {
  return new Parser(text).body(false);
}

// ---------------------------------------------------------------------------------------
// Modules.
// ---------------------------------------------------------------------------------------

export interface HclModule {
  readonly dir: string;
  /** Every file's top-level blocks, with the file each comes from. */
  readonly blocks: readonly (HclBlock & { readonly file: string })[];
  readonly locals: ReadonlyMap<string, Expr>;
}

/** The module in `dir`: its `.tf` files (not its children), parsed. */
export function loadModule(dir: string): HclModule {
  const blocks: (HclBlock & { file: string })[] = [];
  const locals = new Map<string, Expr>();
  const files = readdirSync(dir)
    .filter((file) => file.endsWith('.tf'))
    .sort();
  for (const file of files) {
    const path = join(dir, file);
    let body: HclBody;
    try {
      body = parseHcl(readFileSync(path, 'utf8'));
    } catch (error) {
      throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
    for (const block of body.blocks) {
      blocks.push({ ...block, file: path });
      if (block.type === 'locals') {
        for (const attribute of block.body.attributes) {
          if (locals.has(attribute.name)) {
            throw new Error(`${path}: local.${attribute.name} is declared twice`);
          }
          locals.set(attribute.name, attribute.expression);
        }
      }
    }
  }
  return { dir, blocks, locals };
}

/** The module's `resource "<type>" "<name>"` blocks. */
export function resourcesOf(
  module: HclModule,
  type: string,
): (HclBlock & { readonly file: string })[] {
  return module.blocks.filter((block) => block.type === 'resource' && block.labels[0] === type);
}

export function attribute(body: HclBody, name: string): HclAttribute | undefined {
  return body.attributes.find((found) => found.name === name);
}

export function childBlocks(body: HclBody, type: string, ...labels: string[]): HclBlock[] {
  return body.blocks.filter(
    (block) =>
      block.type === type &&
      labels.every((label, i) => block.labels[i] === label) &&
      block.labels.length >= labels.length,
  );
}

// ---------------------------------------------------------------------------------------
// Evaluation.
// ---------------------------------------------------------------------------------------

export interface EvalContext {
  readonly module: HclModule;
  /** The module's input variables, by name. A missing one throws. */
  readonly variables?: Readonly<Record<string, HclValue>>;
  /** `each`, `count`, for-expression and dynamic-block names. */
  readonly bindings?: ReadonlyMap<string, HclValue>;
}

interface State {
  readonly context: EvalContext;
  readonly bindings: ReadonlyMap<string, HclValue>;
  readonly cache: Map<string, HclValue>;
  readonly evaluating: Set<string>;
}

function describeExpr(expr: Expr): string {
  switch (expr.kind) {
    case 'ref':
      return expr.name;
    case 'attr':
      return `${describeExpr(expr.target)}.${expr.name}`;
    case 'index':
      return `${describeExpr(expr.target)}[...]`;
    case 'call':
      return `${expr.name}(...)`;
    default:
      return expr.kind;
  }
}

export function isMap(value: HclValue): value is HclMap {
  return value instanceof Map;
}

function typeName(value: HclValue): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'list';
  if (isMap(value)) return 'object';
  return typeof value;
}

function fromJson(value: unknown): HclValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return value;
  if (Array.isArray(value)) return value.map((item: unknown) => fromJson(item));
  if (typeof value === 'object') {
    const map: HclMap = new Map();
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      map.set(key, fromJson(item));
    }
    return map;
  }
  throw new Error(`hcl-eval: jsondecode produced an unsupported ${typeof value}`);
}

function keyOf(value: HclValue): string {
  return JSON.stringify(toPlain(value));
}

/** A plain JavaScript copy of a value (maps become objects with sorted keys), for tests. */
export function toPlain(value: HclValue): unknown {
  if (Array.isArray(value)) return value.map(toPlain);
  if (isMap(value)) {
    const out: Record<string, unknown> = {};
    for (const key of [...value.keys()].sort()) {
      Object.defineProperty(out, key, {
        value: toPlain(value.get(key) ?? null),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  return value;
}

function equal(left: HclValue, right: HclValue): boolean {
  return keyOf(left) === keyOf(right);
}

function sortedEntries(map: HclMap): [string, HclValue][] {
  return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function asString(value: HclValue, what: string): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  throw new Error(`hcl-eval: ${what} is a ${typeName(value)}, not a string`);
}

function asList(value: HclValue, what: string): HclValue[] {
  if (Array.isArray(value)) return value;
  throw new Error(`hcl-eval: ${what} is a ${typeName(value)}, not a list`);
}

function asMap(value: HclValue, what: string): HclMap {
  if (isMap(value)) return value;
  throw new Error(`hcl-eval: ${what} is a ${typeName(value)}, not an object`);
}

function asBool(value: HclValue, what: string): boolean {
  if (typeof value === 'boolean') return value;
  throw new Error(`hcl-eval: ${what} is a ${typeName(value)}, not a bool`);
}

function withBindings(state: State, extra: ReadonlyMap<string, HclValue>): State {
  return { ...state, bindings: new Map([...state.bindings, ...extra]) };
}

function iterate(collection: HclValue, what: string): [HclValue, HclValue][] {
  if (Array.isArray(collection)) return collection.map((item, i) => [i, item]);
  if (isMap(collection)) return sortedEntries(collection);
  throw new Error(`hcl-eval: ${what} iterates a ${typeName(collection)}`);
}

/**
 * The namespace keywords of OpenTofu's `uuidv5`, the name-based namespace ids of RFC 4122
 * Appendix C (RFC 9562 section 6.6).
 */
const UUIDV5_NAMESPACES: ReadonlyMap<string, string> = new Map([
  ['dns', '6ba7b810-9dad-11d1-80b4-00c04fd430c8'],
  ['url', '6ba7b811-9dad-11d1-80b4-00c04fd430c8'],
  ['oid', '6ba7b812-9dad-11d1-80b4-00c04fd430c8'],
  ['x500', '6ba7b814-9dad-11d1-80b4-00c04fd430c8'],
]);

const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * OpenTofu's `uuidv5(namespace, name)`: RFC 4122 section 4.3 with SHA-1, the namespace a
 * keyword (`dns`, `url`, `oid`, `x500`) or a UUID in its usual string form, the name's UTF-8
 * bytes, the result in lowercase.
 */
function uuidv5(namespace: string, name: string): string {
  const id = UUIDV5_NAMESPACES.get(namespace) ?? namespace;
  if (!UUID_TEXT.test(id)) {
    throw new Error(`hcl-eval: uuidv5 namespace ${namespace} is neither a keyword nor a UUID`);
  }
  const hash = createHash('sha1')
    .update(Buffer.from(id.replaceAll('-', ''), 'hex'))
    .update(Buffer.from(name, 'utf8'))
    .digest();
  const bytes = hash.subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/** A failure OpenTofu's `can` would catch; an unsupported construct is never one. */
class FailedMatch extends Error {}

/** `regex(pattern, text)` for the plain patterns RE2 and JavaScript read alike; the groups are ignored. */
function regexMatch(pattern: string, text: string): string {
  if (/\[\[:|\\[AzCpPQ]|\(\?(?!:)/.test(pattern)) {
    throw new Error('hcl-eval: the regex syntax is not supported');
  }
  const match = new RegExp(pattern, 'u').exec(text);
  if (match === null) throw new FailedMatch('hcl-eval: the regex does not match');
  return match[0];
}

function callFunction(name: string, args: HclValue[]): HclValue {
  switch (name) {
    case 'uuidv5': {
      if (args.length !== 2) {
        throw new Error(`hcl-eval: uuidv5 takes 2 arguments, not ${String(args.length)}`);
      }
      return uuidv5(
        asString(args[0] ?? null, 'uuidv5 namespace'),
        asString(args[1] ?? null, 'uuidv5 name'),
      );
    }
    case 'jsondecode':
      return fromJson(JSON.parse(asString(args[0] ?? null, 'jsondecode argument')) as unknown);
    case 'file': {
      const path = asString(args[0] ?? null, 'file argument');
      if (!isAbsolute(path)) throw new Error(`hcl-eval: file(${path}) is not absolute`);
      return readFileSync(path, 'utf8');
    }
    case 'merge': {
      const out: HclMap = new Map();
      for (const arg of args) {
        if (arg === null) continue;
        for (const [key, value] of asMap(arg, 'a merge argument')) out.set(key, value);
      }
      return out;
    }
    case 'flatten': {
      const flat = (value: HclValue): HclValue[] =>
        Array.isArray(value) ? value.flatMap(flat) : [value];
      return asList(args[0] ?? null, 'flatten argument').flatMap(flat);
    }
    case 'concat':
      return args.flatMap((arg) => asList(arg, 'a concat argument'));
    case 'toset':
    case 'distinct': {
      const seen = new Set<string>();
      const out: HclValue[] = [];
      for (const item of asList(args[0] ?? null, `${name} argument`)) {
        const key = keyOf(item);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
      }
      if (name === 'toset' && out.every((item) => typeof item === 'string')) {
        return out.sort();
      }
      return out;
    }
    case 'tolist':
      return asList(args[0] ?? null, 'tolist argument');
    case 'tomap':
      return asMap(args[0] ?? null, 'tomap argument');
    case 'keys':
      return sortedEntries(asMap(args[0] ?? null, 'keys argument')).map(([key]) => key);
    case 'values':
      return sortedEntries(asMap(args[0] ?? null, 'values argument')).map(([, value]) => value);
    case 'length': {
      const value = args[0] ?? null;
      if (typeof value === 'string') return value.length;
      if (isMap(value)) return value.size;
      return asList(value, 'length argument').length;
    }
    case 'join': {
      const separator = asString(args[0] ?? null, 'join separator');
      return args
        .slice(1)
        .flatMap((arg) => asList(arg, 'a join list'))
        .map((item) => asString(item, 'a join element'))
        .join(separator);
    }
    case 'tostring': {
      const value = args[0] ?? null;
      if (value === null || typeof value === 'string') return value;
      if (typeof value === 'number' || typeof value === 'boolean') return String(value);
      throw new Error(`hcl-eval: tostring of a ${typeName(value)}`);
    }
    case 'floor': {
      const value = args[0] ?? null;
      if (typeof value !== 'number') throw new Error(`hcl-eval: floor of a ${typeName(value)}`);
      return Math.floor(value);
    }
    case 'regex':
      return regexMatch(
        asString(args[0] ?? null, 'a regex pattern'),
        asString(args[1] ?? null, 'a regex text'),
      );
    case 'startswith':
      return asString(args[0] ?? null, 'startswith text').startsWith(
        asString(args[1] ?? null, 'startswith prefix'),
      );
    case 'trimspace':
      return asString(args[0] ?? null, 'trimspace argument').trim();
    case 'contains':
      return asList(args[0] ?? null, 'contains argument').some((item) =>
        equal(item, args[1] ?? null),
      );
    case 'lookup': {
      const map = asMap(args[0] ?? null, 'lookup argument');
      const key = asString(args[1] ?? null, 'lookup key');
      if (map.has(key)) return map.get(key) ?? null;
      if (args.length > 2) return args[2] ?? null;
      throw new Error(`hcl-eval: lookup of a missing key ${key}`);
    }
    default:
      throw new Error(`hcl-eval: the function ${name} is not supported`);
  }
}

function evalLocal(state: State, name: string): HclValue {
  const cached = state.cache.get(name);
  if (cached !== undefined) return cached;
  const expr = state.context.module.locals.get(name);
  if (expr === undefined)
    throw new Error(`hcl-eval: no local.${name} in ${state.context.module.dir}`);
  if (state.evaluating.has(name)) throw new Error(`hcl-eval: local.${name} refers to itself`);
  state.evaluating.add(name);
  try {
    // Locals see no for-expression or `each` bindings.
    const value = evaluateIn({ ...state, bindings: new Map() }, expr);
    state.cache.set(name, value);
    return value;
  } finally {
    state.evaluating.delete(name);
  }
}

function evaluateIn(state: State, expr: Expr): HclValue {
  switch (expr.kind) {
    case 'literal':
      return expr.value;
    case 'template': {
      const first = expr.parts[0];
      if (expr.parts.length === 1 && first?.kind === 'interpolation') {
        return evaluateIn(state, first.expression);
      }
      return expr.parts
        .map((part) =>
          part.kind === 'literal'
            ? part.text
            : asString(evaluateIn(state, part.expression), 'an interpolation'),
        )
        .join('');
    }
    case 'ref': {
      if (state.bindings.has(expr.name)) return state.bindings.get(expr.name) ?? null;
      throw new Error(`hcl-eval: the reference ${expr.name} is not supported here`);
    }
    case 'attr': {
      const target = expr.target;
      if (target.kind === 'ref' && !state.bindings.has(target.name)) {
        if (target.name === 'local') return evalLocal(state, expr.name);
        if (target.name === 'var') {
          const variables = state.context.variables ?? {};
          if (!Object.hasOwn(variables, expr.name)) {
            throw new Error(`hcl-eval: var.${expr.name} has no value in this evaluation`);
          }
          return variables[expr.name] ?? null;
        }
        if (target.name === 'path' && expr.name === 'module') return state.context.module.dir;
      }
      const value = evaluateIn(state, target);
      const map = asMap(value, describeExpr(target));
      if (!map.has(expr.name)) {
        throw new Error(`hcl-eval: ${describeExpr(target)} has no attribute ${expr.name}`);
      }
      return map.get(expr.name) ?? null;
    }
    case 'index': {
      const value = evaluateIn(state, expr.target);
      const key = evaluateIn(state, expr.key);
      if (Array.isArray(value)) {
        if (typeof key !== 'number' || key < 0 || key >= value.length) {
          throw new Error(`hcl-eval: ${describeExpr(expr.target)} has no index ${keyOf(key)}`);
        }
        return value[key] ?? null;
      }
      const map = asMap(value, describeExpr(expr.target));
      const name = asString(key, 'an index key');
      if (!map.has(name))
        throw new Error(`hcl-eval: ${describeExpr(expr.target)} has no key ${name}`);
      return map.get(name) ?? null;
    }
    case 'splat':
      throw new Error('hcl-eval: splat expressions are not supported');
    case 'call': {
      if (expr.name === 'can') {
        const [argument] = expr.args;
        if (argument === undefined) throw new Error('hcl-eval: can without an argument');
        try {
          evaluateIn(state, argument);
          return true;
        } catch (error) {
          if (error instanceof FailedMatch) return false;
          throw error;
        }
      }
      const args = expr.args.map((arg) => evaluateIn(state, arg));
      if (expr.spread) {
        const last = args.pop() ?? null;
        args.push(...asList(last, `the expanded argument of ${expr.name}`));
      }
      return callFunction(expr.name, args);
    }
    case 'tuple':
      return expr.items.map((item) => evaluateIn(state, item));
    case 'object': {
      const out: HclMap = new Map();
      for (const item of expr.items) {
        out.set(
          asString(evaluateIn(state, item.key), 'an object key'),
          evaluateIn(state, item.value),
        );
      }
      return out;
    }
    case 'forTuple':
    case 'forObject': {
      const collection = evaluateIn(state, expr.collection);
      const results: { key: string; value: HclValue }[] = [];
      for (const [key, value] of iterate(collection, 'a for expression')) {
        const bindings = new Map<string, HclValue>([[expr.valueVar, value]]);
        if (expr.keyVar !== undefined) bindings.set(expr.keyVar, key);
        const inner = withBindings(state, bindings);
        if (expr.condition !== undefined) {
          if (!asBool(evaluateIn(inner, expr.condition), 'a for condition')) continue;
        }
        if (expr.kind === 'forTuple') {
          results.push({ key: '', value: evaluateIn(inner, expr.value) });
        } else {
          results.push({
            key: asString(evaluateIn(inner, expr.key), 'a for key'),
            value: evaluateIn(inner, expr.value),
          });
        }
      }
      if (expr.kind === 'forTuple') return results.map(({ value }) => value);
      const out: HclMap = new Map();
      for (const { key, value } of results) {
        if (expr.grouping) {
          const group = out.get(key);
          if (Array.isArray(group)) group.push(value);
          else out.set(key, [value]);
        } else {
          if (out.has(key)) {
            throw new Error(`hcl-eval: duplicate key ${key} in a for expression (Terraform fails)`);
          }
          out.set(key, value);
        }
      }
      return out;
    }
    case 'conditional':
      return asBool(evaluateIn(state, expr.condition), 'a condition')
        ? evaluateIn(state, expr.whenTrue)
        : evaluateIn(state, expr.whenFalse);
    case 'binary': {
      const left = evaluateIn(state, expr.left);
      if (expr.operator === '&&' && !asBool(left, '&&')) return false;
      if (expr.operator === '||' && asBool(left, '||')) return true;
      const right = evaluateIn(state, expr.right);
      switch (expr.operator) {
        case '&&':
        case '||':
          return asBool(right, expr.operator);
        case '==':
          return equal(left, right);
        case '!=':
          return !equal(left, right);
        case '<':
        case '<=':
        case '>':
        case '>=': {
          if (typeof left !== 'number' || typeof right !== 'number') {
            throw new Error(
              `hcl-eval: ${expr.operator} of a ${typeName(left)} and a ${typeName(right)}`,
            );
          }
          if (expr.operator === '<') return left < right;
          if (expr.operator === '<=') return left <= right;
          if (expr.operator === '>') return left > right;
          return left >= right;
        }
        default:
          throw new Error(`hcl-eval: the operator ${expr.operator} is not supported`);
      }
    }
    case 'unary': {
      const operand = evaluateIn(state, expr.operand);
      if (expr.operator === '!') return !asBool(operand, '!');
      if (typeof operand === 'number') return -operand;
      throw new Error(`hcl-eval: - of a ${typeName(operand)}`);
    }
  }
}

/** Evaluates `expr` in `context`'s module. */
export function evaluate(expr: Expr, context: EvalContext): HclValue {
  return evaluateIn(
    {
      context,
      bindings: context.bindings ?? new Map(),
      cache: new Map(),
      evaluating: new Set(),
    },
    expr,
  );
}

/** `each` for one `for_each` instance. */
export function eachBinding(key: string, value: HclValue): ReadonlyMap<string, HclValue> {
  return new Map<string, HclValue>([
    [
      'each',
      new Map<string, HclValue>([
        ['key', key],
        ['value', value],
      ]),
    ],
  ]);
}

/** The instances of a `for_each` value: a map's entries, or a set's strings keyed by value. */
export function forEachInstances(value: HclValue): [string, HclValue][] {
  if (isMap(value)) return sortedEntries(value);
  if (Array.isArray(value)) {
    return value.map((item) => {
      const key = asString(item, 'a for_each set element');
      return [key, key];
    });
  }
  throw new Error(`hcl-eval: for_each is a ${typeName(value)}`);
}

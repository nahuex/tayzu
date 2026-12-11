/**
 * The secrets check of the IaC (046 design D2 "What the state holds", D4 "Key
 * Vault", Resolved decision Q41; requirement "No secret value is part of the
 * IaC"). `infra-check.sh` runs it with `tsx`, outside Docker and with no
 * network, over every `*.tf` and `*.json` under `infra/`. It refuses:
 *
 * - `literal-secret`: a literal value for a name that `docs/security/secrets.md`
 *   classifies as Secret, in a variables file, a manifest, a resource argument
 *   or an object or map attribute keyed by that name;
 * - `forbidden-resource`: `azurerm_key_vault_secret`, `random_password` and
 *   `azurerm_application_insights_api_key`, since no secret value is created by
 *   the IaC;
 * - `key-bearing-output`: an output whose value references a key-bearing attribute;
 * - `key-bearing-resource`: the `azurerm` ACS, Application Insights, storage
 *   account (Q81) and relay namespace (Q82) resources, which store their keys in
 *   the state, and the `data` sources that read ACS, Application Insights or Log
 *   Analytics keys into it;
 * - `key-bearing-export`: an `azapi` ACS, Application Insights, storage account
 *   or relay namespace resource whose `response_export_values` would put key
 *   material in the state.
 *
 * Each finding is one line naming the rule, the file and the variable or
 * resource, never the value. A file that cannot be read or parsed safely fails
 * closed, and so does a missing root.
 *
 * Usage: `tsx scripts/ci/infra-secrets-check.ts [root]` (default: `infra/`).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { isRecord, safeCopy } from './safe-json.js';

const SECRETS_DOC_PATH = fileURLToPath(new URL('../../docs/security/secrets.md', import.meta.url));
const DEFAULT_ROOT = fileURLToPath(new URL('../../infra/', import.meta.url));

/** Checked before reading; every IaC file is a few kilobytes. */
const MAX_FILE_BYTES = 4 * 1024 * 1024;

type Rule =
  | 'literal-secret'
  | 'forbidden-resource'
  | 'key-bearing-output'
  | 'key-bearing-resource'
  | 'key-bearing-export';

interface Finding {
  readonly rule: Rule;
  /** The variable, `<type>.<name>` or output name; never a value. */
  readonly name: string;
}

const RULE_HINTS: Readonly<Record<Rule, string>> = {
  'literal-secret': 'a literal value for a Secret-class name; use a Key Vault reference',
  'forbidden-resource': 'no secret value is created by the IaC (design D4, Q41)',
  'key-bearing-output': 'the output exposes key material (design D2, Q41)',
  'key-bearing-resource': 'declare it through azapi, which keeps its keys out of the state (Q41)',
  'key-bearing-export': 'response_export_values would put key material in the state (Q41)',
};

const FORBIDDEN_RESOURCES: ReadonlySet<string> = new Set([
  'azurerm_key_vault_secret',
  'random_password',
  // It creates an API key and stores it in the state; no `azapi` form avoids that.
  'azurerm_application_insights_api_key',
]);

/**
 * The `azurerm` types that store their keys in the state: ACS and Application
 * Insights (Q41), the Cloud Shell storage account (Q81) and relay namespace (Q82).
 */
const KEY_BEARING_AZURERM =
  /^(?:azurerm_communication_service|azurerm_email_communication_service\w*|azurerm_application_insights|azurerm_storage_account|azurerm_relay_namespace)$/;

/** The `data` sources that read ACS, Application Insights or Log Analytics keys into the state. */
const KEY_BEARING_DATA: ReadonlySet<string> = new Set([
  'azurerm_application_insights',
  'azurerm_communication_service',
  'azurerm_log_analytics_workspace',
]);

/** The `azapi` types that replace them; their exports are checked. */
const KEY_FREE_AZAPI_TYPE =
  /^(?:Microsoft\.Communication\/communicationServices|Microsoft\.Insights\/components|Microsoft\.Storage\/storageAccounts|Microsoft\.Relay\/namespaces)@/i;

/** A `response_export_values` path that would put key material in the state. */
const KEY_BEARING_EXPORT = /key|connectionstring|instrumentationkey|^\*$/i;

/** A reference to a key-bearing attribute (`x.primary_key`, `x.connection_string`, ...). */
const KEY_BEARING_ATTRIBUTE =
  /\.(?:\w*connection_string|(?:primary|secondary)_(?:access_|shared_)?key|instrumentation_key|administrator_password(?:_wo)?)\b/;

/** An environment-variable name, as the inventory writes it. */
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

// ---------------------------------------------------------------------------
// The Secret-class names of the inventory.
// ---------------------------------------------------------------------------

/** The cells of a Markdown table row, split on unescaped pipes. */
function cells(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}

/** Expands one brace list per pass: `A_{X,Y}_B` -> `A_X_B`, `A_Y_B`. */
function expandBraces(name: string): string[] {
  const match = /\{([^{}]*)\}/.exec(name);
  if (match === null) return [name];
  const before = name.slice(0, match.index);
  const after = name.slice(match.index + match[0].length);
  return (match[1] ?? '')
    .split(',')
    .flatMap((part) => expandBraces(`${before}${part.trim()}${after}`));
}

/**
 * The Secret-class names of a secrets inventory: in every Markdown table with
 * a `Class` header cell, each row whose Class cell is exactly `Secret`
 * contributes every backticked environment-variable name of its first cell,
 * brace lists expanded.
 */
export function parseSecretNames(markdown: string): ReadonlySet<string> {
  const names = new Set<string>();
  const lines = markdown.split(/\r?\n/);
  let classAt = -1;
  let rowAt = 0;
  for (const line of lines) {
    if (!line.trim().startsWith('|')) {
      rowAt = 0;
      continue;
    }
    rowAt += 1;
    if (rowAt === 1) {
      classAt = cells(line).indexOf('Class');
      continue;
    }
    // Row 2 is the separator.
    if (rowAt === 2 || classAt === -1) continue;
    const row = cells(line);
    if (row[classAt] !== 'Secret') continue;
    for (const span of (row[0] ?? '').matchAll(/`([^`]+)`/g)) {
      for (const name of expandBraces(span[1] ?? '')) {
        if (ENV_NAME.test(name)) names.add(name);
      }
    }
  }
  return names;
}

/** The Secret-class names of `docs/security/secrets.md`: their only source. */
export function readSecretNames(): ReadonlySet<string> {
  return parseSecretNames(readFileSync(SECRETS_DOC_PATH, 'utf8'));
}

// ---------------------------------------------------------------------------
// JSON: variables files and manifests.
// ---------------------------------------------------------------------------

class UnsafeJsonKey extends Error {}

function unsafeKey(): never {
  throw new UnsafeJsonKey('unsafe JSON key');
}

function isLiteralString(value: unknown): boolean {
  return typeof value === 'string' && value !== '';
}

/** Every Secret-class name given a literal string in `value`, at any depth. */
function jsonLiterals(value: unknown, secretNames: ReadonlySet<string>, found: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value as unknown[]) jsonLiterals(item, secretNames, found);
    return;
  }
  if (!isRecord(value)) return;
  // `{ "name": "<Secret>", "value": "<literal>" }`, the env-list form.
  const name = value['name'];
  if (typeof name === 'string' && secretNames.has(name) && isLiteralString(value['value'])) {
    found.add(name);
  }
  for (const [key, child] of Object.entries(value)) {
    if (secretNames.has(key) && isLiteralString(child)) found.add(key);
    jsonLiterals(child, secretNames, found);
  }
}

function jsonFindings(
  text: string,
  variablesFile: boolean,
  secretNames: ReadonlySet<string>,
): Finding[] {
  const parsed = safeCopy(JSON.parse(text) as unknown, unsafeKey);
  const found = new Set<string>();
  // A variables file sets a variable per top-level key, named in any case.
  if (variablesFile && isRecord(parsed)) {
    for (const [key, child] of Object.entries(parsed)) {
      if (secretNames.has(key.toUpperCase()) && isLiteralString(child)) found.add(key);
    }
  }
  jsonLiterals(parsed, secretNames, found);
  return [...found].map((name) => ({ rule: 'literal-secret', name }));
}

// ---------------------------------------------------------------------------
// HCL: a light structural scan.
// ---------------------------------------------------------------------------

/** What replaces the literal text of a string in the masked copy. */
const LITERAL = '\u0001';

interface StringSpan {
  /** The index just after the closing quote or heredoc marker. */
  readonly end: number;
  /** Whether any text outside `${...}` and `%{...}` is present. */
  readonly literal: boolean;
}

interface ScannedHcl {
  readonly text: string;
  /**
   * `text` with comments blanked and the literal text of every string and
   * heredoc replaced by {@link LITERAL}, index for index. Interpolations stay,
   * so structure and references are read from it, and values never are.
   */
  readonly masked: string;
  /** Every string and heredoc, keyed by the index of its `"` or `<<`. */
  readonly strings: ReadonlyMap<number, StringSpan>;
}

function scanHcl(text: string): ScannedHcl {
  const masked = text.split('');
  const strings = new Map<number, StringSpan>();

  const blank = (from: number, to: number, fill: string): void => {
    for (let k = from; k < to; k += 1) if (masked[k] !== '\n') masked[k] = fill;
  };

  /** Code from `i` up to an unmatched `}` (inside a template) or the end. */
  function code(start: number, inTemplate: boolean): number {
    let depth = 0;
    let i = start;
    while (i < text.length) {
      const char = text[i];
      const next = text[i + 1];
      if (char === '"') {
        i = quoted(i);
      } else if (char === '<' && next === '<') {
        i = heredoc(i);
      } else if (char === '#' || (char === '/' && next === '/')) {
        const end = text.indexOf('\n', i);
        const stop = end === -1 ? text.length : end;
        blank(i, stop, ' ');
        i = stop;
      } else if (char === '/' && next === '*') {
        const close = text.indexOf('*/', i + 2);
        const stop = close === -1 ? text.length : close + 2;
        blank(i, stop, ' ');
        i = stop;
      } else {
        if (char === '{') depth += 1;
        else if (char === '}') {
          if (inTemplate && depth === 0) return i;
          depth -= 1;
        }
        i += 1;
      }
    }
    return i;
  }

  /** Template text from `start` until `stopAt` says it ends; masks the literal text. */
  function template(
    start: number,
    stopAt: (i: number) => boolean,
    escapes: boolean,
  ): { end: number; literal: boolean } {
    let literal = false;
    let i = start;
    while (i < text.length && !stopAt(i)) {
      const char = text[i];
      if ((char === '$' || char === '%') && text[i + 1] === char && text[i + 2] === '{') {
        // `$${` and `%%{` are literal text.
        blank(i, i + 3, LITERAL);
        literal = true;
        i += 3;
      } else if ((char === '$' || char === '%') && text[i + 1] === '{') {
        i = code(i + 2, true) + 1;
      } else if (escapes && char === '\\') {
        blank(i, i + 2, LITERAL);
        literal = true;
        i += 2;
      } else {
        if (char !== '\n') literal = true;
        blank(i, i + 1, LITERAL);
        i += 1;
      }
    }
    return { end: i, literal };
  }

  function quoted(open: number): number {
    // A quoted string ends at its quote; a newline ends a broken one.
    const body = template(open + 1, (i) => text[i] === '"' || text[i] === '\n', true);
    const end = text[body.end] === '"' ? body.end + 1 : body.end;
    strings.set(open, { end, literal: body.literal });
    return end;
  }

  function heredoc(open: number): number {
    const marker = /<<-?([A-Za-z_][\w-]*)\r?\n/y;
    marker.lastIndex = open;
    const match = marker.exec(text);
    if (match === null) return open + 2;
    const closing = new RegExp(`[ \\t]*${match[1] ?? ''}[ \\t]*(?:\\r?\\n|$)`, 'y');
    const bodyStart = marker.lastIndex;
    const body = template(
      bodyStart,
      (i) => {
        if (i !== bodyStart && text[i - 1] !== '\n') return false;
        closing.lastIndex = i;
        return closing.test(text);
      },
      false,
    );
    // The closing marker line, or the end of the text for an unterminated heredoc.
    closing.lastIndex = body.end;
    const end = closing.test(text) ? closing.lastIndex : text.length;
    strings.set(open, { end, literal: body.literal });
    return end;
  }

  code(0, false);
  return { text, masked: masked.join(''), strings };
}

const OPENERS: ReadonlySet<string> = new Set(['{', '[', '(']);
const CLOSERS: ReadonlySet<string> = new Set(['}', ']', ')']);

/** The index of the bracket closing the one at `open`, or the end of the text. */
function matching(masked: string, open: number): number {
  let depth = 0;
  for (let i = open; i < masked.length; i += 1) {
    const char = masked[i] ?? '';
    if (OPENERS.has(char)) depth += 1;
    else if (CLOSERS.has(char)) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return masked.length;
}

/** `masked[from, to)` with the inside of every nested bracket blanked: its own level only. */
function ownLevel(masked: string, from: number, to: number): string {
  let out = '';
  let depth = 0;
  for (let i = from; i < to; i += 1) {
    const char = masked[i] ?? '';
    if (CLOSERS.has(char)) depth -= 1;
    out += depth > 0 && char !== '\n' ? ' ' : char;
    if (OPENERS.has(char)) depth += 1;
  }
  return out;
}

interface HclBlock {
  readonly kind: string;
  readonly labels: readonly string[];
  /** The index of the opening and of the closing brace. */
  readonly open: number;
  readonly close: number;
}

/** The literal text of the quoted string at `at`, or undefined for anything else. */
function stringAt(hcl: ScannedHcl, at: number): string | undefined {
  const span = hcl.strings.get(at);
  if (hcl.text[at] !== '"' || span === undefined) return undefined;
  return hcl.text.slice(at + 1, span.end - 1);
}

/** The top-level blocks: `kind "label" ... {`. */
function topLevelBlocks(hcl: ScannedHcl): HclBlock[] {
  const blocks: HclBlock[] = [];
  const { masked } = hcl;
  let lineStart = 0;
  for (let i = 0; i < masked.length; i += 1) {
    const char = masked[i];
    if (char === '\n') lineStart = i + 1;
    if (char !== '{') continue;
    const close = matching(masked, i);
    const headerText = masked.slice(lineStart, i);
    const header = /^\s*([A-Za-z_][\w-]*)((?:\s+"[^"\n]*")*)\s*$/.exec(headerText);
    if (header !== null) {
      const labelsFrom = lineStart + (header[1] ?? '').length + headerText.indexOf(header[1] ?? '');
      const labels = [...(header[2] ?? '').matchAll(/"[^"\n]*"/g)].map(
        (label) => stringAt(hcl, labelsFrom + label.index) ?? '',
      );
      blocks.push({ kind: header[1] ?? '', labels, open: i, close });
    }
    i = close;
  }
  return blocks;
}

/** The index where the value of attribute `name` starts, at the own level of `[from, to)`. */
function attributeAt(hcl: ScannedHcl, from: number, to: number, name: string): number | undefined {
  const level = ownLevel(hcl.masked, from, to);
  const match = new RegExp(`(?<=^|[\\n,])[ \\t]*${name}[ \\t]*(?:=(?![=>])|:)[ \\t]*`).exec(level);
  return match === null ? undefined : from + match.index + match[0].length;
}

/**
 * The masked text of the expression starting at `at`: up to a newline or comma
 * at its own level, a string or heredoc (and its interpolations) taken whole.
 */
function expressionAt(hcl: ScannedHcl, at: number, to: number): string {
  const { masked } = hcl;
  let depth = 0;
  let i = at;
  for (; i < to; i += 1) {
    const span = hcl.strings.get(i);
    if (span !== undefined) {
      i = span.end - 1;
      continue;
    }
    const char = masked[i] ?? '';
    if (OPENERS.has(char)) depth += 1;
    else if (CLOSERS.has(char)) depth -= 1;
    else if (depth === 0 && (char === '\n' || char === ',')) break;
  }
  return masked.slice(at, i);
}

type ValueKind = 'literal' | 'null' | 'expression';

/** Whether the value at `at` is a literal (a string with literal text, a number, a bool). */
function valueKind(hcl: ScannedHcl, at: number): ValueKind {
  const span = hcl.strings.get(at);
  if (span !== undefined) return span.literal ? 'literal' : 'expression';
  const rest = hcl.masked.slice(at, at + 16);
  if (/^null\b/.test(rest)) return 'null';
  if (/^(?:-?\d|true\b|false\b)/.test(rest)) return 'literal';
  return 'expression';
}

/** `{ name = "<Secret>", value = <literal> }` in any block or object, at any depth. */
function namedLiterals(hcl: ScannedHcl, secretNames: ReadonlySet<string>): Finding[] {
  const findings: Finding[] = [];
  for (let open = hcl.masked.indexOf('{'); open !== -1; open = hcl.masked.indexOf('{', open + 1)) {
    const close = matching(hcl.masked, open);
    const nameAt = attributeAt(hcl, open + 1, close, 'name');
    const name = nameAt === undefined ? undefined : stringAt(hcl, nameAt);
    if (name === undefined || !secretNames.has(name)) continue;
    const valueAt = attributeAt(hcl, open + 1, close, 'value');
    if (valueAt !== undefined && valueKind(hcl, valueAt) === 'literal') {
      findings.push({ rule: 'literal-secret', name });
    }
  }
  return findings;
}

/** The start of an attribute: after a line break, `{`, `(` or `,`, a key comes next. */
const ATTRIBUTE_START = /(?<=^|[\n,{(])[ \t]*(?=[A-Za-z_"])/g;
const IDENTIFIER = /[A-Za-z_][\w-]*/y;
const ASSIGNMENT = /[ \t]*(?:=(?![=>])|:)[ \t]*/y;

/**
 * `<Secret> = <literal>` or `"<Secret>": <literal>` as an attribute of any block,
 * object or map, at any depth. Read from the masked copy, so comments, string
 * contents and heredocs never count; a quoted key is read from its own span.
 */
function keyedLiterals(hcl: ScannedHcl, secretNames: ReadonlySet<string>): Finding[] {
  const findings: Finding[] = [];
  const { masked } = hcl;
  for (const start of masked.matchAll(ATTRIBUTE_START)) {
    const at = start.index + start[0].length;
    let key: string | undefined;
    let keyEnd: number;
    if (masked[at] === '"') {
      key = stringAt(hcl, at);
      keyEnd = hcl.strings.get(at)?.end ?? at;
    } else {
      IDENTIFIER.lastIndex = at;
      key = IDENTIFIER.exec(masked)?.[0];
      keyEnd = IDENTIFIER.lastIndex;
    }
    if (key === undefined || !secretNames.has(key)) continue;
    ASSIGNMENT.lastIndex = keyEnd;
    if (!ASSIGNMENT.test(masked)) continue;
    if (valueKind(hcl, ASSIGNMENT.lastIndex) === 'literal') {
      findings.push({ rule: 'literal-secret', name: key });
    }
  }
  return findings;
}

/** The string literals of a `response_export_values`, or undefined when it is not a literal. */
function exportPaths(hcl: ScannedHcl, at: number): string[] | undefined {
  const opener = hcl.masked[at];
  if (opener !== '[' && opener !== '{') return undefined;
  const close = matching(hcl.masked, at);
  const paths: string[] = [];
  for (const [quote] of hcl.strings) {
    if (quote > at && quote < close) paths.push(stringAt(hcl, quote) ?? '');
  }
  return paths;
}

function blockFindings(
  hcl: ScannedHcl,
  block: HclBlock,
  secretNames: ReadonlySet<string>,
): Finding[] {
  const [type = '', name = ''] = block.labels;
  const body = { from: block.open + 1, to: block.close };

  if (block.kind === 'variable') {
    const defaultAt = attributeAt(hcl, body.from, body.to, 'default');
    const isSecret = secretNames.has(type.toUpperCase());
    return isSecret && defaultAt !== undefined && valueKind(hcl, defaultAt) !== 'null'
      ? [{ rule: 'literal-secret', name: type }]
      : [];
  }

  if (block.kind === 'output') {
    const valueAt = attributeAt(hcl, body.from, body.to, 'value');
    if (valueAt === undefined) return [];
    const value = expressionAt(hcl, valueAt, body.to);
    return KEY_BEARING_ATTRIBUTE.test(value) ? [{ rule: 'key-bearing-output', name: type }] : [];
  }

  if (block.kind === 'data') {
    return KEY_BEARING_DATA.has(type)
      ? [{ rule: 'key-bearing-resource', name: `data.${type}.${name}` }]
      : [];
  }

  if (block.kind !== 'resource') return [];
  const address = `${type}.${name}`;
  if (FORBIDDEN_RESOURCES.has(type)) return [{ rule: 'forbidden-resource', name: address }];
  if (KEY_BEARING_AZURERM.test(type)) return [{ rule: 'key-bearing-resource', name: address }];
  if (type !== 'azapi_resource') return [];

  const typeAt = attributeAt(hcl, body.from, body.to, 'type');
  const apiType = typeAt === undefined ? undefined : stringAt(hcl, typeAt);
  if (apiType === undefined || !KEY_FREE_AZAPI_TYPE.test(apiType)) return [];
  const exportAt = attributeAt(hcl, body.from, body.to, 'response_export_values');
  if (exportAt === undefined) return [];
  // An export that is not a literal list or map cannot be shown key-free.
  const paths = exportPaths(hcl, exportAt);
  return paths === undefined || paths.some((path) => KEY_BEARING_EXPORT.test(path))
    ? [{ rule: 'key-bearing-export', name: address }]
    : [];
}

function hclFindings(text: string, secretNames: ReadonlySet<string>): Finding[] {
  const hcl = scanHcl(text);
  return [
    ...topLevelBlocks(hcl).flatMap((block) => blockFindings(hcl, block, secretNames)),
    ...namedLiterals(hcl, secretNames),
    ...keyedLiterals(hcl, secretNames),
  ];
}

// ---------------------------------------------------------------------------
// The CLI.
// ---------------------------------------------------------------------------

/** Every `*.tf` and `*.json` under `dir`, sorted, skipping `.terraform`. */
function iacFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === '.terraform' ? [] : iacFiles(full);
      return entry.isFile() && /\.(?:tf|json)$/.test(entry.name) ? [full] : [];
    });
}

/** Printable text only, so a crafted name cannot inject lines or terminal escapes. */
function printable(text: string): string {
  const clean = text.replace(/[\p{Cc}\p{Cf}]/gu, '?');
  return clean.length > 200 ? `${clean.slice(0, 200)}…` : clean;
}

function fileFindings(path: string, secretNames: ReadonlySet<string>): Finding[] {
  if (statSync(path).size > MAX_FILE_BYTES) throw new Error('too large');
  const text = readFileSync(path, 'utf8');
  return path.endsWith('.json')
    ? jsonFindings(text, path.endsWith('.tfvars.json'), secretNames)
    : hclFindings(text, secretNames);
}

/** Runs the check over `root`; returns the exit code. Never prints a value. */
function check(root: string): number {
  try {
    if (!statSync(root).isDirectory()) throw new Error('not a directory');
  } catch {
    console.error(`ERROR: infra-secrets-check: ${printable(root)} is not a directory`);
    return 1;
  }
  let secretNames: ReadonlySet<string>;
  try {
    secretNames = readSecretNames();
  } catch {
    secretNames = new Set();
  }
  if (secretNames.size === 0) {
    console.error(
      'ERROR: infra-secrets-check: docs/security/secrets.md lists no Secret-class name',
    );
    return 1;
  }

  const files = iacFiles(root);
  let failed = 0;
  for (const path of files) {
    const file = printable(relative(root, path).split(sep).join('/'));
    let findings: Finding[];
    try {
      findings = fileFindings(path, secretNames);
    } catch (error) {
      // The parser's own message can quote the file, so only a fixed one leaves.
      const reason =
        error instanceof UnsafeJsonKey
          ? 'holds an unsafe JSON key (__proto__, constructor or prototype)'
          : 'could not be read or parsed';
      console.error(`ERROR: infra-secrets-check: ${file} ${reason}`);
      failed += 1;
      continue;
    }
    for (const finding of findings) {
      console.error(
        `FINDING [${finding.rule}] ${file}: ${printable(finding.name)} (${RULE_HINTS[finding.rule]})`,
      );
    }
    failed += findings.length;
  }

  if (failed > 0) {
    console.error(`ERROR: infra-secrets-check: ${String(failed)} problem(s) in the IaC`);
    return 1;
  }
  console.log(`infra-secrets-check: passed (${String(files.length)} files)`);
  return 0;
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length > 1) {
    console.error('usage: infra-secrets-check.ts [root]');
    process.exit(2);
  }
  let status: number;
  try {
    status = check(resolve(args[0] ?? DEFAULT_ROOT));
  } catch {
    // Fail closed, and never with a stack trace that could quote a file.
    console.error('ERROR: infra-secrets-check: internal error');
    status = 1;
  }
  process.exit(status);
}

const isDirectlyExecuted =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectlyExecuted) {
  main();
}

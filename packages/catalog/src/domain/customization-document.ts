// `String.isWellFormed`: Node 22 has it, the ES2023 `lib` of the workspace does not.
/// <reference lib="es2024.string" />
/**
 * What the parsers of the customization documents share (047 design D4, D5,
 * D6): the layout, the saved view and the appearance. Every issue has fixed
 * text and a JSON Pointer to a known field, so an error never repeats what
 * the caller sent.
 */
import { CatalogError } from './errors.js';
import type { CatalogLimits } from './limits.js';
import { parseSafeInput } from './safe-parse.js';
import { CONTROL_CHARACTER } from './search-query.js';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function invalidField(path: string, message: string): never {
  throw new CatalogError('CATALOG_VALIDATION_FAILED', message, { issues: [{ path, message }] });
}

/** `limit` is the name of the limit, for example `layout.maxBytes`. */
export function limitExceeded(limit: string, message: string): never {
  throw new CatalogError('CATALOG_LIMIT_EXCEEDED', message, { details: { limit } });
}

/**
 * Checks the depth and the unsafe keys, rebuilds the document as
 * null-prototype objects, then checks its serialized size in bytes. The shape is for the caller to check.
 */
export function parseDocument(
  input: unknown,
  limit: 'layout' | 'appearance',
  limits: CatalogLimits,
): unknown {
  // The depth check comes first: `JSON.stringify` exhausts the stack on deep nesting.
  const document = parseSafeInput(input, { maxDepth: limits.object.maxNestingDepth });
  // `JSON.stringify` returns `undefined` for a value JSON does not have.
  const json = JSON.stringify(document) as string | undefined;
  if (json !== undefined && Buffer.byteLength(json) > limits[limit].maxBytes) {
    limitExceeded(`${limit}.maxBytes`, 'Document exceeds the size limit');
  }
  return document;
}

/**
 * `value` as an object with no key outside `keys`. An unknown key is reported
 * at the object that holds it, because its name is the caller's text.
 */
export function parseObject(
  value: unknown,
  path: string,
  keys: readonly string[],
): Record<string, unknown> {
  if (!isRecord(value)) invalidField(path, 'Value must be an object');
  if (Object.keys(value).some((key) => !keys.includes(key))) {
    invalidField(path, 'Object has an unknown key');
  }
  return value;
}

/**
 * Characters that hide or turn text (D6): the bidirectional embeddings, overrides and
 * isolates, and three invisible ones. The zero-width joiners are not here, because emoji
 * and some scripts need them.
 */
const HIDING_CHARACTER = /[\u202A-\u202E\u2066-\u2069\u200B\u2060\uFEFF]/u;
const VISIBLE_CHARACTER = /[^\p{White_Space}\p{Cc}\p{Default_Ignorable_Code_Point}]/u;

/**
 * Whether `text` has a visible character and none that hides or turns text. A null
 * character and an unpaired surrogate are refused, because PostgreSQL cannot store them.
 */
export function isReadableText(text: string): boolean {
  return (
    VISIBLE_CHARACTER.test(text) &&
    !HIDING_CHARACTER.test(text) &&
    !text.includes('\0') &&
    text.isWellFormed()
  );
}

/** Readable text of at most `maxLength` characters with no control character, so on one line. */
function isReadableLine(text: string, maxLength: number): boolean {
  return text.length <= maxLength && !CONTROL_CHARACTER.test(text) && isReadableText(text);
}

/** Any name is accepted: the app falls back when its library has no such icon (Q3). */
export function isIconName(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && isReadableLine(value, maxLength);
}

/** A one-line name: trimmed and NFC-normalized, then checked. */
export function parseLabel(value: unknown, path: string, maxLength: number): string {
  const label = typeof value === 'string' ? value.trim().normalize('NFC') : '';
  if (!isReadableLine(label, maxLength)) {
    invalidField(
      path,
      `Text must have 1 to ${String(maxLength)} characters, a visible one, and no control or hidden characters`,
    );
  }
  return label;
}

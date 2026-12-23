/**
 * DAST OpenAPI filter (045 task 8.2, design SEC12; 046 design D13, Q110). The
 * OpenAPI-driven ZAP API scan requests every operation of the document it is
 * given, so `dast.sh` writes each document through this script, which drops
 * the operations that `scripts/ci/dast-exclusions.json` lists for that
 * document (the untargetable or destructive routes) and points every `{user}`
 * path parameter at the seeded target user (`ZAP_TARGET_USER_ID`), never the
 * scanning admin, and every `{view}` one at the seeded shared view
 * (`ZAP_TARGET_VIEW_ID`, 047 design SEC12). An optional bodies file (`scripts/ci/dast-identity-bodies.json`,
 * Q111) gives each listed operation a JSON example request body, and every
 * schema-less path parameter gets a string schema, in the DAST copy only.
 * Error messages are fixed and never carry file contents.
 */
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

import { isRecord, safeCopy } from './safe-json.js';

export interface DastExclusion {
  /** The document the entry applies to: the base name of `openapi/<document>.openapi.json`. */
  readonly document: string;
  /** An upper-case HTTP method, for example `DELETE`. */
  readonly method: string;
  /** The OpenAPI path template, exactly as the committed document writes it. */
  readonly path: string;
  /** Why the operation is not scanned; never blank. */
  readonly reason: string;
  /** The repo-relative test file that covers the operation instead; never blank. */
  readonly coveredBy: string;
}

const HTTP_METHODS: ReadonlySet<string> = new Set([
  'GET',
  'PUT',
  'POST',
  'DELETE',
  'OPTIONS',
  'HEAD',
  'PATCH',
  'TRACE',
]);
const LIST_KEYS: ReadonlySet<string> = new Set(['exclusions']);
const ENTRY_KEYS: ReadonlySet<string> = new Set([
  'document',
  'method',
  'path',
  'reason',
  'coveredBy',
]);
/** A document base name: no separator, dot or blank, so it can only name `<document>.openapi.json`. */
const DOCUMENT_NAME = /^[a-z][a-z0-9-]{0,63}$/;
const DOCUMENT_SUFFIX = '.openapi.json';
/** Checked before parsing: each list is a handful of entries. */
const MAX_LIST_BYTES = 64 * 1024;
const BODIES_LIST_KEYS: ReadonlySet<string> = new Set(['bodies']);
const BODY_ENTRY_KEYS: ReadonlySet<string> = new Set(['method', 'path', 'body']);

/** One example request body of the bodies file (046 Q111). */
export interface DastBody {
  /** An upper-case HTTP method, for example `PUT`. */
  readonly method: string;
  /** The OpenAPI path template, exactly as the committed document writes it. */
  readonly path: string;
  /** The JSON object ZAP sends as the request body. */
  readonly body: Record<string, unknown>;
}

function invalidList(): never {
  throw new Error('DAST exclusion list is malformed');
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

function toExclusion(entry: unknown): DastExclusion {
  if (!isRecord(entry) || !hasOnlyKeys(entry, ENTRY_KEYS)) invalidList();
  const { document, method, path, reason, coveredBy } = entry;
  if (typeof document !== 'string' || !DOCUMENT_NAME.test(document)) invalidList();
  if (typeof method !== 'string' || !HTTP_METHODS.has(method)) invalidList();
  if (typeof path !== 'string' || !path.startsWith('/')) invalidList();
  if (typeof reason !== 'string' || reason.trim() === '') invalidList();
  if (typeof coveredBy !== 'string' || coveredBy.trim() === '') invalidList();
  return Object.freeze({ document, method, path, reason, coveredBy });
}

/**
 * Reads a small JSON list file into a null-prototype copy, failing with
 * `invalid` (a fixed message) on an unreadable, oversized or unsafe file.
 */
function readListFile(path: string, invalid: () => never): unknown {
  let parsed: unknown;
  try {
    if (statSync(path).size > MAX_LIST_BYTES) invalid();
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // A JSON syntax error quotes the file; only the fixed message leaves.
    invalid();
  }
  return safeCopy(parsed, invalid);
}

/**
 * Reads and validates the exclusion list. Fails closed on an oversized or
 * malformed file, an unsafe or unknown key, a missing or unsafe document
 * name, a blank covering test, a method that is not an upper-case
 * HTTP method, a path that is not a template, or a blank reason.
 */
export function readDastExclusions(path: string): readonly DastExclusion[] {
  const list = readListFile(path, invalidList);
  if (!isRecord(list) || !hasOnlyKeys(list, LIST_KEYS)) invalidList();
  const entries = list['exclusions'];
  if (!Array.isArray(entries)) invalidList();
  return Object.freeze(entries.map(toExclusion));
}

function invalidBodies(): never {
  throw new Error('DAST identity bodies file is malformed');
}

function toBody(entry: unknown): DastBody {
  if (!isRecord(entry) || !hasOnlyKeys(entry, BODY_ENTRY_KEYS)) invalidBodies();
  const { method, path, body } = entry;
  if (typeof method !== 'string' || !HTTP_METHODS.has(method)) invalidBodies();
  if (typeof path !== 'string' || !path.startsWith('/')) invalidBodies();
  if (!isRecord(body)) invalidBodies();
  return Object.freeze({ method, path, body });
}

/**
 * Reads and validates the example bodies file (046 Q111). Fails closed on an
 * oversized or malformed file, an unsafe or unknown key at any depth, a
 * method that is not an upper-case HTTP method, a path that is not a
 * template, a body that is not an object, or two entries for one operation.
 */
export function readDastBodies(path: string): readonly DastBody[] {
  const list = readListFile(path, invalidBodies);
  if (!isRecord(list) || !hasOnlyKeys(list, BODIES_LIST_KEYS)) invalidBodies();
  const entries = list['bodies'];
  if (!Array.isArray(entries)) invalidBodies();
  const bodies = entries.map(toBody);
  const keys = new Set(bodies.map(({ method, path: template }) => `${method} ${template}`));
  if (keys.size !== bodies.length) invalidBodies();
  return Object.freeze(bodies);
}

function invalidDocument(): never {
  throw new Error('DAST OpenAPI document is malformed');
}

/**
 * A deep, null-prototype copy of an OpenAPI document without the excluded
 * operations; every other operation and field is kept. A path item left with
 * no operation is dropped, so ZAP never sees an empty path. An entry that
 * matches no operation fails closed: a stale exclusion is never skipped.
 */
export function excludeOperations(
  document: unknown,
  exclusions: readonly DastExclusion[],
): Record<string, unknown> {
  const copy = safeCopy(document, invalidDocument);
  if (!isRecord(copy) || !isRecord(copy['paths'])) invalidDocument();
  const paths = copy['paths'];
  for (const { method, path } of exclusions) {
    const item = paths[path];
    const key = isRecord(item)
      ? Object.keys(item).find((candidate) => candidate.toUpperCase() === method)
      : undefined;
    if (!isRecord(item) || key === undefined) {
      throw new Error('DAST exclusion list has an entry that matches no operation');
    }
    Reflect.deleteProperty(item, key);
    if (!Object.keys(item).some((name) => HTTP_METHODS.has(name.toUpperCase()))) {
      Reflect.deleteProperty(paths, path);
    }
  }
  return copy;
}

/**
 * Gives each listed operation its example as a JSON `requestBody`, in place.
 * Runs after the exclusions: an entry that matches no remaining operation, or
 * an operation that already declares a body, fails closed.
 */
export function injectRequestBodies(
  document: Record<string, unknown>,
  bodies: readonly DastBody[],
): void {
  const paths = document['paths'];
  if (!isRecord(paths)) invalidDocument();
  for (const { method, path, body } of bodies) {
    const item = paths[path];
    const key = isRecord(item)
      ? Object.keys(item).find((candidate) => candidate.toUpperCase() === method)
      : undefined;
    const operation = isRecord(item) && key !== undefined ? item[key] : undefined;
    if (!isRecord(operation)) {
      throw new Error('DAST identity bodies file has an entry that matches no operation');
    }
    if (operation['requestBody'] !== undefined) {
      throw new Error('DAST identity bodies file has an entry for an operation with a body');
    }
    operation['requestBody'] = {
      required: true,
      content: { 'application/json': { schema: { type: 'object' }, example: body } },
    };
  }
}

/** Every path parameter of the document, path-item and operation level. */
function pathParameters(document: Record<string, unknown>): Record<string, unknown>[] {
  const paths = document['paths'];
  if (!isRecord(paths)) invalidDocument();
  return Object.values(paths)
    .filter(isRecord)
    .flatMap((item) => [item, ...Object.values(item).filter(isRecord)])
    .flatMap((holder): readonly unknown[] => {
      const list = holder['parameters'];
      return Array.isArray(list) ? list : [];
    })
    .filter((parameter) => isRecord(parameter) && parameter['in'] === 'path')
    .filter(isRecord);
}

/** ZAP's OpenAPI import fails on a parameter without a schema: a string one is added (Q111). */
export function addPathParameterSchemas(document: Record<string, unknown>): void {
  for (const parameter of pathParameters(document)) {
    parameter['schema'] ??= { type: 'string' };
  }
}

/**
 * Sets the example of every path parameter called `name`, path-item or operation
 * level, to the id of the seeded resource (046 design D13, N17; 047 design SEC12),
 * in place: ZAP fills a path parameter from its example. Fails closed when the
 * document has one and no id is given.
 */
export function targetSeededResource(
  document: Record<string, unknown>,
  name: 'user' | 'view',
  seededId: string | undefined,
): void {
  const parameters = pathParameters(document).filter((parameter) => parameter['name'] === name);
  if (parameters.length === 0) return;
  const id = seededId?.trim() ?? '';
  if (id === '') {
    throw new Error(
      `DAST target ${name} id is not set for a document with ${name} path parameters`,
    );
  }
  for (const parameter of parameters) {
    parameter['example'] = id;
  }
}

/** `identity` for `.../identity.openapi.json`; fails closed on any other file name. */
function documentNameOf(inputPath: string): string {
  const name = basename(inputPath);
  const document = name.endsWith(DOCUMENT_SUFFIX) ? name.slice(0, -DOCUMENT_SUFFIX.length) : '';
  if (!DOCUMENT_NAME.test(document)) {
    throw new Error('DAST OpenAPI input must be named <document>.openapi.json');
  }
  return document;
}

function main(): void {
  const [exclusionsPath, inputPath, outputPath, bodiesPath] = process.argv.slice(2);
  if (exclusionsPath === undefined || inputPath === undefined || outputPath === undefined) {
    console.error(
      'usage: dast-openapi.ts <exclusions.json> <input.openapi.json> <output.openapi.json> [<bodies.json>]',
    );
    process.exit(2);
  }
  try {
    const documentName = documentNameOf(inputPath);
    const exclusions = readDastExclusions(exclusionsPath).filter(
      (entry) => entry.document === documentName,
    );
    let document: unknown;
    try {
      document = JSON.parse(readFileSync(inputPath, 'utf8'));
    } catch {
      invalidDocument();
    }
    const bodies = bodiesPath === undefined ? [] : readDastBodies(bodiesPath);
    const filtered = excludeOperations(document, exclusions);
    injectRequestBodies(filtered, bodies);
    addPathParameterSchemas(filtered);
    targetSeededResource(filtered, 'user', process.env['ZAP_TARGET_USER_ID']);
    targetSeededResource(filtered, 'view', process.env['ZAP_TARGET_VIEW_ID']);
    writeFileSync(outputPath, `${JSON.stringify(filtered, null, 2)}\n`);
    console.log(
      `DAST OpenAPI filter: ${String(exclusions.length)} ${documentName} exclusion list entries applied.`,
    );
  } catch (error) {
    console.error(
      error instanceof Error && error.message.startsWith('DAST ')
        ? error.message
        : 'DAST OpenAPI document could not be filtered',
    );
    process.exit(1);
  }
}

const isDirectlyExecuted =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectlyExecuted) {
  main();
}

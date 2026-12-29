/**
 * Reads an OpenAPI 3.0 or 3.1 description for the page (060 design D6).
 *
 * The value comes from whoever writes the entity, so nothing of it is trusted: only own keys are
 * read, nothing is written onto its objects, what is wrong is left out, and nothing here throws.
 * A `$ref` is followed only inside of the value. Everything that can grow is taken from a limit, so
 * that a small text whose references multiply cannot freeze the page.
 */
import { parse } from 'yaml';

/** Why a shape stops before its end. */
export type Stopped = 'circle' | 'elsewhere' | 'missing' | 'depth';

/** The shape of some data, with its references already followed. */
export interface Shape {
  /** Its type as people write it, as `string (date-time)`, or the name of a `$ref` that stops. */
  readonly label: string;
  readonly description?: string;
  readonly isNullable?: boolean;
  readonly enum?: readonly string[];
  readonly properties?: readonly Property[];
  readonly items?: Shape;
  /** The choices of `oneOf` and `anyOf`. */
  readonly anyOf?: readonly Shape[];
  readonly stopped?: Stopped;
  /** The `$ref` that was not followed. */
  readonly ref?: string;
}

export interface Property {
  readonly name: string;
  readonly isRequired: boolean;
  readonly shape: Shape;
}

export interface Parameter {
  /** For a `$ref` that was not followed, the `$ref`. */
  readonly name: string;
  readonly in?: string;
  readonly isRequired: boolean;
  readonly description?: string;
  readonly schema?: Shape;
}

export interface Content {
  readonly type: string;
  readonly schema?: Shape;
}

export interface RequestBody {
  readonly isRequired: boolean;
  readonly description?: string;
  readonly contents: readonly Content[];
  readonly ref?: string;
}

export interface Answer {
  readonly status: string;
  readonly description?: string;
  readonly contents: readonly Content[];
  readonly ref?: string;
}

export interface Operation {
  readonly id: string;
  readonly method: string;
  readonly path: string;
  readonly summary?: string;
  readonly description?: string;
  readonly isDeprecated: boolean;
  readonly parameters: readonly Parameter[];
  readonly request?: RequestBody;
  readonly responses: readonly Answer[];
}

export interface OperationGroup {
  /** `null` for the operations with no tag. */
  readonly name: string | null;
  readonly operations: readonly Operation[];
}

export interface ApiDescription {
  readonly title?: string;
  readonly version?: string;
  readonly description?: string;
  readonly servers: readonly string[];
  readonly groups: readonly OperationGroup[];
  /** True when a limit left something out. */
  readonly isCut: boolean;
}

export type ReadApiResult =
  | { readonly ok: true; readonly api: ApiDescription }
  | { readonly ok: false; readonly reason: 'unreadable' | 'version' };

const MAX_DEPTH = 8;
/** References followed from an operation down to one shape. */
const MAX_REFS = 64;
const MAX_REF_LENGTH = 500;
const MAX_YAML_ALIASES = 100;
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'] as const;

/**
 * What is still allowed. `parts` is all that is not a shape: parameters, answers, names, values. `refs` are
 * the references followed, and `text` the characters shown: many places can lead to one long text.
 */
interface Limits {
  operations: number;
  shapes: number;
  parts: number;
  refs: number;
  text: number;
}

type Listed = Exclude<keyof Limits, 'refs' | 'text'>;

interface Reader {
  readonly root: Fields;
  readonly left: Limits;
  /** What each reference leads to. */
  readonly found: Map<string, unknown>;
  isCut: boolean;
}

type Fields = Readonly<Record<string, unknown>>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An own key only, so `constructor` and `__proto__` never reach a prototype. */
function own(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, key)
    ? (value as Fields)[key]
    : undefined;
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** A text to show, whole. One that does not fit any more is left out. */
function takeText(reader: Reader, value: unknown): string | undefined {
  const text = textOf(value);
  if (text === undefined) return undefined;
  if (text.length > reader.left.text) {
    reader.isCut = true;
    return undefined;
  }
  reader.left.text -= text.length;
  return text;
}

/** The first of `list` that the limit still allows. */
function take<T>(reader: Reader, kind: Listed, list: readonly T[]): readonly T[] {
  const taken = list.slice(0, reader.left[kind]);
  reader.left[kind] -= taken.length;
  if (taken.length < list.length) reader.isCut = true;
  return taken;
}

function takeEntries(
  reader: Reader,
  kind: Listed,
  value: unknown,
): readonly (readonly [string, unknown])[] {
  if (!isFields(value)) return [];
  if (reader.left[kind] === 0) {
    // Not even the keys are listed: many references can lead to one large object.
    reader.isCut = true;
    return [];
  }
  return take(reader, kind, Object.entries(value));
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}

// References

interface Stop {
  readonly stopped: Stopped;
  readonly ref: string;
}

interface Followed {
  readonly value?: unknown;
  /** The references that led here, to know one that goes in a circle. */
  readonly trail: readonly string[];
  readonly stop?: Stop;
}

/** The value at a `#/a/b` of the description, or `undefined`. */
function lookUp(root: Fields, ref: string): unknown {
  if (!ref.startsWith('#/') || ref.length > MAX_REF_LENGTH) return undefined;
  try {
    return decodeURIComponent(ref.slice(2))
      .split('/')
      .map((name) => name.replaceAll('~1', '/').replaceAll('~0', '~'))
      .reduce<unknown>(own, root);
  } catch {
    // A `%` that is not an escape.
    return undefined;
  }
}

function find(reader: Reader, ref: string): unknown {
  if (!reader.found.has(ref)) reader.found.set(ref, lookUp(reader.root, ref));
  return reader.found.get(ref);
}

/** Follows the `$ref` of `value`, and the one of what it finds, while they stay in the description. */
function follow(reader: Reader, value: unknown, trail: readonly string[] = []): Followed {
  let target = value;
  let seen = trail;
  for (let ref = textOf(own(target, '$ref')); ref !== undefined;) {
    const stop = (stopped: Stopped, at: string): Followed => ({
      trail: seen,
      stop: { stopped, ref: at },
    });
    if (!ref.startsWith('#')) return stop('elsewhere', ref);
    if (seen.includes(ref)) return stop('circle', ref);
    if (seen.length >= MAX_REFS) return stop('depth', ref);
    if (reader.left.refs === 0) {
      reader.isCut = true;
      return stop('depth', ref);
    }
    reader.left.refs -= 1;
    target = find(reader, ref);
    if (target === undefined) return stop('missing', ref);
    seen = [...seen, ref];
    ref = textOf(own(target, '$ref'));
  }
  return { value: target, trail: seen };
}

// Shapes

interface Part {
  readonly schema: Fields;
  readonly trail: readonly string[];
}

interface Parts {
  readonly parts: readonly Part[];
  readonly stop?: Stop;
}

/** A schema and all that its `allOf` adds to it, which are read as one. */
function partsOf(reader: Reader, value: unknown, trail: readonly string[], level = 1): Parts {
  const { value: target, trail: seen, stop } = follow(reader, value, trail);
  if (stop !== undefined) return { parts: [], stop };
  // In 3.1 `true` is a schema that accepts anything.
  const schema = target === true ? {} : target;
  if (!isFields(schema)) return { parts: [] };
  const self: Part = { schema, trail: seen };
  const others = listOf(own(schema, 'allOf'));
  if (others.length === 0) return { parts: [self] };
  if (level >= MAX_DEPTH) {
    reader.isCut = true;
    return { parts: [self] };
  }
  const inner = take(reader, 'parts', others).map((other) =>
    partsOf(reader, other, seen, level + 1),
  );
  return {
    parts: [self, ...inner.flatMap(({ parts }) => parts)],
    stop: inner.map((other) => other.stop).find(isDefined),
  };
}

/** The types of a schema: one text, or a list of them in 3.1. */
function typesOf(schema: Fields): readonly string[] {
  const type = own(schema, 'type');
  return (Array.isArray(type) ? type.slice(0, MAX_DEPTH) : [type]).map(textOf).filter(isDefined);
}

function typeLabel(schema: Fields): string | undefined {
  const all = typesOf(schema);
  const types = all.filter((type) => type !== 'null');
  const format = textOf(own(schema, 'format'));
  if (types.length === 1 && format !== undefined) return `${types.join('')} (${format})`;
  if (types.length > 0) return types.join(' | ');
  if (all.length > 0) return 'null';
  if (isFields(own(schema, 'properties'))) return 'object';
  return isFields(own(schema, 'items')) ? 'array' : undefined;
}

function isNullable({ schema }: Part): boolean {
  const types = typesOf(schema);
  return own(schema, 'nullable') === true || (types.length > 1 && types.includes('null'));
}

function valuesOf(reader: Reader, parts: readonly Part[]): readonly string[] | undefined {
  const values = parts
    .map(({ schema }) => listOf(own(schema, 'enum')))
    .find((list) => list.length > 0);
  if (values === undefined) return undefined;
  return take(reader, 'parts', values)
    .filter((value) => value === null || typeof value !== 'object')
    .map((value) => (value === '' ? '' : takeText(reader, String(value))))
    .filter(isDefined);
}

function propertiesOf(
  reader: Reader,
  parts: readonly Part[],
  depth: number,
): readonly Property[] | undefined {
  const required = new Set(
    parts.flatMap(({ schema }) => take(reader, 'parts', listOf(own(schema, 'required')))),
  );
  // All the names are taken before any of them is read, so that a deep one does not hide the rest.
  const entries = parts.flatMap(({ schema, trail }) =>
    takeEntries(reader, 'shapes', own(schema, 'properties')).map(
      ([name, value]) => [name, { value, trail }] as const,
    ),
  );
  const properties = [...new Map(entries)].flatMap(([name, { value, trail }]) => {
    if (name !== '' && takeText(reader, name) === undefined) return [];
    const shape = readShape(reader, value, trail, depth);
    return shape === undefined ? [] : [{ name, isRequired: required.has(name), shape }];
  });
  return properties.length === 0 ? undefined : properties;
}

function choicesOf(
  reader: Reader,
  parts: readonly Part[],
  depth: number,
): readonly Shape[] | undefined {
  const choices = parts
    .flatMap(({ schema, trail }) =>
      ['oneOf', 'anyOf'].flatMap((key) =>
        take(reader, 'shapes', listOf(own(schema, key))).map((value) =>
          readShape(reader, value, trail, depth),
        ),
      ),
    )
    .filter(isDefined);
  return choices.length === 0 ? undefined : choices;
}

function itemsOf(reader: Reader, parts: readonly Part[], depth: number): Shape | undefined {
  const part = parts.find(({ schema }) => own(schema, 'items') !== undefined);
  return part && takeShape(reader, own(part.schema, 'items'), part.trail, depth);
}

function hasMore({ schema }: Part): boolean {
  return ['properties', 'items', 'oneOf', 'anyOf'].some((key) => {
    const value = own(schema, key);
    return typeof value === 'object' && value !== null;
  });
}

/** With the name at the end of its `$ref`, as `Pet` of `#/components/schemas/Pet`. */
function readStop(reader: Reader, { stopped, ref }: Stop): Shape {
  const label = takeText(reader, ref.slice(ref.lastIndexOf('/') + 1));
  return { label: label ?? 'any', stopped, ref: takeText(reader, ref) };
}

/** Reads a schema that is already counted in the limit. */
function readShape(
  reader: Reader,
  value: unknown,
  trail: readonly string[],
  depth: number,
): Shape | undefined {
  const { parts, stop } = partsOf(reader, value, trail);
  const end = stop && readStop(reader, stop);
  if (parts.length === 0) return end;
  const label = parts.map(({ schema }) => typeLabel(schema)).find(isDefined);
  const description = parts.map(({ schema }) => textOf(own(schema, 'description'))).find(isDefined);
  const shape: Shape = {
    ...end,
    label: takeText(reader, label) ?? 'any',
    description: takeText(reader, description),
    isNullable: parts.some(isNullable),
    enum: valuesOf(reader, parts),
  };
  if (!parts.some(hasMore)) return shape;
  if (depth > MAX_DEPTH) {
    reader.isCut = true;
    return { ...shape, stopped: 'depth' };
  }
  return {
    ...shape,
    properties: propertiesOf(reader, parts, depth + 1),
    items: itemsOf(reader, parts, depth + 1),
    anyOf: choicesOf(reader, parts, depth + 1),
  };
}

/** Counts a schema in the limit, and reads it. */
function takeShape(
  reader: Reader,
  value: unknown,
  trail: readonly string[] = [],
  depth = 1,
): Shape | undefined {
  if (value === undefined) return undefined;
  return take(reader, 'shapes', [value])
    .map((schema) => readShape(reader, schema, trail, depth))
    .find(isDefined);
}

// Operations

function readParameter(reader: Reader, source: unknown): Parameter | undefined {
  const { value, trail, stop } = follow(reader, source);
  if (stop !== undefined) {
    const ref = takeText(reader, stop.ref);
    return ref === undefined ? undefined : { name: ref, isRequired: false };
  }
  const name = takeText(reader, own(value, 'name'));
  const place = takeText(reader, own(value, 'in'));
  if (name === undefined || place === undefined) return undefined;
  return {
    name,
    in: place,
    isRequired: own(value, 'required') === true,
    description: takeText(reader, own(value, 'description')),
    schema: takeShape(reader, own(value, 'schema'), trail),
  };
}

/** The parameters of the path and of the operation. The operation wins for the same name and place. */
function readParameters(reader: Reader, item: unknown, operation: unknown): readonly Parameter[] {
  const parameters = [item, operation]
    .flatMap((from) => take(reader, 'parts', listOf(own(from, 'parameters'))))
    .map((source) => readParameter(reader, source))
    .filter(isDefined);
  return [
    ...new Map(
      parameters.map((parameter) => [`${parameter.in ?? ''} ${parameter.name}`, parameter]),
    ).values(),
  ];
}

function readContents(reader: Reader, { value, trail }: Followed): readonly Content[] {
  return takeEntries(reader, 'parts', own(value, 'content')).flatMap(([type, content]) =>
    takeText(reader, type) === undefined
      ? []
      : [{ type, schema: takeShape(reader, own(content, 'schema'), trail) }],
  );
}

function readRequest(reader: Reader, source: unknown): RequestBody | undefined {
  const followed = follow(reader, source);
  if (followed.stop === undefined && !isFields(followed.value)) return undefined;
  return {
    isRequired: own(followed.value, 'required') === true,
    description: takeText(reader, own(followed.value, 'description')),
    contents: readContents(reader, followed),
    ref: takeText(reader, followed.stop?.ref),
  };
}

function readAnswers(reader: Reader, source: unknown): readonly Answer[] {
  return takeEntries(reader, 'parts', source).flatMap(([status, answer]) => {
    if (takeText(reader, status) === undefined) return [];
    const followed = follow(reader, answer);
    return [
      {
        status,
        description: takeText(reader, own(followed.value, 'description')),
        contents: readContents(reader, followed),
        ref: takeText(reader, followed.stop?.ref),
      },
    ];
  });
}

interface FoundOperation {
  readonly path: string;
  readonly method: string;
  readonly item: unknown;
  readonly operation: Fields;
}

/** The operations of all the paths, not read yet. A key with no `/` is not a path. */
function findOperations(reader: Reader): readonly FoundOperation[] {
  const paths = own(reader.root, 'paths');
  if (!isFields(paths)) return [];
  return Object.entries(paths)
    .filter(([path]) => path.startsWith('/'))
    .flatMap(([path, source]) => {
      const { value: item } = follow(reader, source);
      return METHODS.flatMap((method) => {
        const operation = own(item, method);
        return isFields(operation) ? [{ path, method, item, operation }] : [];
      });
    });
}

function readOperation(reader: Reader, found: FoundOperation): Operation {
  const { path, method, item, operation } = found;
  return {
    id: `${method} ${path}`,
    method,
    path,
    summary: takeText(reader, own(operation, 'summary')),
    description: takeText(reader, own(operation, 'description')),
    isDeprecated: own(operation, 'deprecated') === true,
    parameters: readParameters(reader, item, operation),
    request: readRequest(reader, own(operation, 'requestBody')),
    responses: readAnswers(reader, own(operation, 'responses')),
  };
}

/** The groups in the order of the tags, then as they appear, with the one of no tag at the end. */
function readGroups(reader: Reader): readonly OperationGroup[] {
  const groups = new Map<string, Operation[]>();
  for (const tag of listOf(own(reader.root, 'tags'))) {
    const name = textOf(own(tag, 'name'));
    if (name !== undefined) groups.set(name, []);
  }
  const others: Operation[] = [];
  for (const found of take(reader, 'operations', findOperations(reader))) {
    if (takeText(reader, found.path) === undefined) continue;
    const operation = readOperation(reader, found);
    // Only its first tag, so that an operation is on the page once.
    const name = textOf(listOf(own(found.operation, 'tags'))[0]);
    if (name === undefined) others.push(operation);
    else groups.set(name, [...(groups.get(name) ?? []), operation]);
  }
  return [
    ...[...groups].map(([name, operations]) => ({ name, operations })),
    { name: null, operations: others },
  ].filter(({ operations }) => operations.length > 0);
}

function readDescription(root: Fields): ApiDescription {
  const reader: Reader = {
    root,
    left: { operations: 500, shapes: 5000, parts: 50_000, refs: 20_000, text: 300_000 },
    found: new Map(),
    isCut: false,
  };
  const info = own(root, 'info');
  const version = own(info, 'version');
  const top = {
    title: takeText(reader, own(info, 'title')),
    // YAML reads `version: 1.1` as a number.
    version: typeof version === 'number' ? String(version) : takeText(reader, version),
    description: takeText(reader, own(info, 'description')),
    servers: listOf(own(root, 'servers'))
      .map((server) => takeText(reader, own(server, 'url')))
      .filter(isDefined),
  };
  const groups = readGroups(reader);
  return { ...top, groups, isCut: reader.isCut };
}

/** The value of a YAML text. JSON is YAML too. It throws when it cannot be read. */
function parseText(text: string): unknown {
  return parse(text, {
    maxAliasCount: MAX_YAML_ALIASES,
    // To compare each key with all the others takes seconds in a text with thousands of them.
    uniqueKeys: false,
    // No warning in the console.
    logLevel: 'error',
  });
}

/** Reads an OpenAPI 3.0 or 3.1 description from its text or its object. It never throws. */
export function readApi(source: string | object): ReadApiResult {
  try {
    const root = typeof source === 'string' ? parseText(source) : source;
    if (!isFields(root)) return { ok: false, reason: 'unreadable' };
    const version = textOf(own(root, 'openapi'));
    if (version === undefined || !/^3\.[01](?:\.\d|$)/.test(version)) {
      return { ok: false, reason: 'version' };
    }
    return { ok: true, api: readDescription(root) };
  } catch {
    // A text that is not YAML, aliases that grow too much, or a value too deep for the stack.
    return { ok: false, reason: 'unreadable' };
  }
}

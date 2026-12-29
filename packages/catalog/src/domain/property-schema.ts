/**
 * Blueprint property definitions: a restricted JSON Schema subset (spec,
 * "Property types"; design D6, ADR-0008). `parsePropertyDefinition`
 * meta-validates one property definition and never performs network I/O: a
 * disallowed keyword such as `$ref` is rejected purely because it is not a
 * known keyword for the declared `type`, without ever being dereferenced.
 */
import { invalidField, isIconName } from './customization-document.js';
import { CatalogError } from './errors.js';
import { parseLocalizedText, type LocalizedText } from './localized-text.js';
import { parsePattern } from './pattern.js';
import { defaultCatalogLimits } from './limits.js';
import { UNSAFE_KEYS } from './safe-parse.js';

export type StringFormat = 'date-time' | 'url' | 'email' | 'markdown' | 'yaml' | 'proto' | 'timer';

/** What the value of a property shows as a page of its own (060 design D4). */
export const PAGE_SPECS = ['embedded-url', 'open-api', 'async-api'] as const;

export type PageSpec = (typeof PAGE_SPECS)[number];

/** The palette of `enumColors` (047 design D3). The web app maps each name to its theme tokens. */
export const ENUM_COLORS = [
  'blue',
  'teal',
  'green',
  'yellow',
  'orange',
  'red',
  'pink',
  'purple',
  'brown',
  'gray',
] as const;

export type EnumColor = (typeof ENUM_COLORS)[number];

/** From an enum value, written as a string, to its color. Presentation only. */
export type EnumColors = Record<string, EnumColor>;

export interface StringPropertyDefinition {
  type: 'string';
  title: LocalizedText;
  icon?: string;
  format?: StringFormat;
  spec?: PageSpec;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  enum?: string[];
  enumColors?: EnumColors;
  default?: string;
}

export interface NumberPropertyDefinition {
  type: 'number' | 'integer';
  title: LocalizedText;
  icon?: string;
  minimum?: number;
  maximum?: number;
  enum?: number[];
  enumColors?: EnumColors;
  default?: number;
}

export interface BooleanPropertyDefinition {
  type: 'boolean';
  title: LocalizedText;
  icon?: string;
  default?: boolean;
}

export type ArrayItemDefinition =
  | Omit<StringPropertyDefinition, 'title' | 'icon' | 'spec'>
  | Omit<NumberPropertyDefinition, 'title' | 'icon'>
  | Omit<BooleanPropertyDefinition, 'title' | 'icon'>;

export interface ArrayPropertyDefinition {
  type: 'array';
  title: LocalizedText;
  icon?: string;
  items: ArrayItemDefinition;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
}

export interface ObjectPropertyDefinition {
  type: 'object';
  title: LocalizedText;
  icon?: string;
  /** A link with a text: `{ url, displayText }` (060 design D7). */
  format?: 'labeled-url';
  spec?: PageSpec;
}

export type PropertyDefinition =
  | StringPropertyDefinition
  | NumberPropertyDefinition
  | BooleanPropertyDefinition
  | ArrayPropertyDefinition
  | ObjectPropertyDefinition;

export const isTimer = (definition: PropertyDefinition | undefined): boolean =>
  definition?.type === 'string' && definition.format === 'timer';

export const isPage = (definition: PropertyDefinition): boolean =>
  'spec' in definition && definition.spec !== undefined;

export const STRING_FORMATS: ReadonlySet<string> = new Set([
  'date-time',
  'url',
  'email',
  'markdown',
  'yaml',
  'proto',
  'timer',
]);

/** Those of a value inside of a list, where nothing would happen when a timer ends. */
const ITEM_FORMATS: ReadonlySet<string> = new Set(
  [...STRING_FORMATS].filter((format) => format !== 'proto' && format !== 'timer'),
);

/** A date, and nothing that somebody else chose: a fixed one is in the past for every new entity. */
const TIMER_KEYWORDS: ReadonlySet<string> = new Set(['type', 'title', 'icon', 'format']);

/** Keywords allowed on a top-level property definition, one set per `type`. */
const STRING_PROPERTY_KEYWORDS: ReadonlySet<string> = new Set([
  'type',
  'title',
  'icon',
  'format',
  'spec',
  'minLength',
  'maxLength',
  'pattern',
  'enum',
  'enumColors',
  'default',
]);
const NUMBER_PROPERTY_KEYWORDS: ReadonlySet<string> = new Set([
  'type',
  'title',
  'icon',
  'minimum',
  'maximum',
  'enum',
  'enumColors',
  'default',
]);
const BOOLEAN_PROPERTY_KEYWORDS: ReadonlySet<string> = new Set([
  'type',
  'title',
  'icon',
  'default',
]);
const ARRAY_PROPERTY_KEYWORDS: ReadonlySet<string> = new Set([
  'type',
  'title',
  'icon',
  'items',
  'minItems',
  'maxItems',
  'uniqueItems',
]);
const OBJECT_PROPERTY_KEYWORDS: ReadonlySet<string> = new Set([
  'type',
  'title',
  'icon',
  'format',
  'spec',
]);

/** The same keyword sets, minus `title` and `icon`, for an array's `items` definition. */
const STRING_ITEM_KEYWORDS: ReadonlySet<string> = new Set([
  'type',
  'format',
  'minLength',
  'maxLength',
  'pattern',
  'enum',
  'enumColors',
  'default',
]);
const NUMBER_ITEM_KEYWORDS: ReadonlySet<string> = new Set([
  'type',
  'minimum',
  'maximum',
  'enum',
  'enumColors',
  'default',
]);
const BOOLEAN_ITEM_KEYWORDS: ReadonlySet<string> = new Set(['type', 'default']);

function propertyKeywordsForType(type: string): ReadonlySet<string> | undefined {
  switch (type) {
    case 'string':
      return STRING_PROPERTY_KEYWORDS;
    case 'number':
    case 'integer':
      return NUMBER_PROPERTY_KEYWORDS;
    case 'boolean':
      return BOOLEAN_PROPERTY_KEYWORDS;
    case 'array':
      return ARRAY_PROPERTY_KEYWORDS;
    case 'object':
      return OBJECT_PROPERTY_KEYWORDS;
    default:
      return undefined;
  }
}

function itemKeywordsForType(type: string): ReadonlySet<string> | undefined {
  switch (type) {
    case 'string':
      return STRING_ITEM_KEYWORDS;
    case 'number':
    case 'integer':
      return NUMBER_ITEM_KEYWORDS;
    case 'boolean':
      return BOOLEAN_ITEM_KEYWORDS;
    default:
      return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Fails closed with a single issue at `path` (the caller decides the field). */
function fail(path: string): never {
  const message = 'Property definition is invalid';
  throw new CatalogError('CATALOG_VALIDATION_FAILED', message, {
    issues: [{ path, message }],
  });
}

/** Any key of `value` outside `known` is an unrecognized keyword or construct. */
function rejectUnknownKeys(
  value: Record<string, unknown>,
  known: ReadonlySet<string>,
  path: string,
): void {
  for (const key of Object.keys(value)) {
    if (!known.has(key)) fail(`${path}/${key}`);
  }
}

function parseNumberKeyword(value: unknown, path: string): number {
  if (typeof value !== 'number' || Number.isNaN(value)) fail(path);
  return value;
}

function parseBooleanKeyword(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail(path);
  return value;
}

function rejectIfTooManyEnumEntries(entries: readonly unknown[]): void {
  if (entries.length > defaultCatalogLimits.enum.maxEntries) {
    throw new CatalogError('CATALOG_LIMIT_EXCEEDED', 'Too many enum entries', {
      details: { limit: 'enum.maxEntries' },
    });
  }
}

function isEnumColor(value: unknown): value is EnumColor {
  return (ENUM_COLORS as readonly unknown[]).includes(value);
}

/**
 * Validates `enumColors` against the already parsed `enum` of the same
 * definition. Every issue is reported at `path` itself, never at a key: a key
 * is an enum value, which is tenant text.
 */
function parseEnumColors(
  value: unknown,
  enumValues: readonly (string | number)[] | undefined,
  path: string,
): EnumColors {
  if (!isRecord(value) || enumValues === undefined) fail(path);

  const allowedKeys = new Set(enumValues.map(String));
  const result = Object.create(null) as EnumColors;
  for (const [key, color] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(key) || !allowedKeys.has(key) || !isEnumColor(color)) fail(path);
    result[key] = color;
  }
  return result;
}

/** What each kind of page can be read from. An object is read as it is. */
const SPEC_FORMATS: Readonly<Record<PageSpec, readonly unknown[]>> = {
  'embedded-url': ['url'],
  'open-api': ['url', 'yaml', undefined],
  'async-api': ['url', 'yaml', undefined],
};

/** Validates `spec` against what the property holds. */
function parsePageSpec(value: Record<string, unknown>, path: string): { spec?: PageSpec } {
  if (!('spec' in value)) return {};
  const spec = PAGE_SPECS.find((one) => one === value['spec']);
  const { type, format } = value;
  const isText = type === 'string' && format === undefined;
  if (spec === undefined || isText || !SPEC_FORMATS[spec].includes(format)) fail(`${path}/spec`);
  return { spec };
}

/** Validates the `string`-specific keywords, shared by properties and array items. */
function parseStringKeywords(
  value: Record<string, unknown>,
  path: string,
  formats = STRING_FORMATS,
): Omit<StringPropertyDefinition, 'type' | 'title' | 'icon' | 'spec'> {
  const result: Omit<StringPropertyDefinition, 'type' | 'title' | 'icon' | 'spec'> = {};

  if ('format' in value) {
    const format = value['format'];
    if (typeof format !== 'string' || !formats.has(format)) fail(`${path}/format`);
    if (format === 'timer') rejectUnknownKeys(value, TIMER_KEYWORDS, path);
    result.format = format as StringFormat;
  }
  if ('minLength' in value)
    result.minLength = parseNumberKeyword(value['minLength'], `${path}/minLength`);
  if ('maxLength' in value)
    result.maxLength = parseNumberKeyword(value['maxLength'], `${path}/maxLength`);
  if ('pattern' in value) result.pattern = parsePattern(value['pattern'], `${path}/pattern`);
  if ('enum' in value) {
    const rawEnum = value['enum'];
    if (!Array.isArray(rawEnum) || rawEnum.some((item) => typeof item !== 'string')) {
      fail(`${path}/enum`);
    }
    rejectIfTooManyEnumEntries(rawEnum);
    result.enum = rawEnum as string[];
  }
  if ('enumColors' in value) {
    result.enumColors = parseEnumColors(value['enumColors'], result.enum, `${path}/enumColors`);
  }
  if ('default' in value) {
    const rawDefault = value['default'];
    if (typeof rawDefault !== 'string') fail(`${path}/default`);
    result.default = rawDefault;
  }

  return result;
}

/** Validates the `number`/`integer`-specific keywords, shared by properties and array items. */
function parseNumberKeywords(
  value: Record<string, unknown>,
  path: string,
): Omit<NumberPropertyDefinition, 'type' | 'title' | 'icon'> {
  const result: Omit<NumberPropertyDefinition, 'type' | 'title' | 'icon'> = {};

  if ('minimum' in value) result.minimum = parseNumberKeyword(value['minimum'], `${path}/minimum`);
  if ('maximum' in value) result.maximum = parseNumberKeyword(value['maximum'], `${path}/maximum`);
  if ('enum' in value) {
    const rawEnum = value['enum'];
    if (!Array.isArray(rawEnum)) fail(`${path}/enum`);
    const parsedEnum = rawEnum.map((item, index) =>
      parseNumberKeyword(item, `${path}/enum/${String(index)}`),
    );
    rejectIfTooManyEnumEntries(parsedEnum);
    result.enum = parsedEnum;
  }
  if ('enumColors' in value) {
    result.enumColors = parseEnumColors(value['enumColors'], result.enum, `${path}/enumColors`);
  }
  if ('default' in value) result.default = parseNumberKeyword(value['default'], `${path}/default`);

  return result;
}

/** Validates the `boolean`-specific keywords, shared by properties and array items. */
function parseBooleanKeywords(
  value: Record<string, unknown>,
  path: string,
): Omit<BooleanPropertyDefinition, 'type' | 'title' | 'icon'> {
  const result: Omit<BooleanPropertyDefinition, 'type' | 'title' | 'icon'> = {};
  if ('default' in value) result.default = parseBooleanKeyword(value['default'], `${path}/default`);
  return result;
}

/** Validates an `array`'s `items` definition: a primitive type, never nested `object` or `array`. */
function parseArrayItemDefinition(value: unknown, path: string): ArrayItemDefinition {
  if (!isRecord(value)) fail(`${path}/type`);

  const rawType = value['type'];
  const knownKeys = typeof rawType === 'string' ? itemKeywordsForType(rawType) : undefined;
  if (typeof rawType !== 'string' || !knownKeys) fail(`${path}/type`);

  rejectUnknownKeys(value, knownKeys, path);

  if (rawType === 'string') {
    return { type: 'string', ...parseStringKeywords(value, path, ITEM_FORMATS) };
  }
  if (rawType === 'boolean') return { type: 'boolean', ...parseBooleanKeywords(value, path) };
  return { type: rawType as 'number' | 'integer', ...parseNumberKeywords(value, path) };
}

/** Validates the `object`-specific keywords. */
function parseObjectKeywords(
  value: Record<string, unknown>,
  path: string,
): Omit<ObjectPropertyDefinition, 'type' | 'title' | 'icon'> {
  const { format } = value;
  if (format !== undefined && format !== 'labeled-url') fail(`${path}/format`);
  return { ...(format && { format }), ...parsePageSpec(value, path) };
}

/** Validates the `array`-specific keywords: `items` plus size and uniqueness. */
function parseArrayKeywords(
  value: Record<string, unknown>,
  path: string,
): Omit<ArrayPropertyDefinition, 'type' | 'title' | 'icon'> {
  if (!('items' in value)) fail(`${path}/items`);

  const result: Omit<ArrayPropertyDefinition, 'type' | 'title' | 'icon'> = {
    items: parseArrayItemDefinition(value['items'], `${path}/items`),
  };
  if ('minItems' in value)
    result.minItems = parseNumberKeyword(value['minItems'], `${path}/minItems`);
  if ('maxItems' in value)
    result.maxItems = parseNumberKeyword(value['maxItems'], `${path}/maxItems`);
  if ('uniqueItems' in value) {
    result.uniqueItems = parseBooleanKeyword(value['uniqueItems'], `${path}/uniqueItems`);
  }
  return result;
}

/** Validates the keywords that every top-level property accepts, whatever its `type`. */
function parseCommonKeywords(
  value: Record<string, unknown>,
  path: string,
): { title: LocalizedText; icon?: string } {
  const { localizedText, icon: iconLimits } = defaultCatalogLimits;
  const title = parseLocalizedText(value['title'], `${path}/title`, localizedText.title.maxLength);
  if (!('icon' in value)) return { title };

  const icon = value['icon'];
  if (!isIconName(icon, iconLimits.maxLength)) fail(`${path}/icon`);
  return { title, icon };
}

/**
 * Meta-validates one property definition (spec, "Property types"; design
 * D6). `path` is the JSON Pointer of the property itself, for example
 * `/schema/properties/docs`. Every schema is effectively `.strict()`: any
 * key that is not a known keyword for the declared `type` - including
 * `$ref`, `$id`, `$defs`, `if`/`then`/`else`, a nested object schema, or an
 * unknown `format` - is rejected at `${path}/<key>`, without ever being
 * dereferenced or otherwise interpreted.
 */
export function parsePropertyDefinition(value: unknown, path: string): PropertyDefinition {
  if (!isRecord(value)) fail(`${path}/type`);

  const rawType = value['type'];
  const knownKeys = typeof rawType === 'string' ? propertyKeywordsForType(rawType) : undefined;
  if (typeof rawType !== 'string' || !knownKeys) fail(`${path}/type`);
  if ('specAuthentication' in value) {
    invalidField(`${path}/specAuthentication`, 'A page with a sign-in of its own is not supported');
  }

  rejectUnknownKeys(value, knownKeys, path);

  const common = parseCommonKeywords(value, path);

  switch (rawType) {
    case 'string':
      return {
        type: 'string',
        ...common,
        ...parseStringKeywords(value, path),
        ...parsePageSpec(value, path),
      };
    case 'number':
    case 'integer':
      return { type: rawType, ...common, ...parseNumberKeywords(value, path) };
    case 'boolean':
      return { type: 'boolean', ...common, ...parseBooleanKeywords(value, path) };
    case 'array':
      return { type: 'array', ...common, ...parseArrayKeywords(value, path) };
    default:
      return { type: 'object', ...common, ...parseObjectKeywords(value, path) };
  }
}

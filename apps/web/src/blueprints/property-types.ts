/** The types of a property as the form names them (061 design D3): a type with its format. */
import { asObject, type Json } from '../workflow-graph/json.js';

import { without } from './definition.js';

const TYPES = {
  text: { type: 'string' },
  number: { type: 'number' },
  integer: { type: 'integer' },
  boolean: { type: 'boolean' },
  dateTime: { type: 'string', format: 'date-time' },
  url: { type: 'string', format: 'url' },
  email: { type: 'string', format: 'email' },
  markdown: { type: 'string', format: 'markdown' },
  yaml: { type: 'string', format: 'yaml' },
  list: { type: 'array', items: { type: 'string' } },
  object: { type: 'object' },
} as const satisfies Record<string, Json>;

export type PropertyType = keyof typeof TYPES;
export const PROPERTY_TYPES = Object.keys(TYPES) as PropertyType[];
/** The items of a list are neither lists nor objects. */
export const ITEM_TYPES = PROPERTY_TYPES.filter((type) => type !== 'list' && type !== 'object');
/** jq has one type of number. */
export const CALCULATION_TYPES = PROPERTY_TYPES.filter((type) => type !== 'integer');
/** Those of a calculation have no format. */
export const CALCULATION_ITEM_TYPES = ['text', 'number', 'boolean'] as const;

/** `undefined` for one that is only for the JSON. */
export function typeOf(schema: unknown): PropertyType | undefined {
  const { type, format } = asObject(schema) ?? {};
  return PROPERTY_TYPES.find((name) => {
    const shape: Json = TYPES[name];
    return shape['type'] === type && shape['format'] === format;
  });
}

/** What only means something for the type before is taken out. */
export function setType(schema: Json, type: PropertyType): Json {
  const others = without(
    schema,
    ...['type', 'format', 'items', 'default', 'enum', 'enumColors', 'pattern'],
    ...['minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems', 'uniqueItems'],
  );
  return { ...others, ...TYPES[type] };
}

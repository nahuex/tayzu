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
  timer: { type: 'string', format: 'timer' },
  proto: { type: 'string', format: 'proto' },
  labeledUrl: { type: 'object', format: 'labeled-url' },
  embeddedPage: { type: 'string', format: 'url', spec: 'embedded-url' },
  openApi: { type: 'string', format: 'yaml', spec: 'open-api' },
  asyncApi: { type: 'string', format: 'yaml', spec: 'async-api' },
} as const satisfies Record<string, Json>;

export type PropertyType = keyof typeof TYPES;
export const PROPERTY_TYPES = Object.keys(TYPES) as PropertyType[];
/** Only for a property that somebody writes (060 design D1, D4 and D7). */
const ONLY_WRITTEN: readonly PropertyType[] = [
  'timer',
  'proto',
  'labeledUrl',
  'embeddedPage',
  'openApi',
  'asyncApi',
];
/** The status is written by who observes: nothing would start when it ends. */
export const STATUS_TYPES = PROPERTY_TYPES.filter((type) => type !== 'timer');
/** The items of a list are neither lists nor objects. */
export const ITEM_TYPES = PROPERTY_TYPES.filter(
  (type) => type !== 'list' && type !== 'object' && !ONLY_WRITTEN.includes(type),
);
/** jq has one type of number. */
export const CALCULATION_TYPES = PROPERTY_TYPES.filter(
  (type) => type !== 'integer' && !ONLY_WRITTEN.includes(type),
);
/** With no default, no values and no limits. */
export const TYPES_ALONE: readonly PropertyType[] = ['object', 'labeledUrl', 'timer', 'list'];
/** Those of a calculation have no format. */
export const CALCULATION_ITEM_TYPES = ['text', 'number', 'boolean'] as const;

/** `undefined` for one that is only for the JSON. */
export function typeOf(schema: unknown): PropertyType | undefined {
  const { type, format, spec } = asObject(schema) ?? {};
  return PROPERTY_TYPES.find((name) => {
    const shape: Json = TYPES[name];
    return shape['type'] === type && shape['format'] === format && shape['spec'] === spec;
  });
}

/** What only means something for the type before is taken out. */
export function setType(schema: Json, type: PropertyType): Json {
  const others = without(
    schema,
    ...['type', 'format', 'spec', 'items', 'default', 'enum', 'enumColors', 'pattern'],
    ...['minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems', 'uniqueItems'],
  );
  return { ...others, ...TYPES[type] };
}

/** The fields of the panel of a form (010 design D9), each at its place in the node. */
import {
  fieldTitle,
  hasPages,
  isEntityType,
  pagesOf,
  propertiesOf,
  readForm,
  typeOf,
} from './form-changes.js';
import type { FieldName, StepField } from './fields.js';
import { asList, asObject, asText, type Json } from './json.js';

export type Path = readonly string[];
export const FORM_PATH: Path = ['config', 'userInputs'];
export const PLACES_PATH: Path = ['config', 'contexts'];

const TEXT_TYPES: ReadonlySet<string | undefined> = new Set([
  'text',
  'markdown',
  'yaml',
  'email',
  'url',
  'dateTime',
  'entity',
  'user',
  'team',
]);

export const isComputed = (value: unknown): boolean => {
  const query = asObject(value);
  return query !== undefined && Object.hasOwn(query, 'jqQuery');
};

/** Of one field of the form. Its type and "Required" are not of one place in the node. */
export function optionsOf(name: string, property: Json): readonly StepField[] {
  const type = typeOf(property);
  const at = (kind: 'text' | 'long' | 'json' | 'expression', label: FieldName, ...path: Path) =>
    ({ kind, name: label, path: [...FORM_PATH, 'properties', name, ...path] }) as const;
  const hasChoices = type === 'text' || type === 'number' || type === 'integer';
  return [
    at('text', 'inputTitle', 'title'),
    at('text', 'inputDescription', 'description'),
    ...(isEntityType(type)
      ? [at('text', 'blueprint', ...(type === 'entity' ? [] : ['items']), 'blueprint')]
      : []),
    ...(hasChoices ? [at('json', 'choices', 'enum')] : []),
    isComputed(property['default'])
      ? at('expression', 'computedDefault', 'default')
      : at(TEXT_TYPES.has(type) ? 'text' : 'json', 'default', 'default'),
    at('expression', 'visible', 'visible'),
    at('expression', 'disabled', 'disabled'),
    at('expression', 'readOnly', 'readOnly'),
    ...(isEntityType(type) ? [at('json', 'dataset', 'dataset'), at('json', 'sort', 'sort')] : []),
  ];
}

export const pagePath = (index: number): Path => [...FORM_PATH, 'steps', String(index)];

export const pageTitle = (index: number): StepField => ({
  kind: 'text',
  name: 'pageTitle',
  path: [...pagePath(index), 'title'],
});

/** Of the rules of a page, or of the form. */
export const rulesPath = (page: number | undefined): Path => [
  ...(page === undefined ? FORM_PATH : pagePath(page)),
  'validations',
];

export const ruleFields = (rules: Path, index: number): readonly StepField[] => [
  { kind: 'text', name: 'constraint', path: [...rules, String(index), 'constraint'] },
  { kind: 'text', name: 'message', path: [...rules, String(index), 'message'] },
];

export const PLACES = ['ENTITY', 'CREATE_ENTITY', 'SELF_SERVICE_HUB'] as const;

/** `on` is not here: to change it changes the others. */
export function placeFields(index: number, place: unknown, form: Json): readonly StepField[] {
  const path = [...PLACES_PATH, String(index)];
  switch (asObject(place)?.['on']) {
    case 'ENTITY': {
      const names = Object.entries(propertiesOf(form)).flatMap(([name, property]) =>
        typeOf(property) === 'entity' ? [name] : [],
      );
      return [
        {
          kind: 'choice',
          name: 'offerField',
          path: [...path, 'userInput'],
          options: names,
          isLiteral: true,
          texts: Object.fromEntries(names.map((name) => [name, fieldTitle(form, name)])),
        },
      ];
    }
    case 'CREATE_ENTITY':
      return [{ kind: 'text', name: 'blueprint', path: [...path, 'blueprintIdentifier'] }];
    case 'SELF_SERVICE_HUB':
      return [{ kind: 'flag', name: 'inHub', path: [...path, 'visible'], byDefault: true }];
    default:
      return [];
  }
}

export const LOOK_FIELDS: readonly StepField[] = [
  {
    kind: 'choice',
    name: 'variant',
    path: ['config', 'variant'],
    options: ['DEFAULT', 'ALERT'],
    byDefault: 'DEFAULT',
  },
  { kind: 'text', name: 'openText', path: ['config', 'actionCardButtonText'] },
  { kind: 'text', name: 'launchText', path: ['config', 'executeActionButtonText'] },
];

const FORM_TRIGGERS: ReadonlySet<string | undefined> = new Set([
  'SELF_SERVE_TRIGGER',
  'WORKFLOW_TRIGGER',
]);

/** The form of a node, when its panel can draw it. */
export function formIn(node: unknown): Json | undefined {
  const config = asObject(asObject(node)?.['config']);
  if (config === undefined || !FORM_TRIGGERS.has(asText(config['type']))) return undefined;
  return readForm(config['userInputs']);
}

export const placesIn = (node: unknown): readonly unknown[] =>
  asList(asObject(asObject(node)?.['config'])?.['contexts']) ?? [];

/** All that the panel of a form has, to know which one the server refused. */
export function formFieldsOf(node: unknown): readonly StepField[] {
  const form = formIn(node);
  if (form === undefined) return [];
  const properties = propertiesOf(form);
  const pages = hasPages(form) ? pagesOf(form).map((_, index) => index) : [undefined];
  const rules = pages.flatMap((page) => {
    const path = rulesPath(page);
    const owner = page === undefined ? form : asObject(asList(form['steps'])?.[page]);
    const list = asList(owner?.['validations']) ?? [];
    return list.flatMap((_, index) => ruleFields(path, index));
  });
  return [
    ...Object.entries(properties).flatMap(([name, property]) =>
      optionsOf(name, asObject(property) ?? {}),
    ),
    ...pages.flatMap((page) => (page === undefined ? [] : [pageTitle(page)])),
    ...rules,
    ...placesIn(node).flatMap((place, index): StepField[] => [
      ...placeFields(index, place, form),
      { kind: 'text', name: 'on', path: [...PLACES_PATH, String(index), 'on'] },
    ]),
    ...LOOK_FIELDS,
    // Anything else of it.
    { kind: 'json', name: 'formInputs', path: FORM_PATH },
  ];
}

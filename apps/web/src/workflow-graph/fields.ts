/** The fields of each type of step in its panel (008 design D3). What is not here is in the JSON. */
import { formFieldsOf, formIn } from './form-fields.js';
import { asList, asObject, asText } from './json.js';
import { type StepType, TIMER_EVENT } from './changes.js';

export type FieldName =
  | 'published'
  | 'formInputs'
  | 'permissions'
  | 'event'
  | 'blueprint'
  | 'property'
  | 'ruleDate'
  | 'condition'
  | 'cron'
  | 'gives'
  | 'workflow'
  | 'results'
  | 'url'
  | 'method'
  | 'headers'
  | 'body'
  | 'synchronized'
  | 'minutes'
  | 'onTimeout'
  | 'onFailure'
  | 'links'
  | 'verbose'
  | 'mapping'
  | 'ways'
  | 'question'
  | 'buttons'
  | 'responders'
  | 'launcher'
  | 'trigger'
  | 'wait'
  | 'inputTitle'
  | 'inputDescription'
  | 'choices'
  | 'default'
  | 'computedDefault'
  | 'visible'
  | 'disabled'
  | 'readOnly'
  | 'dataset'
  | 'sort'
  | 'pageTitle'
  | 'constraint'
  | 'message'
  | 'on'
  | 'offerField'
  | 'inHub'
  | 'variant'
  | 'openText'
  | 'launchText';

interface FieldBase {
  /** Of its label. */
  readonly name: FieldName;
  /** In the node. */
  readonly path: readonly string[];
  /** Whether the others make it something to fill in. */
  readonly when?: (node: unknown) => boolean;
}

export type StepField = FieldBase &
  /** An expression is a text, and `true` or `false` is one too. */
  (
    | { readonly kind: 'text' | 'long' | 'number' | 'json' | 'expression' }
    | { readonly kind: 'flag'; readonly byDefault: boolean }
    | {
        readonly kind: 'choice';
        readonly options: readonly string[];
        /** What it says without one, when that means something. */
        readonly whenEmpty?: 'anyDate';
        /** What it is when nobody wrote it. */
        readonly byDefault?: string;
        /** With no text of their own, such as the methods. */
        readonly isLiteral?: boolean;
        /** The text of each one, when it comes from the definition. */
        readonly texts?: Readonly<Record<string, string>>;
      }
  );

/** The value at `path`, or `undefined`. */
export function valueAt(node: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((value, name) => {
    const list = asList(value);
    if (list !== undefined) return list[Number(name)];
    const object = asObject(value);
    return object !== undefined && Object.hasOwn(object, name) ? object[name] : undefined;
  }, node);
}

const inConfig = (...path: readonly string[]) => ['config', ...path];
const simple = (
  kind: 'text' | 'long' | 'number' | 'json',
  name: FieldName,
  ...path: readonly string[]
): StepField => ({ kind, name, path: inConfig(...path) });
const flag = (name: FieldName, key: string, byDefault: boolean): StepField => ({
  kind: 'flag',
  name,
  path: inConfig(key),
  byDefault,
});

const PUBLISHED = flag('published', 'published', true);
const ON_FAILURE: StepField = {
  kind: 'choice',
  name: 'onFailure',
  path: inConfig('onFailure'),
  options: ['terminate', 'continue'],
  byDefault: 'terminate',
};
const ON_TIMEOUT: StepField = {
  kind: 'choice',
  name: 'onTimeout',
  path: inConfig('onTimeout'),
  options: ['fail', 'continue'],
  byDefault: 'fail',
};
const MINUTES = simple('number', 'minutes', 'timeoutMinutes');
const GIVES: StepField = { kind: 'json', name: 'gives', path: ['variables'] };

const waitsForReport = (node: unknown): boolean =>
  valueAt(node, inConfig('synchronized')) === false;
const waitsForRun = (node: unknown): boolean => valueAt(node, inConfig('wait')) !== false;

/** Only one that its own part of the panel cannot draw. */
const FORM_INPUTS: StepField = {
  ...simple('json', 'formInputs', 'userInputs'),
  when: (node) => formIn(node) === undefined,
};

const isTimerEvent = (node: unknown): boolean =>
  valueAt(node, inConfig('event', 'type')) === TIMER_EVENT;
/** The results of the rules, whose dates are not properties that somebody writes (057 design D3). */
const isOfRules = (node: unknown): boolean =>
  valueAt(node, inConfig('event', 'blueprintIdentifier')) === '_rule_result';

const FIELDS: Readonly<Record<StepType, readonly StepField[]>> = {
  SELF_SERVE_TRIGGER: [PUBLISHED, FORM_INPUTS, simple('json', 'permissions', 'permissions')],
  EVENT_TRIGGER: [
    PUBLISHED,
    {
      kind: 'choice',
      name: 'event',
      path: inConfig('event', 'type'),
      options: [
        'ENTITY_CREATED',
        'ENTITY_UPDATED',
        'ENTITY_DELETED',
        'ANY_ENTITY_CHANGE',
        TIMER_EVENT,
      ],
    },
    simple('text', 'blueprint', 'event', 'blueprintIdentifier'),
    {
      ...simple('text', 'property', 'event', 'propertyIdentifier'),
      when: (node) => isTimerEvent(node) && !isOfRules(node),
    },
    {
      kind: 'choice',
      name: 'ruleDate',
      path: inConfig('event', 'propertyIdentifier'),
      options: ['due_date', 'reminder_date'],
      whenEmpty: 'anyDate',
      when: (node) => isTimerEvent(node) && isOfRules(node),
    },
    simple('json', 'condition', 'condition'),
  ],
  SCHEDULE_TRIGGER: [PUBLISHED, simple('text', 'cron', 'cron')],
  WORKFLOW_TRIGGER: [PUBLISHED, FORM_INPUTS, simple('json', 'gives', 'output')],
  WORKFLOW_RUN_CONCLUDED_TRIGGER: [
    PUBLISHED,
    simple('text', 'workflow', 'workflowIdentifier'),
    simple('json', 'results', 'results'),
  ],
  WEBHOOK: [
    simple('text', 'url', 'url'),
    {
      kind: 'choice',
      name: 'method',
      path: inConfig('method'),
      options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      byDefault: 'POST',
      isLiteral: true,
    },
    simple('json', 'headers', 'headers'),
    simple('json', 'body', 'body'),
    flag('synchronized', 'synchronized', true),
    { ...MINUTES, when: waitsForReport },
    { ...ON_TIMEOUT, when: waitsForReport },
    ON_FAILURE,
    simple('json', 'links', 'links'),
    flag('verbose', 'verbose', false),
    GIVES,
  ],
  UPSERT_ENTITY: [
    simple('text', 'blueprint', 'blueprintIdentifier'),
    simple('json', 'mapping', 'mapping'),
    ON_FAILURE,
    GIVES,
  ],
  CONDITION: [simple('json', 'ways', 'outlets')],
  INPUT: [
    simple('long', 'question', 'description'),
    simple('json', 'buttons', 'userInputs'),
    simple('json', 'ways', 'outlets'),
    simple('json', 'responders', 'responders'),
    MINUTES,
    ON_TIMEOUT,
    flag('launcher', 'allowLauncher', false),
  ],
  EXECUTE_WORKFLOW: [
    simple('text', 'workflow', 'workflowIdentifier'),
    simple('text', 'trigger', 'triggerIdentifier'),
    simple('json', 'formInputs', 'input'),
    flag('wait', 'wait', true),
    { ...MINUTES, when: waitsForRun },
    { ...ON_FAILURE, when: waitsForRun },
    GIVES,
  ],
};

/** Those to show now. Undefined for a type that this page does not know. */
export function fieldsOf(node: unknown): readonly StepField[] | undefined {
  const type = asText(valueAt(node, inConfig('type')));
  if (type === undefined || !Object.hasOwn(FIELDS, type)) return undefined;
  return FIELDS[type as StepType].filter(({ when }) => when === undefined || when(node));
}

/** Also those of its form. */
export const allFieldsOf = (node: unknown): readonly StepField[] => [
  ...(fieldsOf(node) ?? []),
  ...formFieldsOf(node),
];

export const keyOf = (step: string, path: readonly string[]): string =>
  JSON.stringify([step, ...path]);

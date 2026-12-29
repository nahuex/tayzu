/** The node that asks people, and waits for their answer (055 design D1). */
import type { UserInputs } from './inputs.js';
import { readUserInputs } from './inputs.js';
import {
  childPath,
  IDENTIFIER_PATTERN,
  readBoolean,
  readChoice,
  readInteger,
  readList,
  readMatch,
  readObject,
  readStructure,
  readTitle,
  refuse,
} from './read.js';
import { readPeople, type People } from './people.js';
import type { Template } from './template.js';
import { readTemplate } from './values.js';

const VARIANTS = ['primary', 'secondary', 'danger'] as const;
const MAX_BUTTONS = 5;
const MAX_RESPONDERS = 20;
export const MAX_WAIT_MINUTES = 30 * 24 * 60;
const DEFAULT_WAIT_MINUTES = 7 * 24 * 60;

export interface Button {
  readonly identifier: string;
  readonly label: string;
  readonly variant: (typeof VARIANTS)[number];
}

export interface InputOutlet {
  /** The only one. */
  readonly evaluationMethod: 'button';
  /** Of its button. */
  readonly identifier: string;
  readonly title?: string;
  readonly numOfResponders: number;
}

export interface InputConfig {
  readonly type: 'INPUT';
  readonly description: Template;
  readonly userInputs: UserInputs & { readonly buttons: readonly Button[] };
  readonly outlets: readonly InputOutlet[];
  readonly responders: People;
  readonly timeoutMinutes: number;
  readonly onTimeout: 'fail' | 'continue';
  /** Whether who caused the run can answer too. */
  readonly allowLauncher: boolean;
}

/** What a run stores when it begins to wait, so that a later version changes nothing of it. */
export interface Asks extends Pick<InputConfig, 'outlets' | 'responders' | 'allowLauncher'> {
  /** As people see it. */
  readonly description: string;
  readonly userInputs: UserInputs;
  readonly buttons: readonly Button[];
}

/** Each item has an `identifier` that no other one has. */
function readNamed<Item extends { readonly identifier: string }>(
  value: unknown,
  path: string,
  read: (item: unknown, path: string) => Item,
): readonly Item[] {
  const seen = new Set<string>();
  return readList(value, path).map((item, index) => {
    const at = childPath(path, index);
    const result = read(item, at);
    if (seen.has(result.identifier)) refuse(`${at}/identifier`, 'Is already there');
    seen.add(result.identifier);
    return result;
  });
}

function readButton(value: unknown, path: string): Button {
  const { identifier, label, variant } = readStructure(value, path, [
    'identifier',
    'label',
    'variant',
  ]);
  return {
    identifier: readMatch(identifier, `${path}/identifier`, IDENTIFIER_PATTERN),
    label: readTitle(label, `${path}/label`),
    variant: readChoice(variant, `${path}/variant`, VARIANTS, 'secondary'),
  };
}

function readOutlet(value: unknown, path: string): InputOutlet {
  const outlet = readStructure(value, path, [
    'evaluationMethod',
    'identifier',
    'title',
    'numOfResponders',
  ]);
  return {
    evaluationMethod: readChoice(outlet.evaluationMethod, `${path}/evaluationMethod`, ['button']),
    identifier: readMatch(outlet.identifier, `${path}/identifier`, IDENTIFIER_PATTERN),
    ...(outlet.title !== undefined && { title: readTitle(outlet.title, `${path}/title`) }),
    numOfResponders: readInteger(outlet.numOfResponders, `${path}/numOfResponders`, {
      from: 1,
      to: MAX_RESPONDERS,
    }),
  };
}

export function readInputNode(value: unknown, path: string): InputConfig {
  const config = readStructure(value, path, [
    'type',
    'description',
    'userInputs',
    'outlets',
    'responders',
    'timeoutMinutes',
    'onTimeout',
    'allowLauncher',
  ]);
  const inputsPath = `${path}/userInputs`;
  const { buttons: buttonDocuments, ...form } = readObject(config.userInputs, inputsPath);
  const buttonsPath = `${inputsPath}/buttons`;
  const buttons = readNamed(buttonDocuments, buttonsPath, readButton);
  if (buttons.length < 1 || buttons.length > MAX_BUTTONS) {
    refuse(buttonsPath, `Must have from 1 to ${String(MAX_BUTTONS)} buttons`);
  }
  const outletsPath = `${path}/outlets`;
  const outlets = readNamed(config.outlets, outletsPath, readOutlet);
  const names = (items: readonly { readonly identifier: string }[]) =>
    new Set(items.map(({ identifier }) => identifier));
  const lost = outlets.findIndex(({ identifier }) => !names(buttons).has(identifier));
  if (lost !== -1) {
    refuse(`${childPath(outletsPath, lost)}/identifier`, 'Is not a button of this node');
  }
  const silent = buttons.findIndex(({ identifier }) => !names(outlets).has(identifier));
  if (silent !== -1) refuse(childPath(buttonsPath, silent), 'Has no outlet');

  const respondersPath = `${path}/responders`;
  const responders = readPeople(config.responders, respondersPath);
  if (Object.values(responders).every((list: readonly string[]) => list.length === 0)) {
    refuse(respondersPath, 'Must name at least one role, person or team');
  }
  return {
    type: 'INPUT',
    description: readTemplate(config.description, `${path}/description`, { secrets: false }),
    userInputs: {
      ...readUserInputs({ properties: {}, ...form }, inputsPath),
      buttons,
    },
    outlets,
    responders,
    timeoutMinutes: readInteger(config.timeoutMinutes, `${path}/timeoutMinutes`, {
      from: 1,
      to: MAX_WAIT_MINUTES,
      byDefault: DEFAULT_WAIT_MINUTES,
    }),
    onTimeout: readChoice(config.onTimeout, `${path}/onTimeout`, ['fail', 'continue'], 'fail'),
    allowLauncher: readBoolean(config.allowLauncher, `${path}/allowLauncher`, false),
  };
}

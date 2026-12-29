/** Where a form is offered, and how it looks there (010 design D6). It never says who may launch. */
import { parseBlueprintIdentifier } from '@tayzu/catalog/pipeline';

import type { UserInputs } from './inputs.js';
import {
  childPath,
  readBoolean,
  readChoice,
  readList,
  readStructure,
  readText,
  readTitle,
  refuse,
} from './read.js';

const MAX_CONTEXTS = 10;
const BUTTON_LENGTH = 15;
const VARIANTS = ['DEFAULT', 'ALERT'] as const;
const PLACES = ['ENTITY', 'CREATE_ENTITY', 'SELF_SERVICE_HUB'] as const;

export type FormContext =
  | {
      /** In the page of an entity, that is the value of this field. */
      readonly on: 'ENTITY';
      readonly userInput: string;
    }
  | { readonly on: 'CREATE_ENTITY'; readonly blueprintIdentifier: string }
  | {
      /** The list of the workflows. */
      readonly on: 'SELF_SERVICE_HUB';
      readonly visible: boolean;
    };

export interface Look {
  readonly contexts?: readonly FormContext[];
  /** `ALERT` is for something dangerous. */
  readonly variant?: (typeof VARIANTS)[number];
  /** Of the button that opens the form. */
  readonly actionCardButtonText?: string;
  /** Of the one that launches. */
  readonly executeActionButtonText?: string;
}

export function readOwnBlueprint(value: unknown, path: string): string {
  const blueprint = parseBlueprintIdentifier(value, path);
  if (blueprint.startsWith('_')) refuse(path, 'A system blueprint is not allowed here');
  return blueprint;
}

function readContext(value: unknown, path: string, inputs: UserInputs | undefined): FormContext {
  const { on } = readStructure(value, path, ['on', 'userInput', 'blueprintIdentifier', 'visible']);
  switch (readChoice(on, `${path}/on`, PLACES)) {
    case 'ENTITY': {
      const at = childPath(path, 'userInput');
      const name = readText(readStructure(value, path, ['on', 'userInput']).userInput, at);
      const input =
        inputs && Object.hasOwn(inputs.properties, name) ? inputs.properties[name] : undefined;
      if (input?.reference?.type !== 'entity' || input.definition.type !== 'string') {
        refuse(at, 'Is not a field for one entity');
      }
      return { on: 'ENTITY', userInput: name };
    }
    case 'CREATE_ENTITY': {
      const { blueprintIdentifier } = readStructure(value, path, ['on', 'blueprintIdentifier']);
      const at = childPath(path, 'blueprintIdentifier');
      return {
        on: 'CREATE_ENTITY',
        blueprintIdentifier: readOwnBlueprint(blueprintIdentifier, at),
      };
    }
    case 'SELF_SERVICE_HUB': {
      const { visible } = readStructure(value, path, ['on', 'visible']);
      return { on: 'SELF_SERVICE_HUB', visible: readBoolean(visible, `${path}/visible`, true) };
    }
  }
}

function readContexts(
  value: unknown,
  path: string,
  inputs: UserInputs | undefined,
): readonly FormContext[] {
  const contexts = readList(value, path);
  if (contexts.length > MAX_CONTEXTS) refuse(path, `Must have at most ${String(MAX_CONTEXTS)}`);
  return contexts.map((item, index) => readContext(item, childPath(path, index), inputs));
}

function readButtonText(value: unknown, path: string): string {
  const text = readTitle(value, path);
  if (text.length > BUTTON_LENGTH) refuse(path, `Must have at most ${String(BUTTON_LENGTH)}`);
  return text;
}

export function readLook(
  document: Readonly<Partial<Record<keyof Look, unknown>>>,
  path: string,
  inputs: UserInputs | undefined,
): Look {
  const { contexts, variant, actionCardButtonText: card, executeActionButtonText } = document;
  const execute = executeActionButtonText;
  return {
    ...(contexts !== undefined && { contexts: readContexts(contexts, `${path}/contexts`, inputs) }),
    ...(variant !== undefined && {
      variant: readChoice(variant, `${path}/variant`, VARIANTS),
    }),
    ...(card !== undefined && {
      actionCardButtonText: readButtonText(card, `${path}/actionCardButtonText`),
    }),
    ...(execute !== undefined && {
      executeActionButtonText: readButtonText(execute, `${path}/executeActionButtonText`),
    }),
  };
}

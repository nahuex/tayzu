/**
 * The definition of a scorecard as JSON (012 design D8). Port writes the blueprint in it, so it is
 * accepted when it is the one of the page. The API gets the blueprint apart.
 */
import type { SavedText } from '../settings/text-editor.js';
import { lineOf } from '../settings/mapping-yaml.js';
import { TextFaultError } from '../settings/text-fault.js';
import { definitionToText, readDefinition } from '../workflows/definition-json.js';

import type { ScorecardDetail } from './scorecard-queries.js';

export function savedTextOf(scorecard: ScorecardDetail): SavedText {
  const { identifier, title, filter, levels, rules, version } = scorecard;
  return {
    text: definitionToText({ identifier, title, filter, levels, rules }),
    version,
  };
}

/**
 * The definition in `text`, or a `TextFaultError`. `others` is what the API takes beside it, so it
 * cannot have them.
 */
export function readKeys(
  text: string,
  others: readonly string[],
  isRefused: (definition: Readonly<Record<string, unknown>>) => string | undefined = () =>
    undefined,
): Record<string, unknown> {
  const value = readDefinition(text);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TextFaultError({ kind: 'whole' });
  }
  const definition = value as Record<string, unknown>;
  const refused = isRefused(definition) ?? others.find((key) => Object.hasOwn(definition, key));
  if (refused !== undefined) {
    const line = lineOf(text, `/${refused}`);
    throw new TextFaultError(line === undefined ? { kind: 'whole' } : { kind: 'refused', line });
  }
  return definition;
}

export function readScorecard(text: string, blueprint: string): Record<string, unknown> {
  const definition = readKeys(
    text,
    ['scorecard', 'expectedVersion'],
    ({ blueprint: written }) =>
      written !== undefined && written !== blueprint ? 'blueprint' : undefined,
  );
  // It is in the address.
  return Object.fromEntries(Object.entries(definition).filter(([key]) => key !== 'blueprint'));
}

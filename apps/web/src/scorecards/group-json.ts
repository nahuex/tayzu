/** The definition of a group of scorecards as JSON (013 design D4, D9). */
import type { SavedText } from '../settings/text-editor.js';
import { definitionToText } from '../workflows/definition-json.js';

import type { GroupDetail } from './group-queries.js';
import { readKeys } from './scorecard-json.js';

export function savedTextOfGroup(group: GroupDetail): SavedText {
  const { identifier, title, levels, blueprints, rules, filters, scorecards, version } = group;
  const own =
    scorecards === undefined
      ? {
          blueprints,
          rules,
          ...(Object.keys(filters ?? {}).length > 0 && { filters }),
        }
      : { scorecards };
  return { text: definitionToText({ identifier, title, levels, ...own }), version };
}

/** The definition in `text`, or a `TextFaultError`. */
export function readGroup(text: string): Record<string, unknown> {
  return readKeys(text, ['group', 'expectedVersion']);
}

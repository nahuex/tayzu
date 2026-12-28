/** Unit tests for task 4.1 of 007-workflow-runs-and-execution (design D2): who joins the causes of a run. */
import { describe, expect, it } from 'vitest';

import { type Cause, joinCause } from './cause.js';

type Causes = NonNullable<Cause['causedBy']>;

const ANA = { type: 'user', id: 'ana' } as const;
const LUIS = { type: 'user', id: 'luis' } as const;
const PROGRAM = { type: 'integration', id: 'ci' } as const;

describe('who joins the causes of a run', () => {
  it.each<[string, Causes | null, Causes, Causes, boolean]>([
    ['a person, after a person', [ANA], [LUIS], [ANA, LUIS], false],
    ['a program with nobody behind, after a person', [ANA], [PROGRAM], [ANA, PROGRAM], true],
    ['a program for a person', [ANA], [PROGRAM, LUIS], [ANA, PROGRAM, LUIS], false],
    ['a person, after a program', [PROGRAM], [ANA], [PROGRAM, ANA], true],
    ['a person, in one of a schedule', null, [ANA], [ANA], false],
  ])('%s', (_who, causedBy, others, all, causeUnknown) => {
    expect(joinCause({ causedBy, causeUnknown: false }, others)).toEqual({
      causedBy: all,
      causeUnknown,
    });
  });
});

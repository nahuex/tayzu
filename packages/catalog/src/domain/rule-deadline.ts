/** Until when an entity has to pass a rule, and when to tell it (057 design D1, D2, D3). Pure. */
import { createHash } from 'node:crypto';

import { invalidField } from './customization-document.js';
import type { FilterBlueprint } from './filter.js';
import { basisOf } from './rule-result.js';
import type { RuleDeadline, ScorecardDefinition, ScorecardRule } from './scorecard.js';

const DAY_MS = 86_400_000;

export type RuleWithDeadline = ScorecardRule & { readonly deadline: RuleDeadline };

export const hasDeadline = (rule: ScorecardRule): rule is RuleWithDeadline =>
  rule.deadline !== undefined;

/** The entities of a system blueprint are people and teams, and nobody has to repair a person. */
export function assertCanHaveDeadlines(
  { rules }: Pick<ScorecardDefinition, 'rules'>,
  blueprint: string,
): void {
  const index = blueprint.startsWith('_') ? rules.findIndex(hasDeadline) : -1;
  if (index === -1) return;
  invalidField(`/rules/${String(index)}/deadline`, 'A rule about people or teams has no deadline');
}

/** With no other rule. */
export const onlyDeadlines = (definition: ScorecardDefinition): ScorecardDefinition => ({
  ...definition,
  rules: definition.rules.filter(hasDeadline),
});

const withoutLevels = (
  definition: ScorecardDefinition,
  rules: readonly ScorecardRule[],
): ScorecardDefinition => ({
  ...definition,
  levels: [],
  rules: rules.map((rule) => ({ ...rule, level: '' })),
});

/** A hash of what gives the result of one rule. Who is in the scorecard is not in it. */
export function ruleBasisOf(
  { identifier, title }: ScorecardDefinition,
  rule: ScorecardRule,
  blueprint: FilterBlueprint,
): string {
  return basisOf(withoutLevels({ identifier, title, levels: [], rules: [] }, [rule]), blueprint);
}

/** With another one, every entity is looked at again. */
export function deadlinesBasisOf(
  definition: ScorecardDefinition,
  blueprint: FilterBlueprint,
): string {
  const rules = definition.rules.filter(hasDeadline);
  const parts = [
    basisOf(withoutLevels(definition, rules), blueprint),
    rules.map(({ deadline: { days, remindDays } }) => [days, remindDays ?? []]),
  ];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export interface Notice {
  readonly dueAt: Date;
  /** From the first reminder. */
  readonly remindDays: readonly number[] | undefined;
  readonly toldDueAt: Date | null;
}

/** The next moment to tell something, or a date that already came and nobody was told. */
export function nextNotice({ dueAt, remindDays = [], toldDueAt }: Notice, now: Date): Date | null {
  const reminders = remindDays.map((days) => new Date(dueAt.getTime() - days * DAY_MS));
  const next = [...reminders, dueAt].find((moment) => moment > now);
  if (next !== undefined) return next;
  return toldDueAt === null || dueAt > toldDueAt ? dueAt : null;
}

export interface Deadline {
  readonly basis: string;
  readonly since: Date;
  readonly dueAt: Date;
  readonly noticeAt: Date | null;
  readonly toldDueAt: Date | null;
  readonly causes: readonly string[];
  readonly moreCauses: boolean;
}

export interface BrokenRule {
  readonly basis: string;
  readonly deadline: RuleDeadline;
  /** The end of an exception that somebody approved. */
  readonly until: Date | undefined;
  readonly causes: readonly string[];
  readonly moreCauses: boolean;
}

/** Of a rule that is not passed now. */
export function deadlineOf(
  stored: Deadline | undefined,
  { basis, deadline: { days, remindDays }, until, causes, moreCauses }: BrokenRule,
  now: Date,
): Deadline {
  const isSame = stored?.basis === basis;
  const { since, toldDueAt, ...cause } = isSame
    ? stored
    : { since: now, toldDueAt: null, causes, moreCauses };
  const own = since.getTime() + days * DAY_MS;
  const dueAt = new Date(Math.max(own, until?.getTime() ?? own));
  // One that waits for its turn stays, or a look in between would lose it.
  const isWaiting =
    isSame &&
    stored.dueAt.getTime() === dueAt.getTime() &&
    stored.noticeAt !== null &&
    stored.noticeAt <= now;
  return {
    basis,
    since,
    dueAt,
    noticeAt: isWaiting ? stored.noticeAt : nextNotice({ dueAt, remindDays, toldDueAt }, now),
    toldDueAt,
    causes: cause.causes,
    moreCauses: cause.moreCauses,
  };
}

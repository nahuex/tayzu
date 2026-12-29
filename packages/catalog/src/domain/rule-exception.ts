/** More time for one rule of one entity (057 design D4). Pure. */
import { invalidField, isReadableText, parseObject } from './customization-document.js';
import {
  BLUEPRINT_IDENTIFIER_PATTERN,
  ENTITY_IDENTIFIER_PATTERN,
  SCORECARD_IDENTIFIER_PATTERN,
} from './identifiers.js';
import { defaultCatalogLimits, type CatalogLimits } from './limits.js';
import { isRealInstant } from './instant.js';
import { RULE_IDENTIFIER_PATTERN } from './scorecard.js';

const DAY_MS = 86_400_000;
const MAX_REASON = 1_000;
/** With its zone, so nobody has to guess one. */
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** What a terminal would obey. A text can have lines. */
const CONTROL = /(?![\n\r\t])\p{Cc}/u;

export type ExceptionState =
  'waiting' | 'approved' | 'rejected' | 'withdrawn' | 'revoked' | 'ended';

export interface ExceptionRequest {
  readonly blueprint: string;
  readonly entity: string;
  readonly scorecard: string;
  readonly rule: string;
  readonly reason: string;
  readonly until: Date;
}

function parseName(value: unknown, path: string, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) invalidField(path, 'Is not an identifier');
  return value;
}

function parseReason(value: unknown): string {
  const reason = typeof value === 'string' ? value.trim() : '';
  // As PostgreSQL counts them, in its check.
  const isShort = Array.from(reason).length <= MAX_REASON;
  if (!isShort || CONTROL.test(reason) || !isReadableText(reason)) {
    invalidField('/reason', `Must be a text of 1 to ${String(MAX_REASON)} characters`);
  }
  return reason;
}

function parseUntil(value: unknown): Date {
  if (typeof value !== 'string' || !MOMENT.test(value) || !isRealInstant(value)) {
    invalidField('/until', 'Must be a date and a time with their zone');
  }
  return new Date(value);
}

export function parseExceptionRequest(input: unknown): ExceptionRequest {
  const own = parseObject(input, '', [
    'blueprint',
    'entity',
    'scorecard',
    'rule',
    'reason',
    'until',
  ]);
  return {
    blueprint: parseName(own['blueprint'], '/blueprint', BLUEPRINT_IDENTIFIER_PATTERN),
    entity: parseName(own['entity'], '/entity', ENTITY_IDENTIFIER_PATTERN),
    scorecard: parseName(own['scorecard'], '/scorecard', SCORECARD_IDENTIFIER_PATTERN),
    rule: parseName(own['rule'], '/rule', RULE_IDENTIFIER_PATTERN),
    reason: parseReason(own['reason']),
    until: parseUntil(own['until']),
  };
}

/** One that gives no time, or too much. `dueAt` is the date that the rule has. */
export function assertGivesTime(
  until: Date,
  dueAt: Date,
  now: Date,
  { ruleException: { maxDays } }: CatalogLimits = defaultCatalogLimits,
): void {
  if (until <= now) invalidField('/until', 'Must be in the future');
  if (until <= dueAt) invalidField('/until', 'Must be after the date that the rule has');
  if (until.getTime() > now.getTime() + maxDays * DAY_MS) {
    invalidField('/until', `Must be at most ${String(maxDays)} days from now`);
  }
}

/** One whose end passed is over for everybody, before somebody writes it. */
export function stateAt(state: ExceptionState, until: Date, now: Date): ExceptionState {
  return (state === 'waiting' || state === 'approved') && until <= now ? 'ended' : state;
}

/** What somebody asks of the audit log (015 design D5, Q15). Nothing here touches the database. */
import { AUDIT_ACTIONS, AUDIT_KINDS, type AuditAction, type AuditKind } from './audit-kinds.js';
import { ACTOR_TYPES, type Principal } from './context.js';
import { invalidField, parseObject } from './customization-document.js';
import { CatalogError } from './errors.js';
import type { CatalogLimits } from './limits.js';
import { assertCursorLength, decodeCursor, invalidCursor } from './pagination.js';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
const MAX_TEXT_LENGTH = 256;
const MAX_SEQ = 2n ** 63n - 1n;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export interface AuditPageInput {
  readonly pageSize?: number | undefined;
  readonly cursor?: string | undefined;
}

export interface AuditLogInput extends AuditPageInput {
  readonly kinds?: readonly AuditKind[] | undefined;
  readonly actions?: readonly AuditAction[] | undefined;
  /** Who did it, or on behalf of whom. Never called `actor`: that is who asks, and the host says it. */
  readonly author?: Pick<Principal, 'type' | 'id'> | undefined;
  readonly blueprint?: string | undefined;
  /** Its id, or its identifier. */
  readonly resource?: string | undefined;
  /** Inclusive. */
  readonly from?: string | undefined;
  /** Exclusive. */
  readonly to?: string | undefined;
}

export interface AuditPageRequest {
  readonly pageSize: number;
  /** Only what is before it. */
  readonly before?: bigint;
}

export interface AuditFilters {
  readonly kinds?: readonly AuditKind[];
  readonly actions?: readonly AuditAction[];
  readonly author?: Pick<Principal, 'type' | 'id'>;
  readonly blueprint?: string;
  readonly resource?: string;
  readonly from?: Date;
  readonly to?: Date;
}

const FILTERS = ['actions', 'author', 'blueprint', 'from', 'kinds', 'resource', 'to'] as const;
const PAGE_KEYS = ['pageSize', 'cursor'] as const;

function parseText(value: unknown, path: string): string {
  if (typeof value !== 'string' || value === '' || value.length > MAX_TEXT_LENGTH) {
    invalidField(path, 'Must be a text with a length from 1 to 256');
  }
  if (value.includes('\0')) invalidField(path, 'Has a character that is not valid');
  return value;
}

function parseChoices<Choice extends string>(
  value: unknown,
  path: string,
  choices: readonly Choice[],
): readonly Choice[] {
  const chosen = Array.isArray(value)
    ? choices.filter((choice) => (value as unknown[]).includes(choice))
    : [];
  if (chosen.length === 0 || chosen.length !== new Set(value as unknown[]).size) {
    invalidField(path, 'Must be a list of known values, with at least one');
  }
  return chosen;
}

const FIRST_INSTANT = Date.UTC(1970);
const LAST_INSTANT = Date.UTC(9998);

function parseInstant(value: unknown, path: string): Date {
  const instant = new Date(typeof value === 'string' && INSTANT.test(value) ? value : NaN);
  if (Number.isNaN(instant.getTime())) invalidField(path, 'Must be a date and time of ISO 8601');
  // PostgreSQL does not take every year of ISO 8601, and nothing changed outside these ones.
  return new Date(Math.min(Math.max(instant.getTime(), FIRST_INSTANT), LAST_INSTANT));
}

function parseAuthor(value: unknown): Pick<Principal, 'type' | 'id'> {
  const { type, id } = parseObject(value, '/author', ['type', 'id']);
  if (typeof type !== 'string' || !ACTOR_TYPES.has(type)) {
    invalidField('/author/type', 'Is not a known type');
  }
  return { type: type as Principal['type'], id: parseText(id, '/author/id') };
}

function parsePage(input: Record<string, unknown>, limits: CatalogLimits): AuditPageRequest {
  const { pageSize = DEFAULT_PAGE_SIZE, cursor } = input;
  if (!Number.isInteger(pageSize) || Number(pageSize) < 1 || Number(pageSize) > MAX_PAGE_SIZE) {
    invalidField('/pageSize', 'Must be a whole number from 1 to 200');
  }
  const page = { pageSize: Number(pageSize) };
  if (cursor === undefined) return page;
  if (typeof cursor !== 'string') invalidCursor();
  assertCursorLength(cursor, limits);
  const seq = decodeCursor(cursor);
  if (!/^\d{1,19}$/.test(seq) || BigInt(seq) > MAX_SEQ) invalidCursor();
  return { ...page, before: BigInt(seq) };
}

/** A filter that nobody gave is not in the answer. */
export function parseAuditLogInput(
  input: unknown,
  limits: CatalogLimits,
): { readonly page: AuditPageRequest; readonly filters: AuditFilters } {
  const given = parseObject(input, '', [...FILTERS, ...PAGE_KEYS]);
  const { kinds, actions, author, blueprint, resource, from, to } = given;
  return {
    page: parsePage(given, limits),
    filters: {
      ...(kinds !== undefined && { kinds: parseChoices(kinds, '/kinds', AUDIT_KINDS) }),
      ...(actions !== undefined && { actions: parseChoices(actions, '/actions', AUDIT_ACTIONS) }),
      ...(author !== undefined && { author: parseAuthor(author) }),
      ...(blueprint !== undefined && { blueprint: parseText(blueprint, '/blueprint') }),
      ...(resource !== undefined && { resource: parseText(resource, '/resource') }),
      ...(from !== undefined && { from: parseInstant(from, '/from') }),
      ...(to !== undefined && { to: parseInstant(to, '/to') }),
    },
  };
}

export function parseEntityHistoryInput(input: unknown, limits: CatalogLimits): AuditPageRequest {
  return parsePage(parseObject(input, '', ['blueprint', 'entity', ...PAGE_KEYS]), limits);
}

/** The names of the filters that somebody gave, which telemetry can have. Their values never. */
export const namesOfFilters = (filters: AuditFilters): string[] => Object.keys(filters).sort();

export function auditSearchTooSlow(): never {
  throw new CatalogError('CATALOG_LIMIT_EXCEEDED', 'The search took too long', {
    details: { limit: 'audit_log.duration' },
  });
}

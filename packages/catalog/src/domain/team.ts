/**
 * The parsers of the operations on teams and their members (053 design D2, D3). Every
 * issue has fixed text and a JSON Pointer to a known field, so an error never repeats
 * what the caller sent. Every function here is pure.
 */
import { invalidField, isReadableText, parseLabel, parseObject } from './customization-document.js';
import { GUARDED_IDENTIFIER_PLACEHOLDER, parseEntityIdentifier } from './identifiers.js';
import type { CatalogLimits } from './limits.js';
import { parseSafeInput } from './safe-parse.js';

/** The title of an entity has the same limit. */
const TITLE_MAX_LENGTH = 256;

export const TEAM_DESCRIPTION_MAX_LENGTH = 500;

export interface CreateTeamInput {
  readonly identifier: string;
  readonly title: string;
  readonly description?: string;
}

/** It replaces: without a description, the team has none. */
export interface UpdateTeamInput {
  readonly team: string;
  readonly title: string;
  readonly description?: string;
  /** The version the change is based on. */
  readonly expectedVersion: number;
}

export interface DeleteTeamInput {
  readonly team: string;
}

export interface TeamMemberInput {
  readonly team: string;
  /** The identifier of a `_user` entity, which is an email. */
  readonly user: string;
}

function parseFields(
  input: unknown,
  keys: readonly string[],
  limits: CatalogLimits,
): Record<string, unknown> {
  return parseObject(parseSafeInput(input, { maxDepth: limits.object.maxNestingDepth }), '', keys);
}

function parseDescription(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > TEAM_DESCRIPTION_MAX_LENGTH ||
    (value !== '' && !isReadableText(value))
  ) {
    invalidField(
      '/description',
      `Description must be a text of up to ${String(TEAM_DESCRIPTION_MAX_LENGTH)} characters, with no hidden ones`,
    );
  }
  return value;
}

function parseTexts({ title, description }: Record<string, unknown>) {
  return {
    title: parseLabel(title, '/title', TITLE_MAX_LENGTH),
    ...(description !== undefined && { description: parseDescription(description) }),
  };
}

export function parseCreateTeamInput(input: unknown, limits: CatalogLimits): CreateTeamInput {
  const fields = parseFields(input, ['identifier', 'title', 'description'], limits);
  const identifier = parseEntityIdentifier(fields['identifier'], '/identifier');
  // D6: `_` stands for an owner that nobody belongs to.
  if (identifier === GUARDED_IDENTIFIER_PLACEHOLDER) {
    invalidField('/identifier', 'Identifier is reserved');
  }
  // D2: no address could name the team, so nobody could change or delete it.
  if (identifier.includes('/') || /^\.+$/.test(identifier)) {
    invalidField('/identifier', 'Identifier must have no "/" and not be made only of dots');
  }
  return { identifier, ...parseTexts(fields) };
}

export function parseUpdateTeamInput(input: unknown, limits: CatalogLimits): UpdateTeamInput {
  const fields = parseFields(input, ['team', 'title', 'description', 'expectedVersion'], limits);
  const { expectedVersion } = fields;
  const team = parseEntityIdentifier(fields['team'], '/team');
  const texts = parseTexts(fields);
  if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion)) {
    invalidField('/expectedVersion', 'Expected version must be an integer');
  }
  return { team, ...texts, expectedVersion };
}

export function parseDeleteTeamInput(input: unknown, limits: CatalogLimits): DeleteTeamInput {
  const { team } = parseFields(input, ['team'], limits);
  return { team: parseEntityIdentifier(team, '/team') };
}

/** To add and to remove. */
export function parseTeamMemberInput(input: unknown, limits: CatalogLimits): TeamMemberInput {
  const { team, user } = parseFields(input, ['team', 'user'], limits);
  return {
    team: parseEntityIdentifier(team, '/team'),
    user: parseEntityIdentifier(user, '/user'),
  };
}

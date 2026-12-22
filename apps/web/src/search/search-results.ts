/**
 * What the search page and the command dialog share (design D14, Q89, Q90): the result
 * and blueprint types, the API's shortest query, and the blueprint title and icon of a
 * result.
 */
import type { ApiClient } from '../api/client.js';
import { localizedText, type Locale } from '../i18n/i18n.js';

export type SearchItem = Awaited<ReturnType<ApiClient['search']['entities']>>['items'][number];
export type Blueprint = Awaited<ReturnType<ApiClient['blueprints']['list']>>['items'][number];

/** The shortest query the API accepts, after trimming and NFC normalization. */
export const MIN_QUERY_LENGTH = 2;

/** The length of `q` as the server counts it: trimmed and NFC-normalized. */
export function countedLength(q: string): number {
  return q.trim().normalize('NFC').length;
}

function findBlueprint(
  blueprints: readonly Blueprint[] | undefined,
  identifier: string,
): Blueprint | undefined {
  return blueprints?.find((blueprint) => blueprint.identifier === identifier);
}

/** A blueprint's localized title, or its identifier when the sidebar list lacks it. */
export function blueprintTitle(
  blueprints: readonly Blueprint[] | undefined,
  identifier: string,
  locale: Locale,
): string {
  const found = findBlueprint(blueprints, identifier);
  return found === undefined ? identifier : localizedText(found.title, locale);
}

/**
 * The icon of a result: its blueprint's, because the search answer carries none.
 * `undefined`, the default icon, when the sidebar list lacks the blueprint.
 */
export function blueprintIcon(
  blueprints: readonly Blueprint[] | undefined,
  identifier: string,
): string | undefined {
  return findBlueprint(blueprints, identifier)?.icon;
}

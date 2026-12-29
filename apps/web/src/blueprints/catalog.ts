/** The blueprints that a definition can name (061 design D3), with the one that is written as it is now. */
import type { Blueprint } from '../catalog/filter-fields.js';
import { localizedText, type Locale } from '../i18n/i18n.js';
import { asObject, asText, type Json } from '../workflow-graph/json.js';

import { type Definition, itemOf, itemsOf, type Kind } from './definition.js';

export interface Catalog {
  /** The blueprint that is written. */
  readonly own: string;
  readonly locale: Locale;
  readonly all: ReadonlyMap<string, Definition>;
}

export function catalogOf(
  blueprints: readonly Blueprint[],
  own: { readonly identifier: string; readonly definition: Definition },
  locale: Locale,
): Catalog {
  const all = new Map<string, Definition>(
    blueprints.map((blueprint) => [blueprint.identifier, blueprint as unknown as Json]),
  );
  // As one of the others, but with what the server does not have yet.
  all.set(own.identifier, { ...all.get(own.identifier), ...own.definition });
  return { own: own.identifier, locale, all };
}

export const isSystem = (identifier: string): boolean => identifier.startsWith('_');

/** The title of something that somebody writes, which can have none yet. */
export function titleIn(json: Json | undefined, locale: Locale): string {
  const { en, es } = asObject(json?.['title']) ?? {};
  return localizedText({ en: asText(en) ?? '', es: asText(es) }, locale);
}

export const titleOf = ({ all, locale }: Catalog, identifier: string): string =>
  titleIn(all.get(identifier), locale) || identifier;

export const itemTitle = (
  definition: Definition,
  kind: Kind,
  name: string,
  locale: Locale,
): string => titleIn(itemOf(definition, kind, name), locale) || name;

export interface Option {
  readonly value: string;
  readonly text: string;
}

/** The items of `kind` with their titles, to choose one. */
export const optionsOf = (definition: Definition | undefined, kind: Kind, locale: Locale) =>
  (definition === undefined ? [] : itemsOf(definition, kind)).map(([name, item]): Option => ({
    value: name,
    text: titleIn(item, locale) || name,
  }));

/** The blueprint that a relation of `identifier` points at. */
export function targetOf(
  { all }: Catalog,
  identifier: string,
  relation: string,
): string | undefined {
  const definition = all.get(identifier);
  return definition && asText(itemOf(definition, 'relations', relation)?.['target']);
}

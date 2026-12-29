/** The properties of an entity that are a page, with a tab of their own (060 design D4). */
import type { ApiClient } from '../api/client.js';
import type { PageTab } from '../app/search-params.js';

import type { PropertyDefinition } from './columns.js';

type Blueprint = Awaited<ReturnType<ApiClient['blueprints']['get']>>;
type Entity = Awaited<ReturnType<ApiClient['entities']['get']>>;

interface PageBase {
  readonly tab: PageTab;
  readonly title: PropertyDefinition['title'];
}
interface TextPage extends PageBase {
  readonly kind: 'markdown' | 'embedded-url';
  readonly source: string;
}
interface ApiPage extends PageBase {
  readonly kind: 'open-api' | 'async-api';
  readonly source: string | object;
  /** The source is an address, and not the description. */
  readonly isAddress: boolean;
}
export type Page = TextPage | ApiPage;

/** The page that `value` is, or `undefined` for one that is shown where it is. */
export function pageOf(
  name: string,
  definition: PropertyDefinition,
  value: unknown,
  part: 'page' | 'status-page' = 'page',
): Page | undefined {
  const { title } = definition;
  const tab: PageTab = `${part}:${name}`;
  const spec = 'spec' in definition ? definition.spec : undefined;
  const format = 'format' in definition ? definition.format : undefined;
  if (typeof value === 'string') {
    if (value.trim() === '') return undefined;
    if (spec === 'embedded-url') return { tab, title, kind: spec, source: value };
    if (spec !== undefined) {
      return { tab, title, kind: spec, source: value, isAddress: format === 'url' };
    }
    return format === 'markdown' ? { tab, title, kind: 'markdown', source: value } : undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  return spec === 'open-api' || spec === 'async-api'
    ? { tab, title, kind: spec, source: value, isAddress: false }
    : undefined;
}

function pagesIn(
  properties: Readonly<Record<string, PropertyDefinition>>,
  values: Readonly<Record<string, unknown>>,
  part: 'page' | 'status-page',
): Page[] {
  return Object.entries(properties).flatMap(([name, definition]) => {
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    return pageOf(name, definition, value, part) ?? [];
  });
}

/** Those with a value, in the order of the schema: first the ones of the spec. */
export const pagesOf = (blueprint: Blueprint, entity: Entity): readonly Page[] => [
  ...pagesIn(blueprint.schema.properties, entity.spec.properties, 'page'),
  ...pagesIn(
    blueprint.statusSchema?.properties ?? {},
    entity.status?.properties ?? {},
    'status-page',
  ),
];

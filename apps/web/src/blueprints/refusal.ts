/** Which field the server did not accept, from the path that it gives (061 design D4). */
import { type Definition, itemOf, type Kind, KINDS, type Path, placeOfKind } from './definition.js';

export interface Place {
  /** Without them, it is about the blueprint. */
  readonly kind?: Kind;
  readonly name?: string;
  /** In the item, or in the blueprint. Empty when it is about the whole item. */
  readonly field: Path;
}

const OWN = ['title', 'description', 'icon', 'identifier'];

/** `pointer`: such as `/schema/properties/tier/enum/0`. */
export function placeOf(definition: Definition, pointer: string): Place | undefined {
  const path = pointer
    .split('/')
    .slice(1)
    .map((name) => name.replaceAll('~1', '/').replaceAll('~0', '~'));
  if (OWN.includes(path[0] ?? '')) return { field: path };
  for (const kind of KINDS) {
    const place = placeOfKind(kind);
    if (!place.every((name, index) => path[index] === name)) continue;
    const [name, ...field] = path.slice(place.length);
    if (name === undefined || itemOf(definition, kind, name) === undefined) return undefined;
    return { kind, name, field };
  }
  return undefined;
}

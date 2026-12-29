/** What the fields of the panel of an item need (061 design D2). */
import type { Definition, Kind, Path } from './definition.js';
import type { Json } from '../workflow-graph/json.js';
import type { Catalog } from './catalog.js';

export interface Editing {
  readonly kind: Kind;
  readonly name: string;
  readonly item: Json;
  readonly definition: Definition;
  readonly catalog: Catalog;
  /** What the server did not accept, in the item, while it is as it was sent. */
  readonly refused: Path | undefined;
  /** For how many entities the calculation that is saved failed. */
  readonly failed: number | undefined;
  /** `typed`: what they are typing in, so that the whole text is one change for "Undo". */
  readonly set: (path: Path, value: unknown, typed?: string) => void;
  /** Another item in its place, as when its type changes. */
  readonly replace: (item: Json) => void;
}

/** Whether what was refused is at `path`, or in it. */
export const isRefusedAt = ({ refused }: Pick<Editing, 'refused'>, path: Path): boolean =>
  refused !== undefined && path.every((part, index) => refused[index] === part);

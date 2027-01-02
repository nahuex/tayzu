/** The tab "History" of an entity: its changes since it was created (015 design D4, D6). */
import { useEntityHistory } from './audit-queries.js';
import { ChangeList } from './change-list.js';

export function EntityHistory(props: {
  readonly blueprint: string;
  readonly entity: string;
}): React.JSX.Element {
  return <ChangeList query={useEntityHistory(props.blueprint, props.entity)} />;
}

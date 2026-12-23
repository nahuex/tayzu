/**
 * An ordered list whose items can be shown, hidden and moved with the keyboard alone (047
 * design D8): the columns of the table, and the properties of the entity page.
 *
 * Each item is a checkbox (checked: shown) and two move buttons. There is no drag-and-drop.
 * A move keeps the focus on the pressed button, or on the item's other button when the
 * pressed one is now disabled at an end of the list, and its live region says the new
 * position. The caller owns the items and gives every text.
 */
import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';

export interface OrderedItem {
  readonly id: string;
  readonly label: string;
  readonly hidden: boolean;
  /** An item that is always shown. It can still be moved. */
  readonly alwaysShown?: boolean;
}

export interface ItemOrderLabels {
  readonly moveUp: (item: string) => string;
  readonly moveDown: (item: string) => string;
  readonly moved: (item: string, position: number, total: number) => string;
}

type Direction = 'up' | 'down';

interface Move {
  readonly label: string;
  readonly direction: Direction;
  /** The index after the move. */
  readonly index: number;
}

export function ItemOrderEditor(props: {
  readonly items: readonly OrderedItem[];
  readonly labels: ItemOrderLabels;
  /** Every item, in the new order. */
  readonly onChange: (items: { id: string; hidden: boolean }[]) => void;
}): React.JSX.Element {
  const { items, labels, onChange } = props;
  const baseId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const [lastMove, setLastMove] = useState<Move>();

  // A moved row is a moved DOM node, which loses the focus.
  useLayoutEffect(() => {
    if (lastMove === undefined) return;
    const [up, down] = listRef.current?.children[lastMove.index]?.querySelectorAll('button') ?? [];
    const [pressed, other] = lastMove.direction === 'up' ? [up, down] : [down, up];
    (pressed?.disabled === true ? other : pressed)?.focus();
  }, [lastMove]);

  const change = (next: readonly OrderedItem[]): void => {
    onChange(next.map(({ id, hidden }) => ({ id, hidden })));
  };

  const move = (item: OrderedItem, from: number, direction: Direction): void => {
    const index = direction === 'up' ? from - 1 : from + 1;
    change(items.toSpliced(from, 1).toSpliced(index, 0, item));
    setLastMove({ label: item.label, direction, index });
  };

  return (
    <>
      <ul ref={listRef} className="flex flex-col">
        {items.map((item, index) => {
          const checkboxId = `${baseId}-${String(index)}`;
          return (
            <li
              key={item.id}
              className="flex items-center gap-2 rounded-md px-1.5 py-0.5 hover:bg-muted/50"
            >
              <input
                id={checkboxId}
                type="checkbox"
                className="size-4 shrink-0 accent-primary disabled:opacity-50"
                checked={!item.hidden}
                disabled={item.alwaysShown === true}
                onChange={(event) => {
                  const hidden = !event.target.checked;
                  change(items.with(index, { ...item, hidden }));
                }}
              />
              <label htmlFor={checkboxId} className="min-w-0 flex-1 py-1 break-words">
                {item.label}
              </label>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={labels.moveUp(item.label)}
                disabled={index === 0}
                onClick={() => {
                  move(item, index, 'up');
                }}
              >
                <ArrowUpIcon aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={labels.moveDown(item.label)}
                disabled={index === items.length - 1}
                onClick={() => {
                  move(item, index, 'down');
                }}
              >
                <ArrowDownIcon aria-hidden="true" />
              </Button>
            </li>
          );
        })}
      </ul>
      <p role="status" className="sr-only">
        {lastMove !== undefined && labels.moved(lastMove.label, lastMove.index + 1, items.length)}
      </p>
    </>
  );
}

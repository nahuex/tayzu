/** A search of entities by name in a dialog, and those that it found, to choose one. */
import { useState } from 'react';

import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command';

import type { Entity } from '../catalog/table-entities.js';
import { useDebouncedValue } from '../lib/use-debounced-value.js';

const DEBOUNCE_MS = 250;

/** The longest text that a rule of a filter compares (005 D5). */
const MAX_TEXT_LENGTH = 256;

export interface SearchText {
  readonly typed: string;
  readonly setTyped: (typed: string) => void;
  /** What to look for. */
  readonly text: string;
  /** Only an answer to what is typed now is shown. */
  readonly isCurrent: boolean;
}

export function useSearchText(): SearchText {
  const [typed, setTyped] = useState('');
  const text = useDebouncedValue(typed, DEBOUNCE_MS);
  return { typed, setTyped, text, isCurrent: text === typed };
}

export function EntitySearchList(props: {
  readonly typed: string;
  readonly onTyped: (typed: string) => void;
  readonly search: string;
  readonly results: string;
  /** What happens with the search, for screen readers too. */
  readonly note: string;
  readonly entities: readonly Entity[] | undefined;
  readonly onSelect: (entity: Entity) => void;
}): React.JSX.Element {
  return (
    <Command
      label={props.search}
      shouldFilter={false}
      vimBindings={false}
      className="h-72 max-h-[45svh] gap-2 p-0 **:data-[slot=input-group]:focus-within:border-ring **:data-[slot=input-group]:focus-within:ring-3 **:data-[slot=input-group]:focus-within:ring-ring/50"
    >
      <CommandInput
        value={props.typed}
        maxLength={MAX_TEXT_LENGTH}
        placeholder={props.search}
        onValueChange={props.onTyped}
      />
      <p role="status" className="px-2 text-sm text-muted-foreground empty:-mt-2">
        {props.note}
      </p>
      <CommandList label={props.results} className="max-h-none min-h-0 flex-1">
        {props.entities?.map((entity) => (
          <CommandItem
            key={entity.identifier}
            value={entity.identifier}
            onSelect={() => {
              props.onSelect(entity);
            }}
          >
            <div className="flex min-w-0 flex-col">
              <span className="truncate">{entity.title}</span>{' '}
              <span className="truncate text-xs text-muted-foreground">{entity.identifier}</span>
            </div>
          </CommandItem>
        ))}
      </CommandList>
    </Command>
  );
}

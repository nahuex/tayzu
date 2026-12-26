/** An input that names an entity, a person or a team, or several: they are chosen from a list. */
import { XIcon } from 'lucide-react';
import { useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';

import { useEntityPage } from '../catalog/table-entities.js';
import { WriteDialog } from '../catalog/write-dialog.js';
import { EntitySearchList, useSearchText } from '../settings/entity-search-list.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';
import { labelIdOf, type ControlProps } from '../settings/form-field.js';
import { namedFilter } from '../settings/team-queries.js';

import type { Choice } from './input-values.js';
import type { LaunchInput } from './workflow-queries.js';

type Reference = NonNullable<LaunchInput['reference']>;

/** The most that the list offers at once. */
const OFFERED = 20;

const blueprintOf = (reference: Reference): string =>
  reference.type === 'entity' ? reference.blueprint : `_${reference.type}`;

function ReferenceDialog(props: {
  readonly title: string;
  readonly blueprint: string;
  /** The ones that are chosen already are not offered. */
  readonly chosen: readonly Choice[];
  readonly onChoose: (choice: Choice) => void;
  readonly onClose: () => void;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
}): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const { typed, setTyped, text, isCurrent } = useSearchText();
  const filter = namedFilter(text);
  const search = useEntityPage({
    blueprint: props.blueprint,
    paging: {
      sort: 'title',
      order: 'asc',
      pageSize: OFFERED,
      ...(filter !== undefined && { filter: { state: 'filter', filter } }),
    },
    cursor: undefined,
    enabled: isCurrent,
  });
  const error = isCurrent ? search.error : null;
  const chosen = new Set(props.chosen.map(({ identifier }) => identifier));
  const entities = isCurrent
    ? search.data?.items.filter(({ identifier }) => !chosen.has(identifier))
    : undefined;

  function note(): string {
    if (error !== null) return '';
    if (entities === undefined) return t('search.loading');
    if (search.data?.cursor !== undefined) return t('search.more');
    return entities.length === 0 ? t('search.empty') : '';
  }

  return (
    <WriteDialog
      title={props.title}
      pending={false}
      onClose={props.onClose}
      fallbackFocus={props.fallbackFocus}
    >
      {error !== null && (
        <FailureAlert
          texts="workflows"
          messageKey={failureKey(error, { server: 'search.error' })}
        />
      )}
      <EntitySearchList
        typed={typed}
        onTyped={setTyped}
        search={t('search.label')}
        results={t('search.results')}
        note={note()}
        entities={entities}
        onSelect={({ identifier, title }) => {
          props.onChoose({ identifier, title });
        }}
      />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={props.onClose}>
          {t('cancel')}
        </Button>
      </DialogFooter>
    </WriteDialog>
  );
}

export function ReferenceControl(props: {
  readonly control: ControlProps;
  readonly title: string;
  readonly reference: Reference;
  readonly isList: boolean;
  readonly isRequired: boolean;
  readonly chosen: readonly Choice[];
  readonly onChange: (chosen: readonly Choice[]) => void;
}): React.JSX.Element {
  const { control, title, isList, chosen, onChange } = props;
  const { t } = useTranslation('workflows');
  const openerRef = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [first] = chosen;
  /** The button that was pressed goes away with what it takes out. */
  const takeOut = (left: readonly Choice[]): void => {
    onChange(left);
    openerRef.current?.focus();
  };
  return (
    <>
      {isList && chosen.length > 0 && (
        <ul aria-labelledby={labelIdOf(control.id)} className="flex flex-wrap gap-2">
          {chosen.map((choice) => (
            <li
              key={choice.identifier}
              className="flex min-w-0 items-center gap-2 rounded-lg border py-1 pr-1 pl-2.5 text-sm"
            >
              <span className="min-w-0 wrap-anywhere">{choice.title}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t('input.remove', { title: choice.title })}
                onClick={() => {
                  takeOut(chosen.filter((item) => item !== choice));
                }}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          {...control}
          ref={openerRef}
          type="button"
          variant="outline"
          aria-haspopup="dialog"
          // Its name has the label and what is chosen.
          aria-labelledby={`${labelIdOf(control.id)} ${control.id}`}
          className="h-auto min-h-8 max-w-full text-left wrap-anywhere whitespace-normal"
          onClick={() => {
            setIsOpen(true);
          }}
        >
          {isList || first === undefined ? t('input.choose') : first.title}
        </Button>
        {!isList && !props.isRequired && first !== undefined && (
          <Button
            type="button"
            variant="ghost"
            aria-label={t('input.clearNamed', { title })}
            onClick={() => {
              takeOut([]);
            }}
          >
            {t('input.clear')}
          </Button>
        )}
      </div>
      {isOpen && (
        <ReferenceDialog
          title={title}
          blueprint={blueprintOf(props.reference)}
          chosen={isList ? chosen : []}
          onChoose={(choice) => {
            onChange(isList ? [...chosen, choice] : [choice]);
            setIsOpen(false);
          }}
          onClose={() => {
            setIsOpen(false);
          }}
          fallbackFocus={openerRef}
        />
      )}
    </>
  );
}

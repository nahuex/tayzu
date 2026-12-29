/** A dialog to choose a team, a person or an entity by its name (014 design D6). */
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';

import type { Entity } from '../catalog/table-entities.js';
import { WriteDialog } from '../catalog/write-dialog.js';
import { EntitySearchList, useSearchText } from '../settings/entity-search-list.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { useEntitiesToChoose } from './permissions-queries.js';

export const TEAMS = '_team';
export const PEOPLE = '_user';

export function ChooseEntity(props: {
  readonly blueprint: string;
  readonly title: string;
  /** Only who can be in a list. */
  readonly onlyForLists?: boolean;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly onChoose: (entity: Entity) => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation('blueprints');
  const { typed, setTyped, text, isCurrent } = useSearchText();
  const search = useEntitiesToChoose({
    blueprint: props.blueprint,
    text,
    enabled: isCurrent,
    onlyForLists: props.onlyForLists === true,
  });
  const found = isCurrent ? search.data?.items : undefined;
  const error = isCurrent ? search.error : null;

  function note(): string {
    if (error !== null) return '';
    if (found === undefined) return t('permissions.choose.loading');
    if (found.length === 0) return t('permissions.choose.empty');
    return search.data?.cursor === undefined ? '' : t('permissions.choose.more');
  }

  return (
    <WriteDialog
      title={props.title}
      description={t('permissions.choose.text')}
      pending={false}
      onClose={props.onClose}
      fallbackFocus={props.fallbackFocus}
    >
      {error !== null && (
        <FailureAlert
          texts="blueprints"
          messageKey={failureKey(error, { server: 'permissions.choose.error' })}
        />
      )}
      <EntitySearchList
        typed={typed}
        onTyped={setTyped}
        search={t('permissions.choose.search')}
        results={t('permissions.choose.results')}
        note={note()}
        entities={found}
        onSelect={(entity) => {
          props.onChoose(entity);
          props.onClose();
        }}
      />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={props.onClose}>
          {t('permissions.choose.cancel')}
        </Button>
      </DialogFooter>
    </WriteDialog>
  );
}

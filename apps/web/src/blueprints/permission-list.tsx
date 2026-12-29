/** The controls of one list: who can (014 design D6). */
import { XIcon } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { Flag } from '../workflow-graph/step-field.js';

import { ChooseEntity, PEOPLE, TEAMS } from './choose-entity.js';
import type { List } from './permissions.js';

/** What was in a list when it was saved and is not there any more. */
export interface Gone {
  readonly teams: readonly string[];
  readonly users: readonly string[];
}

function Names(props: {
  readonly kind: 'teams' | 'users';
  readonly names: readonly string[];
  readonly gone: readonly string[];
  readonly onChange: (names: readonly string[]) => void;
}): React.JSX.Element {
  const { kind, names } = props;
  const { t } = useTranslation('blueprints');
  const labelId = useId();
  const addRef = useRef<HTMLButtonElement>(null);
  const [isChoosing, setIsChoosing] = useState(false);
  const isTeams = kind === 'teams';
  return (
    <div className="flex flex-col items-start gap-2">
      {names.length > 0 && (
        <>
          <p id={labelId} className="text-sm font-medium">
            {t(isTeams ? 'permissions.list.teams' : 'permissions.list.people')}
          </p>
          <ul aria-labelledby={labelId} className="flex w-full flex-col divide-y rounded-md border">
            {names.map((name) => (
              <li key={name} className="flex items-center justify-between gap-2 py-1 pr-1 pl-3">
                <span className="min-w-0 text-sm wrap-anywhere">
                  {name}
                  {props.gone.includes(name) && (
                    <span className="text-muted-foreground"> ({t('permissions.list.gone')})</span>
                  )}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('permissions.list.remove', { name })}
                  onClick={() => {
                    addRef.current?.focus();
                    props.onChange(names.filter((each) => each !== name));
                  }}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      <Button
        ref={addRef}
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setIsChoosing(true);
        }}
      >
        {t(isTeams ? 'permissions.list.addTeam' : 'permissions.list.addPerson')}
      </Button>
      {isChoosing && (
        <ChooseEntity
          blueprint={isTeams ? TEAMS : PEOPLE}
          title={t(isTeams ? 'permissions.choose.team' : 'permissions.choose.person')}
          onlyForLists={!isTeams}
          fallbackFocus={addRef}
          onChoose={({ identifier }) => {
            if (!names.includes(identifier)) props.onChange([...names, identifier]);
          }}
          onClose={() => {
            setIsChoosing(false);
          }}
        />
      )}
    </div>
  );
}

export function PermissionList(props: {
  readonly list: List;
  readonly gone: Gone;
  /** For an entity that is not there yet. */
  readonly isForNew?: boolean;
  readonly onChange: (list: List) => void;
}): React.JSX.Element {
  const { list, gone, onChange } = props;
  const { t } = useTranslation('blueprints');
  const { hasMembers, hasOwner, teams, users } = list;
  const isNobody = !hasMembers && !hasOwner && teams.length === 0 && users.length === 0;
  return (
    <div className="flex flex-col gap-3">
      <Flag
        label={t('permissions.list.member')}
        isChecked={hasMembers}
        error={undefined}
        isReadOnly={false}
        onChange={(value) => {
          onChange({ ...list, hasMembers: value });
        }}
      />
      <Flag
        label={t(props.isForNew === true ? 'permissions.list.newOwner' : 'permissions.list.owner')}
        isChecked={hasOwner}
        error={undefined}
        isReadOnly={false}
        onChange={(value) => {
          onChange({ ...list, hasOwner: value });
        }}
      />
      <Names
        kind="teams"
        names={teams}
        gone={gone.teams}
        onChange={(names) => {
          onChange({ ...list, teams: names });
        }}
      />
      <Names
        kind="users"
        names={users}
        gone={gone.users}
        onChange={(names) => {
          onChange({ ...list, users: names });
        }}
      />
      {isNobody && <p className="text-sm text-muted-foreground">{t('permissions.list.nobody')}</p>}
    </div>
  );
}

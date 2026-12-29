/** "Check a person" (014 design D4, D6): what they could do with the lists that are on the page. */
import { useMutation } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import type { Entity } from '../catalog/table-entities.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { ChooseEntity, PEOPLE } from './choose-entity.js';
import { ACTIONS, documentOf, FIELD_KINDS, type FieldKind, type Lists } from './permissions.js';
import type { Explained } from './permissions-queries.js';

type Chosen = Pick<Entity, 'identifier' | 'title'>;
type Answer = Explained['actions']['update'];

function Answers(props: {
  readonly name: string;
  readonly explained: Explained;
  readonly fieldTitle: (kind: FieldKind, name: string) => string;
}): React.JSX.Element {
  const { explained } = props;
  const { t } = useTranslation('blueprints');
  const labelId = useId();
  if (!explained.isActive) return <p>{t('permissions.check.disabled')}</p>;
  const rows: readonly { readonly key: string; readonly title: string; readonly answer: Answer }[] =
    [
      ...ACTIONS.map((action) => ({
        key: action,
        title: t(`permissions.action.${action}.title`),
        answer: explained.actions[action],
      })),
      ...FIELD_KINDS.flatMap((kind) =>
        explained[kind].map((answer) => ({
          key: `${kind} ${answer.name}`,
          title: t('permissions.check.field', { title: props.fieldTitle(kind, answer.name) }),
          answer,
        })),
      ),
    ];
  return (
    <div className="flex flex-col gap-2">
      <p id={labelId} className="font-medium wrap-anywhere">
        {t('permissions.check.result', { name: props.name })}
      </p>
      <ul aria-labelledby={labelId} className="flex flex-col divide-y rounded-md border">
        {rows.map(({ key, title, answer }) => (
          <li key={key} className="flex flex-col px-3 py-2">
            <span className="wrap-anywhere">{title}</span>{' '}
            <span>
              <strong>
                {t(answer.allowed ? 'permissions.check.yes' : 'permissions.check.no')}
              </strong>
              <span className="text-muted-foreground">
                {': '}
                {t(`permissions.check.why.${answer.reason}`)}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChosenOne(props: {
  readonly label: string;
  readonly none: string;
  readonly chosen: Chosen | undefined;
}): React.JSX.Element {
  const { chosen } = props;
  return (
    <p className="wrap-anywhere">
      <span className="text-muted-foreground">{props.label}: </span>
      {chosen === undefined ? props.none : `${chosen.title} (${chosen.identifier})`}
    </p>
  );
}

export function CheckPerson(props: {
  readonly blueprint: string;
  readonly lists: Lists;
  readonly fieldTitle: (kind: FieldKind, name: string) => string;
}): React.JSX.Element {
  const { blueprint } = props;
  const { t } = useTranslation('blueprints');
  const apiClient = useApiClient();
  const headingId = useId();
  const personRef = useRef<HTMLButtonElement>(null);
  const entityRef = useRef<HTMLButtonElement>(null);
  const [person, setPerson] = useState<Chosen>();
  const [entity, setEntity] = useState<Chosen>();
  const [choosing, setChoosing] = useState<'person' | 'entity'>();
  const check = useMutation({
    mutationFn: (asked: Parameters<typeof apiClient.blueprintPermissions.explain>[0]) =>
      apiClient.blueprintPermissions.explain(asked),
  });

  const question =
    person === undefined
      ? undefined
      : {
          blueprint,
          person: person.identifier,
          ...(entity !== undefined && { entity: entity.identifier }),
          permissions: documentOf(props.lists),
        };
  // An answer is of what was asked: with something else on the page, it is old.
  const isCurrent = JSON.stringify(check.variables) === JSON.stringify(question);
  const isPending = check.isPending && isCurrent;
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-4 self-start rounded-lg border p-4"
    >
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-lg font-semibold">
          {t('permissions.check.title')}
        </h2>
        <p className="text-muted-foreground">{t('permissions.check.hint')}</p>
      </div>
      <div className="flex flex-col items-start gap-2">
        <ChosenOne
          label={t('permissions.check.person')}
          none={t('permissions.check.noPerson')}
          chosen={person}
        />
        <Button
          ref={personRef}
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setChoosing('person');
          }}
        >
          {t('permissions.check.choosePerson')}
        </Button>
      </div>
      <div className="flex flex-col items-start gap-2">
        <ChosenOne
          label={t('permissions.check.entity')}
          none={t('permissions.check.noEntity')}
          chosen={entity}
        />
        <div className="flex flex-wrap gap-2">
          <Button
            ref={entityRef}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setChoosing('entity');
            }}
          >
            {t('permissions.check.chooseEntity')}
          </Button>
          {entity !== undefined && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                entityRef.current?.focus();
                setEntity(undefined);
              }}
            >
              {t('permissions.check.clearEntity')}
            </Button>
          )}
        </div>
      </div>
      <Button
        type="button"
        className="self-start aria-disabled:opacity-50"
        // Not `disabled`, so that it keeps the focus.
        aria-disabled={question === undefined || isPending || undefined}
        onClick={() => {
          if (question !== undefined && !isPending) check.mutate(question);
        }}
      >
        {t('permissions.check.run')}
      </Button>
      <div role="status" className="flex flex-col empty:-mt-4">
        {isPending && t('permissions.check.running')}
        {check.isSuccess && isCurrent && person !== undefined && (
          <Answers name={person.title} explained={check.data} fieldTitle={props.fieldTitle} />
        )}
      </div>
      {check.isError && isCurrent && (
        <FailureAlert
          texts="blueprints"
          messageKey={failureKey(check.error, {
            server: 'permissions.check.error',
            notFound: 'permissions.check.notFound',
            validation: 'permissions.error.validation',
            limit: 'permissions.error.limit',
          })}
        />
      )}
      {choosing !== undefined && (
        <ChooseEntity
          blueprint={choosing === 'person' ? PEOPLE : blueprint}
          title={t(
            choosing === 'person' ? 'permissions.choose.checked' : 'permissions.choose.entity',
          )}
          fallbackFocus={choosing === 'person' ? personRef : entityRef}
          onChoose={choosing === 'person' ? setPerson : setEntity}
          onClose={() => {
            setChoosing(undefined);
          }}
        />
      )}
    </section>
  );
}

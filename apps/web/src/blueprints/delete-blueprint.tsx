/** "Delete" (061 design D8), which asks for the identifier. */
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { useApiClient } from '../api/api-client-context.js';
import { computedUsers, toApiError } from '../api/errors.js';
import { sidebarBlueprintsQuery } from '../app/blueprint-sidebar.js';
import type { Blueprint } from '../catalog/filter-fields.js';
import { currentLocale, localizedText } from '../i18n/i18n.js';
import { ConfirmDialog } from '../settings/confirm-dialog.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';
import { FormField } from '../settings/form-field.js';
import { withStepUp } from '../state/step-up.js';

import { catalogOf } from './catalog.js';
import { definitionOf } from './definition.js';
import { ComputedUsers } from './save-failure.js';

const LINK = 'underline underline-offset-4 wrap-anywhere';

function DeleteFailure(props: {
  readonly error: unknown;
  readonly blueprint: Blueprint;
}): React.JSX.Element {
  const { error, blueprint } = props;
  const { identifier } = blueprint;
  const { t, i18n } = useTranslation('blueprints');
  const locale = currentLocale(i18n);
  const blueprints = useQuery(sidebarBlueprintsQuery(useApiClient())).data?.items ?? [];
  const failure = toApiError(error);
  if (failure.kind !== 'reference_violation') {
    return (
      <FailureAlert texts="blueprints" messageKey={failureKey(error, { server: 'error.delete' })} />
    );
  }
  const users = computedUsers(error);
  if (users.length > 0) {
    const own = { identifier, definition: definitionOf(blueprint) };
    return (
      <ComputedUsers
        users={users}
        text={t('delete.pointed')}
        catalog={catalogOf(blueprints, own, locale)}
      />
    );
  }
  if (failure.referrers.length > 0 || failure.notVisible > 0) {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-col items-start gap-2">
          <p>{t('delete.entities')}</p>
          <Link to="/catalog/$blueprint" params={{ blueprint: identifier }} className={LINK}>
            {t('delete.seeEntities')}
          </Link>
        </AlertDescription>
      </Alert>
    );
  }
  const pointing = blueprints.filter(
    (other) =>
      other.identifier !== identifier &&
      Object.values(other.relations).some(({ target }) => target === identifier),
  );
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-col gap-2">
        <p>{t('delete.pointed')}</p>
        {pointing.length > 0 && (
          <ul aria-label={t('delete.pointedLabel')} className="list-disc pl-5">
            {pointing.map((other) => (
              <li key={other.identifier}>
                <Link
                  to="/settings/blueprints/$blueprint"
                  params={{ blueprint: other.identifier }}
                  className={LINK}
                >
                  {localizedText(other.title, locale)}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </AlertDescription>
    </Alert>
  );
}

export function DeleteBlueprint(props: {
  readonly blueprint: Blueprint;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly onDeleted: () => void;
}): React.JSX.Element {
  const { blueprint } = props;
  const { identifier } = blueprint;
  const { t, i18n } = useTranslation('blueprints');
  const apiClient = useApiClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [text, setText] = useState('');
  const [isWrong, setIsWrong] = useState(false);
  const mutation = useMutation({
    mutationFn: () => withStepUp(() => apiClient.blueprints.delete({ blueprint: identifier })),
  });

  function confirm(): void {
    if (text.trim() !== identifier) {
      flushSync(() => {
        setIsWrong(true);
      });
      inputRef.current?.focus();
      return;
    }
    mutation.mutate(undefined, { onSuccess: props.onDeleted });
  }

  return (
    <>
      <Button
        type="button"
        variant="destructive"
        onClick={() => {
          setText('');
          setIsWrong(false);
          mutation.reset();
          setIsOpen(true);
        }}
      >
        {t('delete.open')}
      </Button>
      {isOpen && (
        <ConfirmDialog
          title={t('delete.title', { title: localizedText(blueprint.title, currentLocale(i18n)) })}
          description={t('delete.text')}
          confirm={t('delete.open')}
          cancel={t('cancel')}
          pending={mutation.isPending}
          onConfirm={confirm}
          onClose={() => {
            setIsOpen(false);
          }}
          fallbackFocus={props.fallbackFocus}
        >
          <FormField
            label={t('delete.label', { identifier })}
            error={isWrong ? t('delete.wrong') : undefined}
          >
            {(control) => (
              <Input
                {...control}
                ref={inputRef}
                autoComplete="off"
                spellCheck={false}
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  setIsWrong(false);
                }}
              />
            )}
          </FormField>
          {mutation.isError && <DeleteFailure error={mutation.error} blueprint={blueprint} />}
        </ConfirmDialog>
      )}
    </>
  );
}

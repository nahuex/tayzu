/**
 * The title and the description of a team (053 design D7). It is based on the version it
 * started from, so it cannot overwrite one that the user has not seen: a conflict keeps what
 * was typed and offers to load the new version.
 */
import { useMutation } from '@tanstack/react-query';
import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { distinctErrorCode } from '../api/errors.js';
import type { Entity } from '../catalog/table-entities.js';
import { useSessionCacheWrite } from '../state/session-cache.js';

import { FailureAlert } from './failure-alert.js';
import { failureKey } from './failure-key.js';
import { TeamTextField, refusedFields, useFieldErrors } from './team-fields.js';
import { teamQuery } from './team-queries.js';

interface TeamTexts {
  readonly title: string;
  readonly description: string;
}

export function descriptionOf(team: Entity): string {
  const description = team.spec.properties['description'];
  return typeof description === 'string' ? description : '';
}

/** A description left empty is not sent, so the team has none. */
export function textsToSend({ title, description }: TeamTexts) {
  return { title, ...(description.trim() !== '' && { description }) };
}

export function TeamForm(props: {
  readonly team: Entity;
  readonly onLoadNew: () => void;
}): React.JSX.Element {
  const { t } = useTranslation('common');
  const apiClient = useApiClient();
  const writeToCache = useSessionCacheWrite();
  const { formRef, errors, refuse, clear } = useFieldErrors();
  const [version, setVersion] = useState(props.team.version);
  const [texts, setTexts] = useState<TeamTexts>(() => ({
    title: props.team.title,
    description: descriptionOf(props.team),
  }));
  const { identifier } = props.team;

  const mutation = useMutation({
    mutationFn: () =>
      apiClient.teams.update({
        team: identifier,
        ...textsToSend(texts),
        expectedVersion: version,
      }),
    onSuccess: async (saved) => {
      setVersion(saved.version);
      await writeToCache<Entity>(teamQuery(apiClient, identifier).queryKey, () => saved);
    },
    onError: (error) => {
      refuse(refusedFields(error));
    },
  });

  const change = (name: keyof TeamTexts) => (value: string) => {
    setTexts((current) => ({ ...current, [name]: value }));
    clear(name);
    if (mutation.isSuccess) mutation.reset();
  };

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (!mutation.isPending) mutation.mutate();
  }

  const hasRefusedField = Object.keys(refusedFields(mutation.error)).length > 0;
  return (
    <form ref={formRef} noValidate className="flex max-w-xl flex-col gap-6" onSubmit={submit}>
      <TeamTextField name="title" value={texts.title} errors={errors} onChange={change('title')} />
      <TeamTextField
        name="description"
        value={texts.description}
        errors={errors}
        onChange={change('description')}
      />
      {mutation.isError && !hasRefusedField && (
        <FailureAlert
          messageKey={failureKey(mutation.error, { server: 'error.save', conflict: 'conflict' })}
        >
          {distinctErrorCode(mutation.error) === 'CATALOG_VERSION_CONFLICT' && (
            <Button type="button" variant="outline" size="sm" onClick={props.onLoadNew}>
              {t('teams.loadNew')}
            </Button>
          )}
        </FailureAlert>
      )}
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={mutation.isPending}>
          {t('teams.save')}
        </Button>
        <p role="status" className="text-sm text-muted-foreground">
          {mutation.isSuccess && t('teams.saved')}
        </p>
      </div>
    </form>
  );
}

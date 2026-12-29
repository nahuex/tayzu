/** The tab of who writes the entities of a blueprint (014 design D6). It is saved apart. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { distinctErrorCode } from '../api/errors.js';
import { currentLocale } from '../i18n/i18n.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';
import { LeaveGuard } from '../settings/leave-guard.js';
import { withStepUp } from '../state/step-up.js';

import { itemTitle, optionsOf } from './catalog.js';
import { CheckPerson } from './check-person.js';
import { type Definition, itemOf } from './definition.js';
import { Choice } from './fields.js';
import { PermissionList } from './permission-list.js';
import {
  type Action,
  ACTIONS,
  documentOf,
  FIELD_KINDS,
  fieldKey,
  type FieldKind,
  type List,
  type Lists,
  listsOf,
  NOBODY,
  readFieldKey,
  readLists,
  textOf,
  withList,
} from './permissions.js';
import { permissionsQuery, type SavedPermissions, writersQuery } from './permissions-queries.js';

/** What somebody had chosen before a verification, over the version that was saved then. */
export interface KeptPermissions {
  /** 0 when none was ever saved. */
  readonly version: number;
  readonly text: string;
}

interface Props {
  readonly blueprint: string;
  /** The one that is saved. */
  readonly definition: Definition;
  readonly kept: KeptPermissions | undefined;
  /** False when it is not kept. */
  readonly keep: (kept: KeptPermissions) => boolean;
}

function ActionRule(props: {
  readonly action: Action;
  readonly list: List | undefined;
  readonly gone: SavedPermissions['unknown'];
  readonly onChange: (list: List | undefined) => void;
}): React.JSX.Element {
  const { action, list } = props;
  const { t } = useTranslation('blueprints');
  const name = useId();
  return (
    <fieldset className="flex min-w-0 flex-col gap-3 rounded-lg border p-3">
      <legend className="px-1 font-medium">{t(`permissions.action.${action}.title`)}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {(['general', 'listed'] as const).map((rule) => (
          <label key={rule} className="flex items-center gap-1.5">
            <input
              type="radio"
              name={name}
              checked={(list === undefined) === (rule === 'general')}
              onChange={() => {
                props.onChange(rule === 'general' ? undefined : NOBODY);
              }}
            />
            {t(`permissions.${rule}`)}
          </label>
        ))}
      </div>
      {list === undefined ? (
        <p className="text-muted-foreground">{t(`permissions.action.${action}.general`)}</p>
      ) : (
        <>
          {action === 'update' && (
            <p className="text-muted-foreground">{t('permissions.action.update.listed')}</p>
          )}
          <PermissionList
            list={list}
            gone={props.gone}
            isForNew={action === 'register'}
            onChange={props.onChange}
          />
        </>
      )}
    </fieldset>
  );
}

function FieldLists(props: {
  readonly definition: Definition;
  readonly lists: Lists;
  readonly gone: SavedPermissions['unknown'];
  readonly fieldTitle: (kind: FieldKind, name: string) => string;
  readonly onChange: (kind: FieldKind, name: string, list: List | undefined) => void;
}): React.JSX.Element {
  const { definition, lists, onChange } = props;
  const { t, i18n } = useTranslation('blueprints');
  const locale = currentLocale(i18n);
  const headingId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const [chosen, setChosen] = useState('');
  const groups = FIELD_KINDS.map((kind) => ({
    label: t(`tab.${kind}`),
    options: optionsOf(definition, kind, locale)
      .filter(({ value }) => !Object.hasOwn(lists[kind], value))
      .map(({ value, text }) => ({ value: fieldKey(kind, value), text })),
  }));
  const own = FIELD_KINDS.flatMap((kind) =>
    Object.entries(lists[kind]).map(([name, list]) => ({ kind, name, list })),
  );

  function add(): void {
    const field = readFieldKey(chosen);
    if (field === undefined) return;
    flushSync(() => {
      setChosen('');
      onChange(field.kind, field.name, NOBODY);
    });
    for (const group of sectionRef.current?.querySelectorAll<HTMLElement>('[data-field]') ?? []) {
      if (group.dataset['field'] === fieldKey(field.kind, field.name)) group.focus();
    }
  }

  return (
    <section ref={sectionRef} aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-lg font-semibold">
          {t('permissions.fields.title')}
        </h2>
        <p className="text-muted-foreground">{t('permissions.fields.hint')}</p>
      </div>
      {own.length === 0 && <p className="text-muted-foreground">{t('permissions.fields.empty')}</p>}
      {own.map(({ kind, name, list }) => {
        const title = props.fieldTitle(kind, name);
        return (
          <fieldset
            key={fieldKey(kind, name)}
            data-field={fieldKey(kind, name)}
            tabIndex={-1}
            className="flex min-w-0 flex-col gap-3 rounded-lg border p-3 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <legend className="px-1 font-medium wrap-anywhere">{title}</legend>
            {itemOf(definition, kind, name) === undefined && (
              <p className="text-muted-foreground">{t('permissions.fields.gone')}</p>
            )}
            <PermissionList
              list={list}
              gone={props.gone}
              onChange={(next) => {
                onChange(kind, name, next);
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => {
                sectionRef.current?.querySelector('select')?.focus();
                onChange(kind, name, undefined);
              }}
            >
              {t('permissions.fields.remove', { title })}
            </Button>
          </fieldset>
        );
      })}
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 basis-48">
          <Choice
            label={t('permissions.fields.add')}
            value={chosen}
            groups={groups}
            error={undefined}
            onChange={setChosen}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          aria-disabled={chosen === '' || undefined}
          className="aria-disabled:opacity-50"
          onClick={add}
        >
          {t('permissions.fields.addButton')}
        </Button>
      </div>
    </section>
  );
}

function Writers({ blueprint }: { readonly blueprint: string }): React.JSX.Element {
  const { t } = useTranslation('blueprints');
  const headingId = useId();
  const { data, isError } = useQuery(writersQuery(useApiClient(), blueprint));
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="text-lg font-semibold">
        {t('permissions.workflows.title')}
      </h2>
      <p className="text-muted-foreground">{t('permissions.workflows.hint')}</p>
      {isError && <p>{t('permissions.workflows.error')}</p>}
      {data?.length === 0 && <p>{t('permissions.workflows.empty')}</p>}
      {data !== undefined && data.length > 0 && (
        <ul aria-labelledby={headingId} className="list-disc pl-5">
          {data.map(({ identifier, title }) => (
            <li key={identifier}>
              <Link
                to="/workflows/$workflow"
                params={{ workflow: identifier }}
                className="underline underline-offset-4 wrap-anywhere"
              >
                {title}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PermissionsEditor(
  props: Props & {
    readonly saved: SavedPermissions;
    readonly loadSaved: () => Promise<SavedPermissions | undefined>;
  },
): React.JSX.Element {
  const { blueprint, definition, kept } = props;
  const { t, i18n } = useTranslation('blueprints');
  const locale = currentLocale(i18n);
  const apiClient = useApiClient();
  const queryClient = useQueryClient();
  const saveRef = useRef<HTMLButtonElement>(null);
  const [base, setBase] = useState(() => ({
    text: textOf(listsOf(props.saved.permissions)),
    version: kept === undefined ? (props.saved.version ?? 0) : kept.version,
    unknown: props.saved.unknown,
    isUnreadable: props.saved.isUnreadable,
  }));
  const [lists, setLists] = useState<Lists>(() =>
    kept === undefined ? listsOf(props.saved.permissions) : readLists(kept.text),
  );
  const [isReturned, setIsReturned] = useState(kept !== undefined);
  const [isLeaving, setIsLeaving] = useState(false);
  const text = textOf(lists);
  const hasChanges = text !== base.text;

  const start = (saved: SavedPermissions): void => {
    setBase({
      text: textOf(listsOf(saved.permissions)),
      version: saved.version ?? 0,
      unknown: saved.unknown,
      isUnreadable: saved.isUnreadable,
    });
    setIsReturned(false);
  };

  const mutation = useMutation({
    mutationFn: (sent: { readonly lists: Lists; readonly version: number }) =>
      withStepUp(
        () =>
          apiClient.blueprintPermissions.set({
            blueprint,
            permissions: documentOf(sent.lists),
            ...(sent.version > 0 && { expectedVersion: sent.version }),
          }),
        () => {
          // The browser would ask about what is not saved, and it is kept.
          if (props.keep({ version: sent.version, text: textOf(sent.lists) })) {
            flushSync(() => {
              setIsLeaving(true);
            });
          }
        },
      ),
    onSuccess: (saved) => {
      queryClient.setQueryData(permissionsQuery(apiClient, blueprint).queryKey, saved);
      start(saved);
    },
    // They are still here.
    onSettled: () => {
      setIsLeaving(false);
    },
  });

  const change = (next: Lists): void => {
    if (mutation.isSuccess) mutation.reset();
    setLists(next);
  };

  async function load(): Promise<void> {
    const saved = await props.loadSaved();
    if (saved === undefined) return;
    start(saved);
    setLists(listsOf(saved.permissions));
    mutation.reset();
    saveRef.current?.focus();
  }

  const fieldTitle = (kind: FieldKind, name: string): string =>
    itemTitle(definition, kind, name, locale);
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="flex min-w-0 flex-col gap-8">
        {isReturned && (
          <Alert role="status">
            <AlertDescription>{t('permissions.returned')}</AlertDescription>
          </Alert>
        )}
        {base.isUnreadable && (
          <Alert variant="destructive">
            <AlertDescription>{t('permissions.unreadable')}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-col gap-4">
          <p className="text-muted-foreground">{t('permissions.hint')}</p>
          {ACTIONS.map((action) => (
            <ActionRule
              key={action}
              action={action}
              list={lists.actions[action]}
              gone={base.unknown}
              onChange={(list) => {
                change({ ...lists, actions: withList(lists.actions, action, list) });
              }}
            />
          ))}
        </div>
        <FieldLists
          definition={definition}
          lists={lists}
          gone={base.unknown}
          fieldTitle={fieldTitle}
          onChange={(kind, name, list) => {
            change({ ...lists, [kind]: withList(lists[kind], name, list) });
          }}
        />
        <Writers blueprint={blueprint} />
        {mutation.isError && (
          <FailureAlert
            texts="blueprints"
            messageKey={failureKey(mutation.error, {
              server: 'permissions.error.save',
              limit: 'permissions.error.limit',
              conflict: 'permissions.error.conflict',
              validation: 'permissions.error.validation',
            })}
          >
            {distinctErrorCode(mutation.error) === 'CATALOG_VERSION_CONFLICT' && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void load();
                }}
              >
                {t('permissions.error.load')}
              </Button>
            )}
          </FailureAlert>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            ref={saveRef}
            type="button"
            disabled={mutation.isPending}
            onClick={() => {
              mutation.mutate({ lists, version: base.version });
            }}
          >
            {t('permissions.save')}
          </Button>
          <p role="status" className="text-muted-foreground">
            {hasChanges ? t('permissions.unsaved') : mutation.isSuccess && t('permissions.saved')}
          </p>
        </div>
      </div>
      <CheckPerson blueprint={blueprint} lists={lists} fieldTitle={fieldTitle} />
      <LeaveGuard
        hasChanges={hasChanges && !isLeaving}
        description={t('permissions.leave')}
        fallbackFocus={saveRef}
      />
    </div>
  );
}

export function PermissionsTab(props: Props): React.JSX.Element {
  const { t } = useTranslation('blueprints');
  const query = useQuery(permissionsQuery(useApiClient(), props.blueprint));
  const { data, error } = query;
  // It starts from a fresh read.
  if (data !== undefined && query.isFetchedAfterMount) {
    return (
      <PermissionsEditor
        {...props}
        saved={data}
        loadSaved={async () => {
          const saved = await query.refetch();
          return saved.isSuccess ? saved.data : undefined;
        }}
      />
    );
  }
  return error === null ? (
    <p role="status" aria-busy="true">
      {t('loading')}
    </p>
  ) : (
    <FailureAlert
      texts="blueprints"
      messageKey={failureKey(error, { server: 'permissions.loadError' })}
    />
  );
}

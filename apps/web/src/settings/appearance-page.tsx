/**
 * `/settings/appearance` (047 design D6 and D8): the organization's name, icon and
 * announcement, for who may change them.
 *
 * `appearance.get` decides who sees the form: without `canUpdate`, and when the read is
 * refused, the page is the not-found page. The write replaces the whole appearance, so the
 * form sends every part, and leaves out the empty ones.
 *
 * - A `validation` answer is tied to its fields by the issue paths.
 * - A `conflict` keeps the input and offers to load the version someone else saved.
 * - Any other failure is an alert that depends on the kind only, never on the server's text.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';
import { toApiError, type ApiError } from '../api/errors.js';
import { APPEARANCE_QUERY_KEY, appearanceQuery, type Appearance } from '../app/appearance.js';
import { NotFoundPage } from '../app/not-found-page.js';
import { CatalogIcon, useIconNames } from '../lib/icons/catalog-icon.js';

type AppearanceInput = Parameters<ApiClient['appearance']['set']>[0];
type Level = NonNullable<Appearance['banner']>['level'];

const LEVELS = ['info', 'warning', 'critical'] as const satisfies readonly Level[];

/** What the controls hold; an empty text means that the part is not set. */
interface FormValues {
  readonly displayName: string;
  readonly icon: string;
  readonly showBanner: boolean;
  readonly textEn: string;
  readonly textEs: string;
  readonly level: Level;
  /** Local time, as a `datetime-local` input holds it. */
  readonly endsAt: string;
}

/** The message key of each refused field, below `appearance.validation`. */
type FieldErrors = Partial<Record<keyof FormValues, string>>;

/** The field and the message of each issue path of the server. */
const REFUSED_FIELDS: ReadonlyMap<string, FieldErrors> = new Map([
  ['/displayName', { displayName: 'displayName' }],
  ['/banner/text/en', { textEn: 'text' }],
  ['/banner/text/es', { textEs: 'text' }],
  ['/banner/endsAt', { endsAt: 'endsAt' }],
]);

const isBlank = (text: string): boolean => text.trim() === '';

/** `instant` in the browser's time zone, to the minute, as a `datetime-local` input holds it. */
function toLocalInput(instant: string | undefined): string {
  const date = new Date(instant ?? NaN);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number, length = 2): string => String(value).padStart(length, '0');
  const day = [pad(date.getFullYear(), 4), pad(date.getMonth() + 1), pad(date.getDate())];
  return `${day.join('-')}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function toFormValues({ displayName, icon, banner }: Appearance): FormValues {
  return {
    displayName: displayName ?? '',
    icon: icon ?? '',
    showBanner: banner !== undefined,
    textEn: banner?.text.en ?? '',
    textEs: banner?.text.es ?? '',
    level: banner?.level ?? 'info',
    endsAt: toLocalInput(banner?.endsAt),
  };
}

/** The instant to send; one the user did not touch keeps its seconds and its offset. */
function endsAtOf(values: FormValues, stored: Appearance): string | undefined {
  if (values.endsAt === '') return undefined;
  const storedEnd = stored.banner?.endsAt;
  return values.endsAt === toLocalInput(storedEnd)
    ? storedEnd
    : new Date(values.endsAt).toISOString();
}

function toInput(values: FormValues, stored: Appearance): AppearanceInput {
  const endsAt = endsAtOf(values, stored);
  return {
    ...(!isBlank(values.displayName) && { displayName: values.displayName }),
    ...(values.icon !== '' && { icon: values.icon }),
    ...(values.showBanner && {
      banner: {
        text: { en: values.textEn, ...(!isBlank(values.textEs) && { es: values.textEs }) },
        level: values.level,
        ...(endsAt !== undefined && { endsAt }),
      },
    }),
    ...(stored.version !== null && { expectedVersion: stored.version }),
  };
}

function refusedFields(error: ApiError): FieldErrors {
  if (error.kind !== 'validation') return {};
  return Object.assign(
    {},
    ...error.issues.map(({ path }) => REFUSED_FIELDS.get(path)),
  ) as FieldErrors;
}

/** The attributes that tie a control to its label, its hint and its error. */
interface ControlProps {
  readonly id: string;
  readonly 'aria-invalid': true | undefined;
  readonly 'aria-describedby': string | undefined;
}

function FormField(props: {
  readonly label: string;
  readonly hint?: string;
  readonly error: string | undefined;
  readonly children: (control: ControlProps) => ReactNode;
}): React.JSX.Element {
  const id = useId();
  const hintId = props.hint === undefined ? undefined : `${id}-hint`;
  const errorId = props.error === undefined ? undefined : `${id}-error`;
  const describedBy = [errorId, hintId].filter((part) => part !== undefined).join(' ');
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{props.label}</Label>
      {props.children({
        id,
        'aria-invalid': errorId === undefined ? undefined : true,
        'aria-describedby': describedBy === '' ? undefined : describedBy,
      })}
      {errorId !== undefined && (
        <p id={errorId} className="text-sm text-destructive">
          {props.error}
        </p>
      )}
      {hintId !== undefined && (
        <p id={hintId} className="text-sm text-muted-foreground">
          {props.hint}
        </p>
      )}
    </div>
  );
}

const SELECT_CLASS =
  'h-8 w-full rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';

/**
 * The icons of the library, or none. A stored icon that the library does not have is an
 * option too, so it stays until the user picks another.
 */
function IconSelect(props: {
  readonly control: ControlProps;
  readonly value: string;
  readonly stored: string | undefined;
  readonly onChange: (icon: string) => void;
}): React.JSX.Element {
  const { t } = useTranslation('common');
  const names = useIconNames();
  return (
    <div className="flex items-center gap-2">
      <select
        {...props.control}
        value={props.value}
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
        className={SELECT_CLASS}
      >
        <option value="">{t('appearance.noIcon')}</option>
        {props.stored !== undefined && !names.includes(props.stored) && (
          <option value={props.stored}>{props.stored}</option>
        )}
        {names.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      {props.value !== '' && (
        <span className="text-xl">
          <CatalogIcon name={props.value} />
        </span>
      )}
    </div>
  );
}

/** The alert of a failed save, or nothing when the fields or the shell show it. */
function SaveFailure(props: {
  readonly error: ApiError;
  readonly onLoadNew: () => void;
}): React.JSX.Element | null {
  const { t } = useTranslation('common');
  const { kind } = props.error;
  // The shell ends a lost session.
  if (kind === 'unauthenticated' || Object.keys(refusedFields(props.error)).length > 0) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-col items-start gap-2">
        {kind === 'conflict' ? (
          <>
            <p>{t('appearance.conflict')}</p>
            <Button type="button" variant="outline" size="sm" onClick={props.onLoadNew}>
              {t('appearance.loadNew')}
            </Button>
          </>
        ) : (
          <p>{t(`appearance.error.${kind === 'forbidden' ? 'forbidden' : 'server'}`)}</p>
        )}
      </AlertDescription>
    </Alert>
  );
}

function AppearanceForm(props: {
  readonly appearance: Appearance;
  readonly onLoadNew: () => void;
}): React.JSX.Element {
  const { t } = useTranslation('common');
  const apiClient = useApiClient();
  const queryClient = useQueryClient();
  const formRef = useRef<HTMLFormElement>(null);
  const endsAtRef = useRef<HTMLInputElement>(null);
  const checkboxId = useId();
  // The version the input is based on. A later read of the page never changes it, so a
  // save cannot overwrite a version the user has not seen.
  const [stored, setStored] = useState(props.appearance);
  const [values, setValues] = useState(() => toFormValues(props.appearance));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [refusals, setRefusals] = useState(0);

  const refuse = (refused: FieldErrors): void => {
    setErrors(refused);
    setRefusals((count) => count + 1);
  };

  const mutation = useMutation({
    mutationFn: (input: AppearanceInput) => apiClient.appearance.set(input),
    onSuccess: async (saved) => {
      setStored(saved);
      // A read that is still on its way may hold the appearance from before the save.
      await queryClient.cancelQueries({ queryKey: APPEARANCE_QUERY_KEY });
      queryClient.setQueryData(APPEARANCE_QUERY_KEY, saved);
    },
    onError: (error) => {
      refuse(refusedFields(toApiError(error)));
    },
  });

  useEffect(() => {
    if (refusals === 0) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refusals]);

  function change<K extends keyof FormValues>(name: K, value: FormValues[K]): void {
    setValues((current) => ({ ...current, [name]: value }));
    setErrors((current) => ({ ...current, [name]: undefined }));
    if (mutation.isSuccess) mutation.reset();
  }

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (mutation.isPending) return;
    const refused: FieldErrors = {
      ...(values.showBanner && isBlank(values.textEn) && { textEn: 'textEnRequired' }),
      // The input has no value while its date or time is incomplete.
      ...(endsAtRef.current?.validity.badInput === true && { endsAt: 'endsAt' }),
    };
    if (Object.keys(refused).length > 0) {
      mutation.reset();
      refuse(refused);
      return;
    }
    setErrors({});
    mutation.mutate(toInput(values, stored));
  }

  const errorOf = (name: keyof FormValues): string | undefined =>
    errors[name] === undefined ? undefined : t(`appearance.validation.${errors[name]}`);

  return (
    <form ref={formRef} noValidate className="flex flex-col gap-6" onSubmit={submit}>
      <FormField label={t('appearance.displayName')} error={errorOf('displayName')}>
        {(control) => (
          <Input
            {...control}
            autoComplete="off"
            value={values.displayName}
            onChange={(event) => {
              change('displayName', event.target.value);
            }}
          />
        )}
      </FormField>
      <FormField label={t('appearance.icon')} error={errorOf('icon')}>
        {(control) => (
          <IconSelect
            control={control}
            value={values.icon}
            stored={stored.icon}
            onChange={(icon) => {
              change('icon', icon);
            }}
          />
        )}
      </FormField>
      <div className="flex items-center gap-2">
        <input
          id={checkboxId}
          type="checkbox"
          className="size-4 accent-primary"
          checked={values.showBanner}
          onChange={(event) => {
            change('showBanner', event.target.checked);
          }}
        />
        <Label htmlFor={checkboxId}>{t('appearance.showBanner')}</Label>
      </div>
      {values.showBanner && (
        <div className="flex flex-col gap-6 rounded-lg border p-4">
          <FormField label={t('appearance.textEn')} error={errorOf('textEn')}>
            {(control) => (
              <Textarea
                {...control}
                aria-required="true"
                value={values.textEn}
                onChange={(event) => {
                  change('textEn', event.target.value);
                }}
              />
            )}
          </FormField>
          <FormField
            label={t('appearance.textEs')}
            hint={t('appearance.textEsHint')}
            error={errorOf('textEs')}
          >
            {(control) => (
              <Textarea
                {...control}
                value={values.textEs}
                onChange={(event) => {
                  change('textEs', event.target.value);
                }}
              />
            )}
          </FormField>
          <FormField label={t('appearance.level')} error={errorOf('level')}>
            {(control) => (
              <select
                {...control}
                value={values.level}
                onChange={(event) => {
                  const level = LEVELS.find((known) => known === event.target.value);
                  if (level !== undefined) change('level', level);
                }}
                className={SELECT_CLASS}
              >
                {LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {t(`announcement.level.${level}`)}
                  </option>
                ))}
              </select>
            )}
          </FormField>
          <FormField
            label={t('appearance.endsAt')}
            hint={t('appearance.endsAtHint')}
            error={errorOf('endsAt')}
          >
            {(control) => (
              <Input
                {...control}
                ref={endsAtRef}
                type="datetime-local"
                value={values.endsAt}
                onChange={(event) => {
                  change('endsAt', event.target.value);
                }}
              />
            )}
          </FormField>
        </div>
      )}
      {mutation.isError && (
        <SaveFailure error={toApiError(mutation.error)} onLoadNew={props.onLoadNew} />
      )}
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={mutation.isPending}>
          {t('appearance.save')}
        </Button>
        <p role="status" className="text-sm text-muted-foreground">
          {mutation.isSuccess && t('appearance.saved')}
        </p>
      </div>
    </form>
  );
}

export function AppearancePage(): React.JSX.Element {
  const { t } = useTranslation('common');
  const query = useQuery(appearanceQuery(useApiClient()));
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Each new version the user asks for starts a new form.
  const [loads, setLoads] = useState(0);
  const failure = query.isError ? toApiError(query.error).kind : undefined;

  if (failure === 'forbidden' || failure === 'not_found' || query.data?.canUpdate === false) {
    return <NotFoundPage />;
  }

  const loadNew = async (): Promise<void> => {
    const { isSuccess } = await query.refetch();
    if (!isSuccess) return;
    setLoads((count) => count + 1);
    headingRef.current?.focus();
  };

  // The shell may have read the appearance long ago: the form starts from a fresh read.
  const appearance = query.isFetchedAfterMount ? query.data : undefined;
  return (
    <div className="flex w-full max-w-xl flex-col gap-6 p-6">
      <div className="flex flex-col gap-1">
        <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold outline-none">
          {t('appearance.title')}
        </h1>
        <p className="text-sm text-muted-foreground">{t('appearance.description')}</p>
      </div>
      {failure !== undefined && (
        <Alert variant="destructive">
          <AlertDescription>{t('appearance.error.load')}</AlertDescription>
        </Alert>
      )}
      {appearance !== undefined && (
        <AppearanceForm
          key={loads}
          appearance={appearance}
          onLoadNew={() => {
            void loadNew();
          }}
        />
      )}
    </div>
  );
}

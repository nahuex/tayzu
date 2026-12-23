/** The fields of a team, shared by the form that creates one and the one that changes it. */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

import { distinctErrorCode, toApiError } from '../api/errors.js';

import { FormField } from './form-field.js';

const FIELDS = ['title', 'identifier', 'description'] as const;
type FieldName = (typeof FIELDS)[number];

/** The message key of each refused field, below `teams.validation`. */
type FieldErrors = Partial<Record<FieldName, string>>;

/** The fields that the server refused. Empty when the failure belongs to no field. */
export function refusedFields(error: unknown): FieldErrors {
  if (distinctErrorCode(error) === 'CATALOG_ALREADY_EXISTS') {
    return { identifier: 'identifierTaken' };
  }
  const failure = toApiError(error);
  if (failure.kind !== 'validation') return {};
  const refused = FIELDS.filter((name) => failure.issues.some(({ path }) => path === `/${name}`));
  return Object.fromEntries(refused.map((name) => [name, name]));
}

/** The errors of a form. A refusal moves the focus to the first field that has one. */
export function useFieldErrors(): {
  readonly formRef: RefObject<HTMLFormElement | null>;
  readonly errors: FieldErrors;
  readonly refuse: (errors: FieldErrors) => void;
  readonly clear: (name: FieldName) => void;
} {
  const formRef = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [refusals, setRefusals] = useState(0);
  useEffect(() => {
    if (refusals === 0) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refusals]);
  return {
    formRef,
    errors,
    refuse: (refused) => {
      setErrors(refused);
      setRefusals((count) => count + 1);
    },
    clear: (name) => {
      setErrors((current) => ({ ...current, [name]: undefined }));
    },
  };
}

export function TeamTextField(props: {
  readonly name: FieldName;
  readonly value: string;
  readonly errors: FieldErrors;
  readonly onChange: (value: string) => void;
}): React.JSX.Element {
  const { name, value, errors, onChange } = props;
  const { t } = useTranslation('common');
  const error = errors[name];
  return (
    <FormField
      label={t(`teams.fields.${name}`)}
      {...(name !== 'title' && { hint: t(`teams.fields.${name}Hint`) })}
      error={error === undefined ? undefined : t(`teams.validation.${error}`)}
    >
      {(control) =>
        name === 'description' ? (
          <Textarea
            {...control}
            value={value}
            onChange={(event) => {
              onChange(event.target.value);
            }}
          />
        ) : (
          <Input
            {...control}
            aria-required="true"
            autoComplete="off"
            {...(name === 'identifier' && { spellCheck: false, autoCapitalize: 'none' })}
            value={value}
            onChange={(event) => {
              onChange(event.target.value);
            }}
          />
        )
      }
    </FormField>
  );
}

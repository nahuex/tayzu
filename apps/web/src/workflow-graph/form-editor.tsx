/**
 * The form of a trigger in its panel (010 design D9): its fields in order, its pages, its rules and
 * where it is offered. All of it works with the keyboard.
 */
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { FormField } from '../settings/form-field.js';

import { type Definition, setField } from './changes.js';
import { keyOf, type StepField, valueAt } from './fields.js';
import {
  addField,
  addPage,
  FIELD_TYPES,
  fieldTitle,
  type FieldType,
  type Form,
  hasPages,
  hiddenInPolicy,
  isRequired,
  MAX_FIELDS,
  MAX_PAGES,
  MAX_PLACES,
  MAX_RULES,
  moveField,
  pagesOf,
  propertiesOf,
  removeField,
  removePage,
  setRequired,
  setType,
  typeOf,
} from './form-changes.js';
import {
  FORM_PATH,
  isComputed,
  LOOK_FIELDS,
  optionsOf,
  pageTitle,
  type Path,
  placeFields,
  PLACES,
  PLACES_PATH,
  placesIn,
  ruleFields,
  rulesPath,
} from './form-fields.js';
import { asList, asObject, asText } from './json.js';
import { Flag, SELECT, StepFieldControl } from './step-field.js';
import { nodeIn, type Steps } from './use-steps.js';

/** What every part of the form needs. */
interface Editing {
  readonly step: string;
  readonly node: unknown;
  readonly form: Form;
  readonly isReadOnly: boolean;
  readonly isRefused: (path: Path) => boolean;
  /** Puts `value` at a place of the node. Without one, it takes it out. */
  readonly set: (path: Path, value: unknown) => void;
  readonly control: (field: StepField) => ReactNode;
}

function Part(props: { readonly title: string; readonly children: ReactNode }): React.JSX.Element {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h4 id={id} className="font-medium">
        {props.title}
      </h4>
      {props.children}
    </section>
  );
}

/** Some fields that go together. */
function Group(props: {
  readonly title: string;
  readonly isTitleShown?: boolean;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <fieldset className="flex min-w-0 flex-col gap-3 rounded-lg border p-3">
      <legend className={props.isTitleShown === false ? 'sr-only' : 'px-1 font-medium'}>
        {props.title}
      </legend>
      {props.children}
    </fieldset>
  );
}

function SmallButton(props: {
  readonly text: string;
  readonly label?: string;
  readonly isDisabled?: boolean;
  /** It keeps the focus when it can do nothing more. */
  readonly isAtTheEnd?: boolean;
  /** To find it when it is somewhere else. */
  readonly mark?: string;
  readonly onPress: () => void;
}): React.JSX.Element {
  const { isAtTheEnd = false } = props;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={props.label}
      data-move={props.mark}
      aria-disabled={isAtTheEnd}
      className="aria-disabled:opacity-50"
      disabled={props.isDisabled}
      onClick={() => {
        if (!isAtTheEnd) props.onPress();
      }}
    >
      {props.text}
    </Button>
  );
}

function TypeSelect(props: {
  readonly type: FieldType | undefined;
  readonly isReadOnly: boolean;
  readonly onChange: (type: FieldType) => void;
}): React.JSX.Element {
  const { t } = useTranslation('workflows');
  return (
    <FormField label={t('graph.form.type')} error={undefined}>
      {(control) => (
        <select
          {...control}
          className={SELECT}
          value={props.type ?? 'other'}
          disabled={props.isReadOnly}
          onChange={(event) => {
            const type = FIELD_TYPES.find((name) => name === event.target.value);
            if (type !== undefined) props.onChange(type);
          }}
        >
          {[...FIELD_TYPES, ...(props.type === undefined ? (['other'] as const) : [])].map(
            (type) => (
              <option key={type} value={type}>
                {t(`graph.form.types.${type}`)}
              </option>
            ),
          )}
        </select>
      )}
    </FormField>
  );
}

function FieldOptions(props: {
  readonly editing: Editing;
  readonly name: string;
}): React.JSX.Element {
  const { editing, name } = props;
  const { form, isReadOnly, set, control } = editing;
  const { t } = useTranslation('workflows');
  const property = asObject(propertiesOf(form)[name]) ?? {};
  const path = [...FORM_PATH, 'properties', name];
  const [title, ...options] = optionsOf(name, property);
  return (
    <Group title={t('graph.form.field', { title: fieldTitle(form, name) })} isTitleShown={false}>
      {title !== undefined && control(title)}
      <p className="wrap-anywhere text-muted-foreground">
        {t('graph.form.name', { name: `.form.${name}` })}
      </p>
      <TypeSelect
        type={typeOf(property)}
        isReadOnly={isReadOnly}
        onChange={(type) => {
          set(path, setType(property, type));
        }}
      />
      <Flag
        label={t('graph.form.required')}
        isChecked={isRequired(form, name)}
        error={undefined}
        isReadOnly={isReadOnly}
        onChange={(isWanted) => {
          set(FORM_PATH, setRequired(form, name, isWanted));
        }}
      />
      <Flag
        label={t('graph.form.isComputed')}
        isChecked={isComputed(property['default'])}
        error={undefined}
        isReadOnly={isReadOnly}
        onChange={(isWanted) => {
          set([...path, 'default'], isWanted ? { jqQuery: '' } : undefined);
        }}
      />
      {options.map(control)}
    </Group>
  );
}

function Rules(props: {
  readonly editing: Editing;
  readonly page: number | undefined;
}): React.JSX.Element {
  const { editing, page } = props;
  const { node, isReadOnly, set, control } = editing;
  const { t } = useTranslation('workflows');
  const path = rulesPath(page);
  const rules = asList(valueAt(node, path)) ?? [];
  return (
    <Part
      title={
        page === undefined
          ? t('graph.form.rules')
          : t('graph.form.rulesOfPage', { number: page + 1 })
      }
    >
      {rules.map((_, index) => (
        <Group key={index} title={t('graph.form.rule', { number: index + 1 })}>
          {ruleFields(path, index).map(control)}
          <div>
            <SmallButton
              text={t('graph.form.removeRule', { number: index + 1 })}
              isDisabled={isReadOnly}
              onPress={() => {
                const left = rules.filter((__, at) => at !== index);
                set(path, left.length === 0 ? undefined : left);
              }}
            />
          </div>
        </Group>
      ))}
      <div>
        <SmallButton
          text={t('graph.form.addRule')}
          isDisabled={isReadOnly || rules.length >= MAX_RULES}
          onPress={() => {
            set(path, [...rules, { constraint: '', message: '' }]);
          }}
        />
      </div>
    </Part>
  );
}

function Places({ editing }: { readonly editing: Editing }): React.JSX.Element {
  const { node, form, isReadOnly, isRefused, set, control } = editing;
  const { t } = useTranslation('workflows');
  const places = placesIn(node);
  return (
    <Part title={t('graph.form.offers')}>
      {places.map((place, index) => {
        const path = [...PLACES_PATH, String(index)];
        const on = asText(asObject(place)?.['on']) ?? '';
        const isKnown = PLACES.some((name) => name === on);
        return (
          <Group key={index} title={t('graph.form.offer', { number: index + 1 })}>
            <FormField
              label={t('graph.field.on')}
              error={isRefused([...path, 'on']) ? t('graph.notAccepted') : undefined}
            >
              {(attributes) => (
                <select
                  {...attributes}
                  className={SELECT}
                  value={on}
                  disabled={isReadOnly}
                  onChange={(event) => {
                    set(path, { on: event.target.value });
                  }}
                >
                  {!isKnown && <option value={on}>{on === '' ? t('graph.choose') : on}</option>}
                  {PLACES.map((name) => (
                    <option key={name} value={name}>
                      {t(`graph.option.${name}`)}
                    </option>
                  ))}
                </select>
              )}
            </FormField>
            {placeFields(index, place, form).map(control)}
            <div>
              <SmallButton
                text={t('graph.form.removeOffer', { number: index + 1 })}
                isDisabled={isReadOnly}
                onPress={() => {
                  const left = places.filter((_, at) => at !== index);
                  set(PLACES_PATH, left.length === 0 ? undefined : left);
                }}
              />
            </div>
          </Group>
        );
      })}
      <div>
        <SmallButton
          text={t('graph.form.addOffer')}
          isDisabled={isReadOnly || places.length >= MAX_PLACES}
          onPress={() => {
            set(PLACES_PATH, [...places, { on: 'ENTITY' }]);
          }}
        />
      </div>
      {LOOK_FIELDS.map(control)}
      <p className="text-muted-foreground">{t('graph.form.notAPermission')}</p>
    </Part>
  );
}

/** The fields of a page, or of the form when it has none. */
function FieldList(props: {
  readonly editing: Editing;
  readonly names: readonly string[];
  readonly open: string | undefined;
  readonly onOpen: (name: string | undefined) => void;
  readonly onMove: (name: string, by: -1 | 1) => void;
  readonly onRemove: (name: string) => void;
}): React.JSX.Element {
  const { editing } = props;
  const { form, isReadOnly } = editing;
  const { t } = useTranslation('workflows');
  return (
    <ol aria-label={t('graph.form.fields')} className="flex flex-col divide-y rounded-lg border">
      {props.names.map((name) => {
        const text = fieldTitle(form, name);
        const isOpen = props.open === name;
        return (
          <li key={name} className="flex flex-col gap-3 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                aria-expanded={isOpen}
                className="min-w-0 rounded-md text-left font-medium wrap-anywhere underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                onClick={() => {
                  props.onOpen(isOpen ? undefined : name);
                }}
              >
                {text}
              </button>
              <div className="flex flex-wrap gap-1">
                <SmallButton
                  text="↑"
                  label={t('graph.form.up', { title: text })}
                  isDisabled={isReadOnly}
                  isAtTheEnd={moveField(form, name, -1) === form}
                  mark={`-1 ${name}`}
                  onPress={() => {
                    props.onMove(name, -1);
                  }}
                />
                <SmallButton
                  text="↓"
                  label={t('graph.form.down', { title: text })}
                  isDisabled={isReadOnly}
                  isAtTheEnd={moveField(form, name, 1) === form}
                  mark={`1 ${name}`}
                  onPress={() => {
                    props.onMove(name, 1);
                  }}
                />
                <SmallButton
                  text="×"
                  label={t('graph.form.remove', { title: text })}
                  isDisabled={isReadOnly}
                  onPress={() => {
                    props.onRemove(name);
                  }}
                />
              </div>
            </div>
            {isOpen && <FieldOptions editing={editing} name={name} />}
          </li>
        );
      })}
    </ol>
  );
}

/** The field of the form that `path`, in the node, is about. */
function fieldAt(path: Path | undefined): string | undefined {
  if (path === undefined) return undefined;
  const fields = [...FORM_PATH, 'properties'];
  return fields.every((part, index) => path[index] === part) ? path[fields.length] : undefined;
}

export function FormEditor(props: {
  readonly step: string;
  readonly form: Form;
  readonly definition: Definition;
  readonly steps: Steps;
  /** Of the field that the server did not accept, in the node. */
  readonly refused: Path | undefined;
  readonly isReadOnly: boolean;
}): React.JSX.Element {
  const { step, form, definition, steps, refused, isReadOnly } = props;
  const { t } = useTranslation('workflows');
  const node = nodeIn(definition, step);
  const config = asObject(asObject(node)?.['config']) ?? {};
  const isOffered = config['type'] === 'SELF_SERVE_TRIGGER';
  const partRef = useRef<HTMLDivElement>(null);
  const newRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [said, setSaid] = useState('');
  const [open, setOpen] = useState<string | undefined>(() => fieldAt(refused));
  const [seen, setSeen] = useState(refused);
  if (refused !== seen) {
    setSeen(refused);
    const name = fieldAt(refused);
    if (name !== undefined) setOpen(name);
  }

  const isRefused = (path: Path): boolean =>
    refused !== undefined && keyOf('', refused) === keyOf('', path);
  const set = (path: Path, value: unknown): void => {
    steps.change(setField(definition, step, path, value));
  };
  const setForm = (next: Form): void => {
    set(FORM_PATH, next);
  };
  const editing: Editing = {
    ...{ step, node, form, isReadOnly, isRefused, set },
    control: (field) => (
      <StepFieldControl
        key={keyOf(field.kind, field.path)}
        field={field}
        value={valueAt(node, field.path)}
        typed={steps.typedIn(step, field.path)}
        isRefused={isRefused(field.path)}
        isReadOnly={isReadOnly}
        onChange={(value, typed) => {
          steps.type(step, field.path, value, typed);
        }}
      />
    ),
  };

  const pages = pagesOf(form);
  const names = pages.flat();
  const isFull = names.length >= MAX_FIELDS;

  function add(): void {
    const text = title.trim();
    if (text === '' || isFull || isReadOnly) return;
    const added = addField(form, text);
    setTitle('');
    setSaid('');
    setForm(added.form);
    setOpen(added.name);
  }

  function move(name: string, by: -1 | 1): void {
    const next = moveField(form, name, by);
    if (next === form) return;
    const order = pagesOf(next).flat();
    flushSync(() => {
      setForm(next);
      setSaid(
        t('graph.form.moved', {
          title: fieldTitle(form, name),
          number: order.indexOf(name) + 1,
          count: order.length,
        }),
      );
    });
    // In another page its button is another one.
    const buttons = partRef.current?.querySelectorAll<HTMLElement>('[data-move]') ?? [];
    for (const button of buttons) {
      if (button.dataset['move'] === `${String(by)} ${name}`) button.focus();
    }
  }

  function remove(name: string): void {
    flushSync(() => {
      setSaid(t('graph.form.removed', { title: fieldTitle(form, name) }));
      setForm(removeField(form, name));
    });
    newRef.current?.focus();
  }

  const list = { editing, open, onOpen: setOpen, onMove: move, onRemove: remove };
  const hidden = hiddenInPolicy(config, form);
  return (
    <div ref={partRef} className="flex flex-col gap-5">
      {isRefused(FORM_PATH) && (
        <Alert variant="destructive">
          <AlertDescription>{t('graph.form.notAccepted')}</AlertDescription>
        </Alert>
      )}
      <Part title={t('graph.form.fields')}>
        {names.length === 0 && <p className="text-muted-foreground">{t('graph.form.empty')}</p>}
        {hasPages(form)
          ? pages.map((fields, index) => (
              <Group key={index} title={t('graph.form.page', { number: index + 1 })}>
                {editing.control(pageTitle(index))}
                {fields.length === 0 ? (
                  <p className="text-muted-foreground">{t('graph.form.pageEmpty')}</p>
                ) : (
                  <FieldList {...list} names={fields} />
                )}
                <Rules editing={editing} page={index} />
                <div>
                  <SmallButton
                    text={t('graph.form.removePage', { number: index + 1 })}
                    isDisabled={isReadOnly}
                    onPress={() => {
                      setForm(removePage(form, index));
                    }}
                  />
                </div>
              </Group>
            ))
          : names.length > 0 && <FieldList {...list} names={names} />}
        <p role="status" className="text-muted-foreground empty:hidden">
          {said}
        </p>
        <FormField label={t('graph.form.newTitle')} error={undefined}>
          {(control) => (
            <div className="flex gap-2">
              <Input
                {...control}
                ref={newRef}
                autoComplete="off"
                value={title}
                readOnly={isReadOnly}
                onChange={(event) => {
                  setTitle(event.target.value);
                }}
                onKeyDown={(event: KeyboardEvent) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  add();
                }}
              />
              <Button type="button" variant="outline" disabled={isReadOnly || isFull} onClick={add}>
                {t('graph.form.add')}
              </Button>
            </div>
          )}
        </FormField>
        <div>
          <SmallButton
            text={t('graph.form.addPage')}
            isDisabled={isReadOnly || pages.length >= MAX_PAGES}
            onPress={() => {
              setForm(addPage(form, (number) => t('graph.form.newPage', { number })));
            }}
          />
        </div>
      </Part>
      {!hasPages(form) && <Rules editing={editing} page={undefined} />}
      {isOffered && <Places editing={editing} />}
      {hidden.length > 0 && (
        <Alert>
          <AlertDescription>
            {t('graph.form.policyWarning', {
              titles: hidden.map((name) => fieldTitle(form, name)).join(', '),
            })}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

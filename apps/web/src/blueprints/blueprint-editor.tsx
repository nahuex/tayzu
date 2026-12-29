/**
 * The form of a blueprint and its JSON, over one draft (061 design D2). A save starts from the
 * version that the draft is based on, so it never overwrites one that nobody here has seen.
 */
import { useMutation, useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';

import { useApiClient } from '../api/api-client-context.js';
import { distinctErrorCode, toApiError } from '../api/errors.js';
import { sidebarBlueprintsQuery } from '../app/blueprint-sidebar.js';
import { currentLocale } from '../i18n/i18n.js';
import { FormField } from '../settings/form-field.js';
import { LeaveGuard } from '../settings/leave-guard.js';
import { YamlArea } from '../settings/yaml-area.js';
import { asObject, asText } from '../workflow-graph/json.js';
import { definitionToText } from '../workflows/definition-json.js';

import { catalogOf } from './catalog.js';
import { lossesOf } from './compare.js';
import { ConfirmLosses, type Losses } from './confirm-losses.js';
import {
  type Definition,
  isGoodName,
  itemOf,
  itemsOf,
  KINDS,
  type Kind,
  nameFrom,
  type Path,
  placeOfKind,
  renameItem,
  setAt,
  setItem,
  titleIsEmpty,
  valueAt,
} from './definition.js';
import type { Editing } from './editing.js';
import { TextControl, TitleControls } from './fields.js';
import { IconPicker } from './icon-picker.js';
import { ItemList, type OpenItem } from './item-list.js';
import { IdentifierControl, ItemPanel } from './item-panel.js';
import { type Place, placeOf } from './refusal.js';
import { SaveFailure } from './save-failure.js';
import { useDraft } from './use-draft.js';

export interface Saved {
  readonly definition: Definition;
  readonly version: number;
}

export interface Sent {
  readonly identifier: string;
  readonly definition: Definition;
  readonly version: number;
}

/** In a tab of their own, or together. */
const TABS = {
  properties: ['properties'],
  relations: ['relations'],
  computed: ['mirrors', 'calculations', 'aggregations'],
  status: ['status'],
} as const satisfies Record<string, readonly Kind[]>;
type Tab = keyof typeof TABS | 'permissions' | 'json';

const tabOf = (kind: Kind): Tab =>
  kind === 'mirrors' || kind === 'calculations' || kind === 'aggregations' ? 'computed' : kind;

/** What the server did not accept, in the definition that was sent. */
interface Refusal {
  readonly sent: Definition;
  readonly place: Place;
}

function placeWithoutTitle(definition: Definition): Place | undefined {
  const field = ['title', 'en'];
  if (titleIsEmpty(definition)) return { field };
  for (const kind of KINDS) {
    const found = itemsOf(definition, kind).find(([, item]) => titleIsEmpty(item));
    if (found !== undefined) return { kind, name: found[0], field };
  }
  return undefined;
}

const pathOf = ({ kind, name, field }: Place): Path =>
  kind === undefined || name === undefined ? field : [...placeOfKind(kind), name, ...field];

export function BlueprintEditor(props: {
  /** `undefined` for a new one. */
  readonly identifier: string | undefined;
  readonly start: Saved;
  /** What somebody had written over another version, before a verification. */
  readonly kept?: { readonly version: number; readonly text: string } | undefined;
  /** For how many entities each calculation failed. */
  readonly failed?: Readonly<Record<string, number>>;
  readonly save: (sent: Sent, beforeLeaving: () => void) => Promise<Saved>;
  /** Those of the blueprint that use what is lost. */
  readonly findScorecards: (losses: Losses['losses']) => Promise<Losses['scorecards']>;
  /** Keeps the text for the trip of a verification. False when it is not kept. */
  readonly keep?: (text: string, version: number) => boolean;
  readonly loadSaved?: () => Promise<Saved | undefined>;
  /** The tab of the permissions, which is saved apart. */
  readonly permissions?: {
    readonly startsOpen: boolean;
    readonly content: (saved: Definition) => ReactNode;
  };
}): React.JSX.Element {
  const { start, kept, permissions } = props;
  const { t, i18n } = useTranslation(['blueprints', 'catalog']);
  const locale = currentLocale(i18n);
  const apiClient = useApiClient();
  const formRef = useRef<HTMLDivElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const [base, setBase] = useState<Saved>(
    kept === undefined ? start : { ...start, version: kept.version },
  );
  const draft = useDraft(start.definition, kept?.text);
  const [tab, setTab] = useState<Tab>(
    permissions?.startsOpen === true ? 'permissions' : 'properties',
  );
  // From the first time, it stays with what is chosen in it.
  const [hasPermissions, setHasPermissions] = useState(tab === 'permissions');
  const [open, setOpen] = useState<OpenItem>();
  const [refusal, setRefusal] = useState<Refusal>();
  const [unplaced, setUnplaced] = useState<string>();
  const [asked, setAsked] = useState<Losses & { readonly sent: Sent }>();
  const [isLeaving, setIsLeaving] = useState(false);
  const [isReturned, setIsReturned] = useState(kept !== undefined);
  const [isFaulty, setIsFaulty] = useState(false);
  /** Of a new one: what somebody wrote, and not what its title proposes. */
  const [chosen, setChosen] = useState<string>();

  const { definition } = draft;
  // With a JSON that cannot be read, what is around it is the last version that could.
  const [readable, setReadable] = useState(definition ?? start.definition);
  if (definition !== undefined && definition !== readable) setReadable(definition);

  const blueprints = useQuery(sidebarBlueprintsQuery(apiClient)).data?.items;
  const taken = useMemo(
    () => new Set((blueprints ?? []).map(({ identifier }) => identifier)),
    [blueprints],
  );
  const isNew = props.identifier === undefined;
  const proposed = nameFrom(asText(valueAt(readable, ['title', 'en'])) ?? '', taken, 'blueprint');
  const identifier = props.identifier ?? chosen ?? proposed;
  const catalog = useMemo(
    () => catalogOf(blueprints ?? [], { identifier, definition: readable }, locale),
    [blueprints, identifier, readable, locale],
  );

  const baseText = useMemo(() => definitionToText(base.definition), [base]);
  const hasChanges = draft.text !== baseText;

  const focusFault = (): boolean => {
    const field = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    field?.focus();
    return field !== null && field !== undefined;
  };

  /** Opens what was not accepted and goes to its field. False when it has none. */
  const show = (sent: Definition, place: Place): boolean => {
    flushSync(() => {
      setRefusal({ sent, place });
      if (place.kind !== undefined && place.name !== undefined) {
        setTab(tabOf(place.kind));
        setOpen({ kind: place.kind, name: place.name });
      }
    });
    return focusFault();
  };

  /** What is in the form now, for a save that started before. */
  const latestText = useRef(draft.text);
  useEffect(() => {
    latestText.current = draft.text;
  }, [draft.text]);

  const mutation = useMutation({
    mutationFn: (sent: Sent) =>
      props.save(sent, () => {
        // The browser would ask about what is not saved, and it is kept.
        if (props.keep?.(latestText.current, sent.version) === true) {
          flushSync(() => {
            setIsLeaving(true);
          });
        }
      }),
    onSuccess: (saved, sent) => {
      setBase(saved);
      setIsReturned(false);
      // What was written while it was being saved stays.
      if (draft.definition === sent.definition) draft.start(saved.definition);
    },
    onError: (error, sent) => {
      const failure = toApiError(error);
      const isTaken = distinctErrorCode(error) === 'CATALOG_ALREADY_EXISTS';
      const pointer = isTaken
        ? '/identifier'
        : failure.kind === 'validation'
          ? failure.issues[0]?.path
          : undefined;
      const place = pointer === undefined ? undefined : placeOf(sent.definition, pointer);
      if (place === undefined) setUnplaced(pointer);
      else if (!show(sent.definition, place)) setUnplaced(pointer);
    },
    // They are still here.
    onSettled: () => {
      setIsLeaving(false);
    },
  });

  const forget = (): void => {
    setIsFaulty(false);
    if (mutation.isSuccess) mutation.reset();
  };
  const change = (next: Definition, group?: string): void => {
    forget();
    draft.change(next, group);
  };

  /** While it is as it was sent. */
  const refused =
    refusal !== undefined &&
    valueAt(refusal.sent, pathOf(refusal.place)) === valueAt(readable, pathOf(refusal.place))
      ? refusal.place
      : undefined;

  function send(sent: Sent): void {
    setAsked(undefined);
    setRefusal(undefined);
    setUnplaced(undefined);
    mutation.mutate(sent);
  }

  /** What is not finished is only in its panel, so it would be lost with it. */
  function leavePanel(leave: () => void): void {
    if (formRef.current?.querySelector('[role="tabpanel"] [data-fault]') == null) {
      leave();
      return;
    }
    setIsFaulty(true);
    focusFault();
  }

  async function submit(): Promise<void> {
    if (mutation.isPending || definition === undefined) {
      if (definition === undefined) {
        flushSync(() => {
          setTab('json');
        });
        focusFault();
      }
      return;
    }
    // Something that is written and is not in the definition is not left out in silence.
    if (formRef.current?.querySelector('[data-fault]') != null) {
      flushSync(() => {
        setIsFaulty(true);
      });
      focusFault();
      return;
    }
    const untitled = placeWithoutTitle(definition);
    if (untitled !== undefined) {
      setIsFaulty(true);
      show(definition, untitled);
      return;
    }
    const sent = { identifier, definition, version: base.version };
    const losses = isNew ? [] : lossesOf(base.definition, definition);
    if (losses.length === 0) {
      send(sent);
      return;
    }
    // What they confirm is what was asked, whatever they write in the meantime.
    setAsked({ sent, losses, scorecards: await props.findScorecards(losses) });
  }

  async function load(): Promise<void> {
    const saved = await props.loadSaved?.();
    if (saved === undefined) return;
    setBase(saved);
    draft.start(saved.definition);
    setOpen(undefined);
    setRefusal(undefined);
    setIsReturned(false);
    mutation.reset();
    saveRef.current?.focus();
  }

  const editingOf = (kind: Kind, name: string, item: Editing['item']): Editing => ({
    ...{ kind, name, item, catalog, definition: readable },
    failed: kind === 'calculations' ? props.failed?.[name] : undefined,
    refused: refused?.kind === kind && refused.name === name ? refused.field : undefined,
    set: (path, value, typed) => {
      change(
        setAt(readable, [...placeOfKind(kind), name, ...path], value),
        typed && [kind, name, ...path, typed].join(' '),
      );
    },
    replace: (next) => {
      change(setItem(readable, kind, name, next));
    },
  });

  /** The blueprint itself, as if it were an item. */
  const own: Editing = {
    ...{ kind: 'properties', name: '', item: readable, catalog, definition: readable },
    failed: undefined,
    refused: refused !== undefined && refused.kind === undefined ? refused.field : undefined,
    set: (path, value, typed) => {
      const next = setAt(readable, path, value);
      const description = asObject(next['description']);
      const isEmpty = description !== undefined && Object.keys(description).length === 0;
      change(
        isEmpty ? setAt(next, ['description'], undefined) : next,
        typed && [...path, typed].join(' '),
      );
    },
    replace: change,
  };

  const lists = (kinds: readonly Kind[]) => (
    <div className="flex flex-col gap-8">
      {kinds.map((kind) => (
        <ItemList
          key={kind}
          kind={kind}
          definition={readable}
          catalog={catalog}
          open={open}
          onOpen={(item) => {
            leavePanel(() => {
              setOpen(item);
            });
          }}
          onChange={change}
          panel={(name, item) => (
            <ItemPanel
              editing={editingOf(kind, name, item)}
              isNew={itemOf(base.definition, kind, name) === undefined}
              onRename={(to) => {
                change(renameItem(readable, kind, name, to), `rename ${kind}`);
                setOpen({ kind, name: to });
              }}
              onChange={change}
            />
          )}
        />
      ))}
    </div>
  );

  const isUnreadable = definition === undefined;
  const { fault } = draft;
  const faultText =
    fault === undefined
      ? undefined
      : fault.kind === 'whole'
        ? t('json.whole')
        : t('json.line', { line: fault.line });
  return (
    <div ref={formRef} className="flex flex-col gap-6">
      {isReturned && (
        <Alert role="status">
          <AlertDescription>{t('returned')}</AlertDescription>
        </Alert>
      )}
      <fieldset disabled={isUnreadable} className="flex min-w-0 flex-col gap-4">
        <TitleControls editing={own} />
        {isNew && (
          <IdentifierControl
            value={identifier}
            hint={t('identifier.hint')}
            taken={taken}
            error={own.refused?.[0] === 'identifier' ? t('identifier.taken') : undefined}
            onChange={(name) => {
              if (isGoodName(name)) setChosen(name);
              setRefusal(undefined);
              forget();
            }}
          />
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <TextControl
            editing={own}
            path={['description', 'en']}
            label={t('descriptionEn')}
            hint={t('optional')}
          />
          <TextControl
            editing={own}
            path={['description', 'es']}
            label={t('descriptionEs')}
            hint={t('optional')}
          />
        </div>
        <IconPicker
          value={asText(readable['icon'])}
          error={own.refused?.[0] === 'icon' ? t('fault.field') : undefined}
          onChange={(icon) => {
            own.set(['icon'], icon);
          }}
        />
      </fieldset>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          leavePanel(() => {
            setTab(value as Tab);
            if (value === 'permissions') setHasPermissions(true);
          });
        }}
      >
        <div className="max-w-full overflow-x-auto p-1">
          <TabsList aria-label={t('tab.label')}>
            {(['properties', 'relations', 'computed', 'status', 'json'] as const).map((value) => (
              <TabsTrigger key={value} value={value} disabled={isUnreadable && value !== 'json'}>
                {t(`tab.${value}`)}
              </TabsTrigger>
            ))}
            {permissions !== undefined && (
              <TabsTrigger value="permissions">{t('tab.permissions')}</TabsTrigger>
            )}
          </TabsList>
        </div>
        {(Object.keys(TABS) as (keyof typeof TABS)[]).map((value) => (
          <TabsContent key={value} value={value}>
            {lists(TABS[value])}
          </TabsContent>
        ))}
        <TabsContent value="json" className="flex flex-col gap-2">
          <FormField
            label={t('json.label')}
            hint={t(isUnreadable ? 'json.wait' : 'json.hint')}
            error={faultText}
            announceError
          >
            {(control) => (
              <YamlArea
                {...control}
                value={draft.text}
                errorLine={fault === undefined || fault.kind === 'whole' ? undefined : fault.line}
                onChange={(event) => {
                  forget();
                  draft.write(event.target.value);
                }}
              />
            )}
          </FormField>
        </TabsContent>
        {permissions !== undefined && hasPermissions && (
          <TabsContent
            value="permissions"
            forceMount
            className="data-[state=inactive]:hidden"
            hidden={tab !== 'permissions'}
          >
            {permissions.content(base.definition)}
          </TabsContent>
        )}
      </Tabs>
      {isFaulty && (
        <Alert variant="destructive">
          <AlertDescription>{t('fault.mine')}</AlertDescription>
        </Alert>
      )}
      {mutation.isError && !isFaulty && (
        <SaveFailure
          error={mutation.error}
          blueprint={identifier}
          catalog={catalog}
          unplaced={unplaced}
          onLoad={
            props.loadSaved === undefined
              ? undefined
              : () => {
                  void load();
                }
          }
        />
      )}
      <div
        className={cn(
          'flex flex-wrap items-center gap-3',
          // The permissions have a button of their own.
          tab === 'permissions' && 'border-t pt-6',
        )}
      >
        <Button
          ref={saveRef}
          type="button"
          disabled={mutation.isPending}
          onClick={() => {
            void submit();
          }}
        >
          {t(isNew ? 'create' : 'save')}
        </Button>
        <Button
          type="button"
          variant="outline"
          // Not `disabled`, so that it keeps the focus after the last one.
          aria-disabled={!draft.canUndo || undefined}
          className="aria-disabled:opacity-50"
          onClick={() => {
            forget();
            draft.undo();
          }}
        >
          {t('undo')}
        </Button>
        <p role="status" className="text-sm text-muted-foreground">
          {mutation.isSuccess && t('saved')}
        </p>
      </div>
      {asked !== undefined && (
        <ConfirmLosses
          asked={asked}
          before={base.definition}
          locale={locale}
          onConfirm={() => {
            send(asked.sent);
          }}
          onClose={() => {
            setAsked(undefined);
          }}
          fallbackFocus={saveRef}
        />
      )}
      <LeaveGuard
        hasChanges={hasChanges && !isLeaving}
        description={t('leave')}
        fallbackFocus={saveRef}
      />
    </div>
  );
}

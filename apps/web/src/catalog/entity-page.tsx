/**
 * The entity page, `/catalog/$blueprint/$entity` (design D13, D12, D16 and Q36, Q68,
 * Q84, Q85).
 *
 * The entity (`entities.get`) and its blueprint (`blueprints.get`, for the localized
 * title and, in the Details tab, the schema) are read once each; a tab switch reads
 * neither again. The header is a description list of identifier, blueprint (a link back
 * to the table, D13 having no breadcrumb), created and updated time and actor (the
 * localized type and the opaque id; a delegating `onBehalfOf` principal is not shown),
 * version and generation.
 *
 * The selected tab is the URL's `tab`; choosing one writes it there, and the route strips
 * the default `details` (Q68). After the fixed ones, each property that is a page and has a
 * value has its own (060 design D4), and the last one is the history (015 design D6). Only the selected tab's panel is rendered. The Details
 * panel is `EntityDetails` (Q86), the Related panel `EntityRelated` (Q87), the Scorecards
 * panel `EntityScorecards` (012 design D8) and the Runs panel `EntityRuns` (007 design D9). The
 * "Delete entity" button next to the title is `EntityDelete` (Q88).
 *
 * The blueprint's layout (`layouts.get`, 047 design D8) is for the Details panel only,
 * which waits for it so that the properties do not move. When it cannot be read, the panel
 * shows every property in the authored order.
 *
 * States, as the table's (Q84): a busy status while either of the first two calls is
 * pending; the not-found page for a `not_found` answer of either call, the same for another tenant's
 * entity; otherwise one alert whose localized text depends on the error kind only, never
 * on the server's message.
 */
import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { Suspense } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';
import { toApiError, type ApiError } from '../api/errors.js';
import { NotFoundPage } from '../app/not-found-page.js';
import { ENTITY_TABS, entitySearchSchema } from '../app/search-params.js';
import { isAdministrator } from '../app/session-gate.js';
import { useMe } from '../app/use-me.js';
import { EntityHistory } from '../audit/lazy-entity-history.js';
import { currentLocale, localizedText } from '../i18n/i18n.js';
import { formatDate } from '../lib/format.js';
import { IconText } from '../lib/icons/icon-text.js';
import { EntityScorecards } from '../scorecards/entity-scorecards.js';
import { EntityActions, EntityRuns } from '../workflows/lazy-workflows-pages.js';

import { useLayoutQuery } from './customization-queries.js';
import { EntityDelete } from './entity-delete.js';
import { EntityDetails } from './entity-details.js';
import { EntityRelated } from './entity-related.js';
import { Field } from './field.js';
import { PagePanel } from './page-panel.js';
import { pagesOf } from './property-pages.js';

type Entity = Awaited<ReturnType<ApiClient['entities']['get']>>;
type Actor = Entity['createdBy'];
/** The blueprint of the people of the organization. */
const USER_BLUEPRINT = '_user';

type EntityTab = (typeof ENTITY_TABS)[number];

type ErrorMessageKey =
  'entity.error.forbidden' | 'entity.error.server' | 'entity.error.rateLimited';

/** The localized text of a failure, by kind only; every other kind is the generic one. */
function errorMessageKey(error: ApiError): ErrorMessageKey {
  switch (error.kind) {
    case 'forbidden':
      return 'entity.error.forbidden';
    case 'rate_limited':
      return 'entity.error.rateLimited';
    default:
      return 'entity.error.server';
  }
}

const ACTOR_TYPE_KEYS = {
  user: 'entity.actorType.user',
  agent: 'entity.actorType.agent',
  integration: 'entity.actorType.integration',
  system: 'entity.actorType.system',
  workflow: 'entity.actorType.workflow',
} as const satisfies Record<Actor['type'], string>;

/** The history comes after the pages of the entity. */
const FIRST_TABS = ENTITY_TABS.filter((tab) => tab !== 'history');

const TAB_KEYS = {
  details: 'entity.tabs.details',
  related: 'entity.tabs.related',
  scorecards: 'entity.tabs.scorecards',
  runs: 'entity.tabs.runs',
  history: 'entity.tabs.history',
} as const satisfies Record<EntityTab, string>;

function ActorValue({ actor }: { readonly actor: Actor }): React.JSX.Element {
  const { t } = useTranslation('catalog');
  return (
    <>
      <span>{t(ACTOR_TYPE_KEYS[actor.type])}</span>{' '}
      <span className="font-mono text-xs">{actor.id}</span>
    </>
  );
}

function EntityPageContent(): React.JSX.Element | null {
  const { t, i18n } = useTranslation('catalog');
  const locale = currentLocale(i18n);
  const apiClient = useApiClient();
  const router = useRouter();
  // `unknown`: the hooks are typed `any` inside the tree that the router type comes from.
  const params: unknown = useParams({ strict: false });
  const rawSearch: unknown = useSearch({ strict: false });
  const { blueprint, entity } = params as { blueprint: string; entity: string };
  const { tab: asked } = entitySearchSchema.parse(rawSearch);

  const blueprintQuery = useQuery({
    queryKey: ['blueprints', 'get', { blueprint }],
    queryFn: () => apiClient.blueprints.get({ blueprint }),
  });
  const entityQuery = useQuery({
    queryKey: ['entities', 'get', { blueprint, entity }],
    queryFn: () => apiClient.entities.get({ blueprint, entity }),
  });
  const layoutQuery = useLayoutQuery(blueprint);
  const me = useMe();

  const errors = [blueprintQuery.error, entityQuery.error]
    .filter((error) => error !== null)
    .map((error) => toApiError(error));
  if (errors.some((error) => error.kind === 'not_found')) return <NotFoundPage />;
  // The shell clears the session and lands on sign-in (Q69).
  if (errors.some((error) => error.kind === 'unauthenticated')) return null;
  const failure = errors[0];
  if (failure !== undefined) {
    return (
      <div className="flex flex-col gap-4 p-4">
        <Alert variant="destructive">
          <AlertDescription>{t(errorMessageKey(failure))}</AlertDescription>
        </Alert>
      </div>
    );
  }

  const definition = blueprintQuery.data;
  const item = entityQuery.data;
  const loading = (
    <p role="status" aria-busy="true">
      {t('entity.loading')}
    </p>
  );
  if (definition === undefined || item === undefined) return <div className="p-4">{loading}</div>;
  // Another entity starts with the default state of its panel.
  const entityKey = JSON.stringify([blueprint, entity]);

  const pages = pagesOf(definition, item);
  // The identifier of a person is their email, so only an administrator has their history (015 D4).
  const hasHistory = blueprint !== USER_BLUEPRINT || (me !== undefined && isAdministrator(me));
  const tabs = [
    ...FIRST_TABS,
    ...pages.map((page) => page.tab),
    ...(hasHistory ? (['history'] as const) : []),
  ];
  // An address can name a page that is not there any more.
  const tab = tabs.find((one) => one === asked) ?? 'details';
  const onTabChange = (next: string): void => {
    const value = tabs.find((one) => one === next);
    if (value === undefined) return;
    void router.navigate({
      to: '/catalog/$blueprint/$entity',
      params: { blueprint, entity },
      search: { tab: value },
    });
  };

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="min-w-0 text-xl font-semibold">
          <IconText icon={item.icon ?? definition.icon}>{item.title}</IconText>
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <EntityActions blueprint={blueprint} entity={{ identifier: entity, title: item.title }} />
          <EntityDelete blueprint={blueprint} entity={entity} />
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-4 text-sm md:grid-cols-4">
        <Field label={t('entity.fields.identifier')}>
          <span className="font-mono">{item.identifier}</span>
        </Field>
        <Field label={t('entity.fields.blueprint')}>
          <Link
            to="/catalog/$blueprint"
            params={{ blueprint }}
            className="underline underline-offset-4"
          >
            {localizedText(definition.title, locale)}
          </Link>
        </Field>
        <Field label={t('entity.fields.createdAt')}>{formatDate(item.createdAt, locale)}</Field>
        <Field label={t('entity.fields.createdBy')}>
          <ActorValue actor={item.createdBy} />
        </Field>
        <Field label={t('entity.fields.updatedAt')}>{formatDate(item.updatedAt, locale)}</Field>
        <Field label={t('entity.fields.updatedBy')}>
          <ActorValue actor={item.updatedBy} />
        </Field>
        <Field label={t('entity.fields.version')}>{item.version}</Field>
        <Field label={t('entity.fields.generation')}>{item.generation}</Field>
      </dl>
      <Tabs value={tab} onValueChange={onTabChange}>
        <TabsList
          aria-label={t('entity.tabs.label')}
          // With many pages they go on more lines, and no title leaves the screen.
          className="max-w-full flex-wrap justify-start group-data-horizontal/tabs:h-auto"
        >
          {FIRST_TABS.map((value) => (
            <TabsTrigger key={value} value={value} className="h-6.5 flex-none">
              {t(TAB_KEYS[value])}
            </TabsTrigger>
          ))}
          {pages.map((page) => (
            <TabsTrigger key={page.tab} value={page.tab} className="h-6.5 flex-none">
              <span className="max-w-60 truncate">{localizedText(page.title, locale)}</span>
            </TabsTrigger>
          ))}
          {hasHistory && (
            <TabsTrigger value="history" className="h-6.5 flex-none">
              {t(TAB_KEYS.history)}
            </TabsTrigger>
          )}
        </TabsList>
        <TabsContent value="details">
          {layoutQuery.isPending ? (
            <div className="pt-4">{loading}</div>
          ) : (
            <EntityDetails
              key={entityKey}
              blueprint={definition}
              entity={item}
              layout={layoutQuery.data}
              locale={locale}
            />
          )}
        </TabsContent>
        <TabsContent value="related">
          <EntityRelated key={entityKey} blueprint={blueprint} entity={entity} />
        </TabsContent>
        <TabsContent value="scorecards">
          <EntityScorecards blueprint={blueprint} entity={entity} />
        </TabsContent>
        <TabsContent value="runs">
          <EntityRuns />
        </TabsContent>
        {pages.map((page) => (
          <TabsContent key={page.tab} value={page.tab} className="pt-4">
            <PagePanel page={page} locale={locale} />
          </TabsContent>
        ))}
        {hasHistory && (
          <TabsContent value="history" className="pt-4">
            <EntityHistory key={entityKey} blueprint={blueprint} entity={entity} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}

/** The `entity` page. The `catalog` namespace loads on demand, inside its own boundary. */
export function EntityPage(): React.JSX.Element {
  return (
    <Suspense fallback={null}>
      <EntityPageContent />
    </Suspense>
  );
}

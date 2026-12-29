/**
 * The catalog table page, `/catalog/$blueprint` (design D13, D12, D16 and Q36, Q83; 047
 * design D8).
 *
 * The blueprint is read once (`blueprints.get`) and its entities page by page
 * (`entities.list`, or `entities.query` with a filter), always with an explicit `sort`,
 * `order` and `pageSize`, and with a `cursor` only past the first page. The URL holds these
 * values only when the user chose them, also when they equal a default (047 D8, which amends
 * Q68), and the `view`. The filter that the user chose is after the `#`, which no server
 * receives (005 D7).
 *
 * What the URL does not say comes from the active view, else from the blueprint's layout,
 * else from the defaults (`resolve-columns.ts`). So the entities are asked for once, when
 * the layout and the view of the URL are known. When the layout or the views cannot be
 * read, the page works without them and says so.
 *
 * The columns of the scorecards (012 design D8) arrive after the rest, and the levels after the
 * rows: neither holds anything up.
 *
 * Paging keeps the cursors already visited in memory, in order: "Next" keeps the
 * current page's place and follows the cursor the API returned, "Previous" goes back to
 * the cursor before the current one (none for the first page). A view, sort, order,
 * page-size, filter or blueprint change starts over on the first page with nothing kept. A
 * cursor in the URL that this page did not reach itself (a reload, or a pasted URL) is never
 * sent: the page restarts from the first page of the same sort and drops it from the URL
 * (D13).
 *
 * Only identifier, title and updated, the API's sort keys (D6), are sortable. A newly
 * chosen column sorts ascending; the sorted one toggles its order.
 *
 * States (D13, Q84): a busy status while either call is pending; the empty text for a
 * page with no items, which is also how a denied list answers; the not-found page for a
 * `not_found` answer of either call; otherwise one alert whose localized text depends on
 * the error kind only, never on the server's message. A cursor the server refuses
 * (`validation` on `/cursor`, D6) restarts from the first page, with no message. A filter that
 * cannot be used takes the place of the rows only, so it can be edited or removed; the
 * unfiltered rows are never shown for it (005 D7).
 */
import { hashKey, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { ArrowDownIcon, ArrowUpIcon, ArrowUpDownIcon } from 'lucide-react';
import { Suspense, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TooltipProvider } from '@/components/ui/tooltip';

import { useApiClient } from '../api/api-client-context.js';
import { toApiError, type ApiError } from '../api/errors.js';
import { NotFoundPage } from '../app/not-found-page.js';
import {
  PAGE_SIZES,
  type SortField,
  type SortOrder,
  type TableSearch,
} from '../app/search-params.js';
import { isAdministrator } from '../app/session-gate.js';
import { useMe } from '../app/use-me.js';
import { currentLocale, localizedText, type Locale } from '../i18n/i18n.js';
import { formatDate } from '../lib/format.js';
import { IconText, PropertyLabel } from '../lib/icons/icon-text.js';
import { blueprintScorecardsQuery, type ScorecardItem } from '../scorecards/scorecard-queries.js';
import { CreateActions } from '../workflows/lazy-workflows-pages.js';

import { PropertyCell } from './cells.js';
import {
  columnsFor,
  isAddressableIdentifier,
  SCORECARD_PREFIX,
  type CatalogColumn,
  type PropertyDefinition,
} from './columns.js';
import { useLayoutQuery, useViewsQuery } from './customization-queries.js';
import { FilterMenu } from './filter-menu.js';
import { shownComputed } from './computed-properties.js';
import { ComputedValueText, useComputedValues, type ComputedValues } from './computed-value.js';
import { LevelCell, useTableLevels, type TableLevels } from './level-cell.js';
import { isCursorRefusal } from './paging.js';
import { PageLink } from './page-link.js';
import { pageOf } from './property-pages.js';
import { resolvePaging, type ResolvedPaging } from './resolve-columns.js';
import { useEntityPage, type Entity } from './table-entities.js';
import { FilterRefused, filterRefusalOf, TableFailure } from './table-errors.js';
import { TableToolbar } from './table-toolbar.js';
import { useTableUrl } from './table-url.js';
import { useTableDraft } from './use-table-draft.js';
import { useTableFilter } from './use-table-filter.js';

/** The cursors visited from the first page of one sort, in order (none for page 1). */
interface CursorTrail {
  readonly key: string;
  readonly cursors: readonly string[];
}

/** The fixed columns that are the API's sort keys (D6). */
const SORTABLE: Readonly<Partial<Record<CatalogColumn['kind'], SortField>>> = {
  identifier: 'identifier',
  title: 'title',
  updatedAt: 'updatedAt',
};

const ARIA_SORT = { asc: 'ascending', desc: 'descending' } as const;

/** A row spanning every column, for the loading status or the empty text. */
function FullWidthRow(props: {
  readonly columns: number;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <TableRow>
      <TableCell colSpan={props.columns} className="text-center text-muted-foreground">
        {props.children}
      </TableCell>
    </TableRow>
  );
}

function LoadingStatus(): React.JSX.Element {
  const { t } = useTranslation('catalog');
  return (
    <p role="status" aria-busy="true">
      {t('table.loading')}
    </p>
  );
}

/** The paging inputs that, when they change, start over on page 1. */
function pagingKey(view: string | undefined, paging: ResolvedPaging): string {
  return hashKey([view, paging]);
}

/** Whether a read has an answer or has failed, retries included. */
function isSettled(query: UseQueryResult): boolean {
  return query.data !== undefined || query.isFetchedAfterMount;
}

function hasFailed(query: UseQueryResult): boolean {
  return query.data === undefined && query.isFetchedAfterMount;
}

/** A relation value (target identifiers) rendered as a string, or an array of them. */
function relationSchema(column: Extract<CatalogColumn, { kind: 'relation' }>): PropertyDefinition {
  const { title, many } = column.definition;
  return many ? { type: 'array', title, items: { type: 'string' } } : { type: 'string', title };
}

function SortIcon({ order }: { readonly order: SortOrder | undefined }): React.JSX.Element {
  if (order === undefined) return <ArrowUpDownIcon aria-hidden="true" />;
  return order === 'asc' ? (
    <ArrowUpIcon aria-hidden="true" />
  ) : (
    <ArrowDownIcon aria-hidden="true" />
  );
}

function ColumnHeader(props: {
  readonly column: CatalogColumn;
  readonly paging: ResolvedPaging;
  readonly onSort: (field: SortField) => void;
}): React.JSX.Element {
  const { column, paging, onSort } = props;
  const field = SORTABLE[column.kind];
  if (field === undefined) {
    const icon =
      column.kind === 'property' || column.kind === 'computed' ? column.definition.icon : undefined;
    return (
      <TableHead>
        <PropertyLabel icon={icon}>{column.header}</PropertyLabel>
      </TableHead>
    );
  }
  const sorted = paging.sort === field;
  return (
    <TableHead aria-sort={sorted ? ARIA_SORT[paging.order] : undefined}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        // The padding and the border go outside, so the text is in line with the cells.
        className="-ml-1.75 px-1.5 text-sm"
        onClick={() => {
          onSort(field);
        }}
      >
        {column.header}
        <SortIcon order={sorted ? paging.order : undefined} />
      </Button>
    </TableHead>
  );
}

function IdentifierCell(props: {
  readonly blueprint: string;
  readonly identifier: string;
}): React.JSX.Element {
  const { t } = useTranslation('catalog');
  const { blueprint, identifier } = props;
  if (!isAddressableIdentifier(identifier)) {
    return (
      <span className="flex flex-col">
        <span>{identifier}</span>
        <span className="text-xs text-muted-foreground">{t('table.notAddressable')}</span>
      </span>
    );
  }
  return (
    <Link
      to="/catalog/$blueprint/$entity"
      params={{ blueprint, entity: identifier }}
      className="underline-offset-4 hover:underline"
    >
      {identifier}
    </Link>
  );
}

function EntityCell(props: {
  readonly column: CatalogColumn;
  readonly entity: Entity;
  /** The blueprint's icon, for an entity with none of its own. */
  readonly fallbackIcon: string | undefined;
  readonly locale: Locale;
  readonly scorecards: readonly ScorecardItem[] | undefined;
  readonly levels: TableLevels;
  readonly computed: ComputedValues;
}): React.JSX.Element {
  const { column, entity, fallbackIcon, locale, scorecards, levels, computed } = props;
  switch (column.kind) {
    case 'identifier':
      return <IdentifierCell blueprint={entity.blueprint} identifier={entity.identifier} />;
    case 'title':
      return <IconText icon={entity.icon ?? fallbackIcon}>{entity.title}</IconText>;
    case 'property': {
      const value = entity.spec.properties[column.key];
      const page = isAddressableIdentifier(entity.identifier)
        ? pageOf(column.key, column.definition, value)
        : undefined;
      if (page === undefined) {
        return <PropertyCell value={value} schema={column.definition} locale={locale} />;
      }
      return (
        <PageLink
          page={page}
          blueprint={entity.blueprint}
          entity={entity.identifier}
          locale={locale}
        />
      );
    }
    case 'relation':
      return (
        <PropertyCell
          value={entity.spec.relations[column.key]}
          schema={relationSchema(column)}
          locale={locale}
        />
      );
    case 'computed':
      return (
        <ComputedValueText
          found={computed(entity.identifier, column.key)}
          schema={column.definition}
          locale={locale}
        />
      );
    case 'updatedAt':
      return <>{formatDate(entity.updatedAt, locale)}</>;
    case 'scorecard':
      return (
        <LevelCell
          entity={entity.identifier}
          scorecard={scorecards?.find(({ identifier }) => identifier === column.key)}
          levels={levels}
        />
      );
  }
}

/** The page of one blueprint. It is mounted again for another one, with nothing kept. */
function BlueprintTable({ blueprint }: { readonly blueprint: string }): React.JSX.Element | null {
  const { t, i18n } = useTranslation('catalog');
  const locale = currentLocale(i18n);
  const apiClient = useApiClient();
  const me = useMe();
  // Those of Tayzu cannot be changed.
  const canEdit = me !== undefined && isAdministrator(me) && !blueprint.startsWith('_');
  const url = useTableUrl(blueprint);
  const { search, go } = url;
  const { view: viewParam, sort: chosenSort, order: chosenOrder, pageSize: chosenSize } = search;

  const blueprintQuery = useQuery({
    queryKey: ['blueprints', 'get', { blueprint }],
    queryFn: () => apiClient.blueprints.get({ blueprint }),
  });
  const scorecardsQuery = useQuery(blueprintScorecardsQuery(apiClient, blueprint));
  const scorecards = scorecardsQuery.data?.items;
  const layoutQuery = useLayoutQuery(blueprint);
  const viewsQuery = useViewsQuery(blueprint);
  const views = viewsQuery.data?.items ?? [];
  const storedView = viewParam === undefined ? undefined : views.find(({ id }) => id === viewParam);
  // A view that is not in an older list may be in the one being read.
  const isViewKnown =
    viewParam === undefined || storedView !== undefined || viewsQuery.isFetchedAfterMount;
  const isReady = isSettled(layoutQuery) && isViewKnown;

  const chosen = { ...search, filter: url.filter };
  const draft = useTableDraft({
    blueprint: blueprintQuery.data,
    scorecards: scorecards?.map(({ identifier }) => identifier),
    stored: { layout: layoutQuery.data, view: storedView },
    isReading: !isReady || layoutQuery.isFetching || viewsQuery.isFetching,
    viewParam,
    search: chosen,
  });
  const paging = resolvePaging({ ...draft.base, search: chosen });
  const { sort, order, pageSize, filter } = paging;
  /** With nothing chosen in the URL. */
  const stored = resolvePaging({ ...draft.base, search: {} });
  const tableFilter = useTableFilter(stored.filter, go);

  const key = pagingKey(viewParam, paging);
  const [trail, setTrail] = useState<CursorTrail>({ key, cursors: [] });
  // Another view or sort starts with nothing visited.
  const visited = trail.key === key ? trail.cursors : [];
  const cursor =
    search.cursor !== undefined && visited.includes(search.cursor) ? search.cursor : undefined;
  const staleCursor = search.cursor !== undefined && cursor === undefined;
  const position = cursor === undefined ? -1 : visited.indexOf(cursor);

  // D13: a cursor this page did not reach is never sent; the URL drops it.
  useEffect(() => {
    if (staleCursor) void go({}, { replace: true });
  }, [staleCursor, go]);

  const page = useEntityPage({ blueprint, paging, cursor, enabled: isReady });
  const levels = useTableLevels({
    blueprint,
    entities: page.data?.items.map(({ identifier }) => identifier),
    enabled:
      scorecards !== undefined &&
      draft.table?.columns.some(({ id, hidden }) => !hidden && id.startsWith(SCORECARD_PREFIX)) ===
        true,
  });

  const computed = useComputedValues({
    blueprint,
    entities: page.data?.items.map(({ identifier }) => identifier),
    properties: shownComputed(draft.table?.columns ?? []),
  });

  const blueprintError =
    blueprintQuery.error === null ? undefined : toApiError(blueprintQuery.error);
  const pageError = page.error === null ? undefined : toApiError(page.error);

  // D6: a refused cursor forgets the visited ones, so this page renders again at once on
  // the first page (state set while rendering, as React allows), and the effect above
  // drops the cursor from the URL.
  if (cursor !== undefined && isCursorRefusal(pageError)) {
    setTrail({ key, cursors: [] });
    return null;
  }

  // The rest of the page works with a filter that does not.
  const refusal = filterRefusalOf(filter, page.error);
  const errors = [blueprintError, refusal === undefined ? pageError : undefined].filter(
    (error): error is ApiError => error !== undefined,
  );
  if (errors.some((error) => error.kind === 'not_found')) return <NotFoundPage />;
  // The shell clears the session and lands on sign-in (Q69).
  if (errors.some((error) => error.kind === 'unauthenticated')) return null;
  const failure = errors[0];
  if (failure !== undefined) return <TableFailure error={failure} />;

  const definition = blueprintQuery.data;
  const { table } = draft;
  if (definition === undefined || table === undefined || !isReady) {
    return (
      <div className="p-4">
        <LoadingStatus />
      </div>
    );
  }

  const title = localizedText(definition.title, locale);
  const allColumns = columnsFor(definition, locale, (text) => t(text), scorecards);
  const columnsById = new Map(allColumns.map((column) => [column.id as string, column]));
  const columns = table.columns.flatMap(({ id, hidden }) => {
    const column = hidden ? undefined : columnsById.get(id);
    return column === undefined ? [] : [column];
  });
  const notices = [
    hasFailed(layoutQuery) && t('table.notice.layoutUnavailable'),
    hasFailed(viewsQuery) && t('table.notice.viewsUnavailable'),
    hasFailed(scorecardsQuery) && t('table.notice.scorecardsUnavailable'),
    // With no list, nobody knows whether the view exists.
    viewParam !== undefined &&
      draft.base.view === undefined &&
      viewsQuery.data !== undefined &&
      t('table.notice.viewNotFound'),
  ].filter((notice) => notice !== false);
  const items = page.data?.items;
  const nextCursor = page.data?.cursor;

  const onSort = (field: SortField): void => {
    const nextOrder: SortOrder = field === sort && order === 'asc' ? 'desc' : 'asc';
    void go({ sort: field, order: nextOrder });
  };

  const onNext = (): void => {
    if (nextCursor === undefined) return;
    // Recorded before navigating, so the new URL's cursor is known when it renders.
    setTrail({ key, cursors: [...visited.slice(0, position + 1), nextCursor] });
    void go({ cursor: nextCursor });
  };

  const onPrevious = (): void => {
    if (cursor === undefined) return;
    void go({ cursor: position > 0 ? visited[position - 1] : undefined });
  };

  /** The page size and the filter are changes of a view only: a layout has neither. */
  const onDropChoices = (): void => {
    const isView = draft.base.view !== undefined;
    const keptSize = isView ? undefined : chosenSize;
    const hasSort = chosenSort !== undefined || chosenOrder !== undefined;
    const hasFilter = isView && url.filter.state !== 'absent';
    if (!hasSort && !hasFilter && chosenSize === keptSize) return;
    void go({ sort: undefined, order: undefined, pageSize: keptSize }, isView ? { hash: '' } : {});
  };

  return (
    <div className="flex min-w-0 flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{title}</h1>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit && (
            <Button asChild variant="outline">
              <Link to="/settings/blueprints/$blueprint" params={{ blueprint }}>
                {t('table.editBlueprint')}
              </Link>
            </Button>
          )}
          <CreateActions blueprint={blueprint} />
        </div>
      </div>
      <TableToolbar
        blueprint={blueprint}
        columns={allColumns}
        table={table}
        draft={draft}
        views={views}
        notices={notices}
        filterMenu={
          <FilterMenu
            open={tableFilter.isOpen}
            onOpenChange={tableFilter.setOpen}
            triggerRef={tableFilter.triggerRef}
            blueprint={definition}
            scorecards={scorecards}
            isLoading={!isSettled(scorecardsQuery)}
            filter={filter?.state === 'filter' ? filter.filter : undefined}
            refuse={tableFilter.refuse}
            onApply={tableFilter.apply}
          />
        }
        onOpenView={(id) =>
          go({ view: id, sort: undefined, order: undefined, pageSize: undefined }, { hash: '' })
        }
        onDropChoices={onDropChoices}
        onReload={() =>
          draft.base.view === undefined
            ? layoutQuery.refetch({ throwOnError: true })
            : viewsQuery.refetch({ throwOnError: true })
        }
      />
      {refusal === undefined ? (
        <>
          <Table>
            <TableCaption className="sr-only">{title}</TableCaption>
            <TableHeader>
              <TableRow>
                {columns.map((column) => (
                  <ColumnHeader key={column.id} column={column} paging={paging} onSort={onSort} />
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {items === undefined && (
                <FullWidthRow columns={columns.length}>
                  <LoadingStatus />
                </FullWidthRow>
              )}
              {items?.length === 0 && (
                <FullWidthRow columns={columns.length}>
                  {t(filter === undefined ? 'table.empty' : 'table.filter.empty')}
                </FullWidthRow>
              )}
              {items?.map((entity) => (
                <TableRow key={entity.identifier}>
                  {columns.map((column) => (
                    <TableCell key={column.id}>
                      <EntityCell
                        column={column}
                        entity={entity}
                        fallbackIcon={definition.icon}
                        locale={locale}
                        scorecards={scorecards}
                        levels={levels}
                        computed={computed}
                      />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex items-center gap-2">
            <PageSizeSelect
              value={pageSize}
              storedSize={stored.pageSize}
              onChange={(size) => {
                void go({ pageSize: size });
              }}
            />
            <div className="ml-auto flex gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={cursor === undefined}
                onClick={onPrevious}
              >
                {t('table.pagination.previous')}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={nextCursor === undefined}
                onClick={onNext}
              >
                {t('table.pagination.next')}
              </Button>
            </div>
          </div>
        </>
      ) : (
        <FilterRefused
          refusal={refusal}
          filter={filter}
          blueprint={definition}
          scorecards={scorecards}
          isRetrying={page.isFetching}
          onRetry={() => {
            void page.refetch();
          }}
          onEdit={() => {
            tableFilter.setOpen(true);
          }}
          onDrop={tableFilter.drop}
        />
      )}
    </div>
  );
}

/** The page sizes of the app, and the active view's when it has another one. */
function PageSizeSelect(props: {
  readonly value: number;
  /** The size with none in the URL. */
  readonly storedSize: number;
  /** `undefined` for a size that only the view can give. */
  readonly onChange: (size: TableSearch['pageSize']) => void;
}): React.JSX.Element {
  const { t } = useTranslation('catalog');
  const id = useId();
  const sizes = [...new Set<number>([...PAGE_SIZES, props.storedSize])].sort((a, b) => a - b);
  return (
    <div className="flex items-center gap-2 text-sm">
      <label htmlFor={id}>{t('table.pageSize.label')}</label>
      <select
        id={id}
        value={String(props.value)}
        onChange={(event) => {
          props.onChange(PAGE_SIZES.find((size) => String(size) === event.target.value));
        }}
        className="h-8 rounded-lg border border-input bg-background px-2"
      >
        {sizes.map((size) => (
          <option key={size} value={String(size)}>
            {size}
          </option>
        ))}
      </select>
    </div>
  );
}

function CatalogTableContent(): React.JSX.Element {
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const params: unknown = useParams({ strict: false });
  const { blueprint } = params as { blueprint: string };
  return <BlueprintTable key={blueprint} blueprint={blueprint} />;
}

/** The `catalogTable` page. The `catalog` namespace loads on demand, inside its own boundary. */
export function CatalogTablePage(): React.JSX.Element {
  return (
    <TooltipProvider>
      <Suspense fallback={null}>
        <CatalogTableContent />
      </Suspense>
    </TooltipProvider>
  );
}

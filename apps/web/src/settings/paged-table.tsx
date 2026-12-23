/** A table of one page of entities, with its states and its "Previous" and "Next". */
import type { ReactNode } from 'react';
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

import type { Entity } from '../catalog/table-entities.js';

import type { PagedEntities } from './team-queries.js';

export function PagedTable(props: {
  readonly name: string;
  readonly columns: readonly ReactNode[];
  readonly page: PagedEntities;
  readonly loading: string;
  readonly empty: string;
  /** The `TableRow` of an entity, with a cell for each column. */
  readonly children: (entity: Entity) => ReactNode;
}): React.JSX.Element {
  const { page, columns } = props;
  const { t } = useTranslation('common');
  const note =
    page.items === undefined ? (
      <p role="status" aria-busy="true">
        {props.loading}
      </p>
    ) : page.items.length === 0 ? (
      props.empty
    ) : undefined;
  return (
    <div className="flex flex-col gap-4">
      <Table>
        <TableCaption className="sr-only">{props.name}</TableCaption>
        <TableHeader>
          <TableRow>
            {columns.map((column, index) => (
              <TableHead key={index}>{column}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {note !== undefined && (
            <TableRow>
              <TableCell colSpan={columns.length} className="text-center text-muted-foreground">
                {note}
              </TableCell>
            </TableRow>
          )}
          {page.items?.map(props.children)}
        </TableBody>
      </Table>
      {(page.goBack !== undefined || page.goNext !== undefined) && (
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={page.goBack === undefined}
            onClick={page.goBack}
          >
            {t('teams.pagination.previous')}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={page.goNext === undefined}
            onClick={page.goNext}
          >
            {t('teams.pagination.next')}
          </Button>
        </div>
      )}
    </div>
  );
}

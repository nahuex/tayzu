/** `/settings/blueprints` (061 design D1): every blueprint, and "New blueprint". */
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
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

import { useApiClient } from '../api/api-client-context.js';
import { sidebarBlueprintsQuery, systemLast } from '../app/blueprint-sidebar.js';
import { currentLocale, localizedText } from '../i18n/i18n.js';
import { IconText } from '../lib/icons/icon-text.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { isSystem } from './catalog.js';

export function BlueprintsPage(): React.JSX.Element {
  const { t, i18n } = useTranslation('blueprints');
  const locale = currentLocale(i18n);
  const query = useQuery(sidebarBlueprintsQuery(useApiClient()));
  const items = query.data?.items;
  return (
    <div className="flex w-full max-w-4xl flex-col gap-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('description')}</p>
        </div>
        <Button asChild>
          <Link to="/new-blueprint">{t('new')}</Link>
        </Button>
      </div>
      {query.isError && (
        <FailureAlert
          texts="blueprints"
          messageKey={failureKey(query.error, { server: 'loadError' })}
        />
      )}
      {query.isPending && (
        <p role="status" aria-busy="true">
          {t('loading')}
        </p>
      )}
      {items?.length === 0 && <p>{t('list.empty')}</p>}
      {items !== undefined && items.length > 0 && (
        <Table>
          <TableCaption className="sr-only">{t('title')}</TableCaption>
          <TableHeader>
            <TableRow>
              {(['blueprint', 'identifier', 'properties', 'relations'] as const).map((column) => (
                <TableHead key={column}>{t(`list.${column}`)}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {systemLast(items).map(({ identifier, title, icon, schema, relations }) => {
              const text = <IconText icon={icon}>{localizedText(title, locale)}</IconText>;
              return (
                <TableRow key={identifier}>
                  <TableCell className="wrap-anywhere whitespace-normal">
                    {isSystem(identifier) ? (
                      <>
                        {text}
                        <p className="text-xs text-muted-foreground">{t('list.system')}</p>
                      </>
                    ) : (
                      <Link
                        to="/settings/blueprints/$blueprint"
                        params={{ blueprint: identifier }}
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {text}
                      </Link>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs wrap-anywhere whitespace-normal">
                    {identifier}
                  </TableCell>
                  <TableCell>{Object.keys(schema.properties).length}</TableCell>
                  <TableCell>{Object.keys(relations).length}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

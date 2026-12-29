/** Why a definition was not saved, or a blueprint not deleted (061 design D4 and D8). */
import { Link } from '@tanstack/react-router';
import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

import {
  computedUsers,
  distinctErrorCode,
  incompatibleEntities,
  type Incompatible,
} from '../api/errors.js';
import { isAddressableIdentifier } from '../catalog/columns.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { itemTitle, titleOf, type Catalog } from './catalog.js';

const LINK = 'underline underline-offset-4 wrap-anywhere';

function Named(props: {
  readonly text: string;
  readonly label: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  const labelId = useId();
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-col gap-2">
        <p>{props.text}</p>
        <p id={labelId} className="sr-only">
          {props.label}
        </p>
        <ul aria-labelledby={labelId} className="list-disc pl-5">
          {props.children}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

/** The names of the fields, from paths such as `/spec/properties/tier`. */
function fieldsIn(paths: readonly string[], blueprint: string, catalog: Catalog): string {
  const definition = catalog.all.get(blueprint) ?? {};
  const names = paths.map((path) => {
    const [, part, list, name] = path.split('/');
    if (name === undefined) return path;
    const kind = list === 'relations' ? 'relations' : part === 'status' ? 'status' : 'properties';
    return itemTitle(definition, kind, name, catalog.locale);
  });
  return [...new Set(names)].join(', ');
}

function IncompatibleList(props: {
  readonly blueprint: string;
  readonly catalog: Catalog;
  readonly incompatible: Incompatible;
}): React.JSX.Element {
  const { blueprint, incompatible } = props;
  const { t } = useTranslation('blueprints');
  const { entities, notVisible } = incompatible;
  return (
    <Named text={t('incompatible.text')} label={t('incompatible.label')}>
      {entities.map(({ identifier, paths }) => (
        <li key={identifier}>
          {isAddressableIdentifier(identifier) ? (
            // In another tab, so that the draft stays here.
            <Link
              to="/catalog/$blueprint/$entity"
              params={{ blueprint, entity: identifier }}
              target="_blank"
              className={LINK}
            >
              {t('incompatible.entity', { entity: identifier })}
            </Link>
          ) : (
            identifier
          )}
          {paths.length > 0 && `: ${fieldsIn(paths, blueprint, props.catalog)}`}
        </li>
      ))}
      {notVisible > 0 && <li>{t('incompatible.hidden', { count: notVisible })}</li>}
    </Named>
  );
}

export function ComputedUsers(props: {
  readonly users: ReturnType<typeof computedUsers>;
  readonly text: string;
  readonly catalog: Catalog;
}): React.JSX.Element {
  const { users, catalog } = props;
  const { t } = useTranslation('blueprints');
  return (
    <Named text={props.text} label={t('used.label')}>
      {users.map(({ blueprint, property }) => {
        const definition = catalog.all.get(blueprint) ?? {};
        const title = (['mirrors', 'calculations', 'aggregations'] as const)
          .map((kind) => itemTitle(definition, kind, property, catalog.locale))
          .find((text) => text !== property);
        return (
          <li key={`${blueprint} ${property}`}>
            <Link
              to="/settings/blueprints/$blueprint"
              params={{ blueprint }}
              target="_blank"
              className={LINK}
            >
              {t('used.one', {
                property: title ?? property,
                blueprint: titleOf(catalog, blueprint),
              })}
            </Link>
          </li>
        );
      })}
    </Named>
  );
}

export function SaveFailure(props: {
  readonly error: unknown;
  readonly blueprint: string;
  readonly catalog: Catalog;
  /** What the server does not accept, when no field says it. */
  readonly unplaced: string | undefined;
  readonly onLoad: (() => void) | undefined;
}): React.JSX.Element | null {
  const { error, catalog, unplaced } = props;
  const { t } = useTranslation('blueprints');
  const incompatible = incompatibleEntities(error);
  if (incompatible !== undefined) {
    return (
      <IncompatibleList blueprint={props.blueprint} catalog={catalog} incompatible={incompatible} />
    );
  }
  const users = computedUsers(error);
  if (users.length > 0) {
    return <ComputedUsers users={users} text={t('used.text')} catalog={catalog} />;
  }
  const code = distinctErrorCode(error);
  const validation =
    unplaced === undefined ? 'fault.server' : unplaced === '' ? 'fault.whole' : 'fault.part';
  return (
    <FailureAlert
      texts="blueprints"
      messageKey={failureKey(error, {
        server: 'error.save',
        limit: 'error.limit',
        conflict: 'error.conflict',
        validation,
        codes: { CATALOG_ALREADY_EXISTS: 'fault.server' },
      })}
      values={{ path: unplaced ?? '' }}
    >
      {code === 'CATALOG_VERSION_CONFLICT' && props.onLoad !== undefined && (
        <Button type="button" variant="outline" size="sm" onClick={props.onLoad}>
          {t('error.load')}
        </Button>
      )}
    </FailureAlert>
  );
}

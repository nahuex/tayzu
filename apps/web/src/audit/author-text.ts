/** Who did it. The server gives a name only to people, and never an email (015 design D4). */
import { useTranslation } from 'react-i18next';

import type { AuditAuthor, AuditRecord } from './audit-queries.js';

export function useAuthorName(): (author: AuditAuthor) => string {
  const { t } = useTranslation('catalog');
  return ({ type, id, name }) =>
    type === 'user' && name !== null ? name : t(`history.author.${type}`, { name: name ?? id });
}

/** The person of a record: who did it, or on behalf of whom. */
export const personOf = ({ actor, onBehalfOf }: AuditRecord): AuditAuthor | undefined =>
  [actor, onBehalfOf].find((author) => author?.type === 'user');

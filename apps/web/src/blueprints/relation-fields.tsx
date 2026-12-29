/** The fields of a relation (061 design D3). */
import { useTranslation } from 'react-i18next';

import { asText } from '../workflow-graph/json.js';
import { Flag } from '../workflow-graph/step-field.js';

import { type Catalog, isSystem, type Option, titleOf } from './catalog.js';
import { type Editing, isRefusedAt } from './editing.js';
import { Choice } from './fields.js';

/** The blueprints by their titles, with the ones of Tayzu at the end. */
export function useTargets(catalog: Catalog, withSystem: boolean): readonly Option[] {
  const { t } = useTranslation('blueprints');
  return [...catalog.all.keys()]
    .filter((identifier) => withSystem || !isSystem(identifier))
    .sort((a, b) => Number(isSystem(a)) - Number(isSystem(b)))
    .map((value) => {
      const title = titleOf(catalog, value);
      return { value, text: value === catalog.own ? t('relation.this', { title }) : title };
    });
}

export function RelationFields({ editing }: { readonly editing: Editing }): React.JSX.Element {
  const { t } = useTranslation('blueprints');
  const targets = useTargets(editing.catalog, true);
  return (
    <>
      <Choice
        label={t('relation.target')}
        value={asText(editing.item['target']) ?? ''}
        options={targets}
        nameOf={(name) => t('relation.gone', { name })}
        error={isRefusedAt(editing, ['target']) ? t('fault.field') : undefined}
        onChange={(target) => {
          editing.set(['target'], target);
        }}
      />
      <Flag
        label={t('relation.many')}
        isChecked={editing.item['many'] === true}
        error={isRefusedAt(editing, ['many']) ? t('fault.field') : undefined}
        isReadOnly={false}
        onChange={(many) => {
          // The API has no list that must have something.
          editing.replace({ ...editing.item, many, ...(many && { required: false }) });
        }}
      />
    </>
  );
}

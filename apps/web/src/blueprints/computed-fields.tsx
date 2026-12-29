/** The fields of a mirror and of a calculation (061 design D3). */
import { useTranslation } from 'react-i18next';

import { asText } from '../workflow-graph/json.js';

import { type Editing, isRefusedAt } from './editing.js';
import { Fields, TextControl } from './fields.js';
import { PathFields } from './path-fields.js';
import { TypeControl } from './property-fields.js';
import { CALCULATION_ITEM_TYPES, CALCULATION_TYPES, typeOf } from './property-types.js';

export function MirrorFields({ editing }: { readonly editing: Editing }): React.JSX.Element {
  const { t } = useTranslation('blueprints');
  // Relations, and what is shown at the end. While nothing is, it ends with a dot.
  const steps = (asText(editing.item['path']) ?? '').split('.');
  const end = steps.pop() ?? '';
  return (
    <Fields title={t('path.title')} hint={t('path.hint')}>
      <PathFields
        catalog={editing.catalog}
        start={editing.catalog.own}
        steps={steps}
        end={end}
        isRefused={isRefusedAt(editing, ['path'])}
        onChange={(nextSteps, nextEnd) => {
          editing.set(['path'], [...nextSteps, nextEnd].join('.'));
        }}
      />
    </Fields>
  );
}

export function CalculationFields({ editing }: { readonly editing: Editing }): React.JSX.Element {
  const { t } = useTranslation('blueprints');
  return (
    <>
      <TypeControl editing={editing} path={[]} label={t('type.label')} types={CALCULATION_TYPES} />
      {typeOf(editing.item) === 'list' && (
        <TypeControl
          editing={editing}
          path={['items']}
          label={t('item.type')}
          types={CALCULATION_ITEM_TYPES}
        />
      )}
      <TextControl
        editing={editing}
        path={['calculation']}
        label={t('calculation.expression')}
        hint={t('calculation.hint')}
        error={t('fault.expression')}
        isKept
        isCode
      />
      {editing.failed !== undefined && (
        <p className="text-sm text-muted-foreground">
          {t('calculation.failed', { count: editing.failed })}
        </p>
      )}
    </>
  );
}

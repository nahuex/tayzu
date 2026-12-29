/** The form of a trigger as who launches it sees it, without launching (010 design D9). */
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';

import { WriteDialog } from '../catalog/write-dialog.js';

import { LaunchForm } from './launch-form.js';
import type { WorkflowDetail } from './workflow-queries.js';

export function FormPreview(props: {
  /** Undefined for a new one. */
  readonly saved: Pick<WorkflowDetail, 'identifier' | 'title' | 'forms'> | undefined;
  readonly trigger: string;
  /** What is on the page is not what is saved. */
  readonly isChanged: boolean;
}): React.JSX.Element {
  const { saved } = props;
  const { t } = useTranslation('workflows');
  const openerRef = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const form = saved?.forms.find(({ identifier }) => identifier === props.trigger);
  const close = (): void => {
    setIsOpen(false);
  };
  return (
    <div>
      <Button
        ref={openerRef}
        type="button"
        variant="outline"
        onClick={() => {
          setIsOpen(true);
        }}
      >
        {t('graph.form.preview')}
      </Button>
      {isOpen && (
        <WriteDialog
          title={t('graph.form.preview')}
          pending={false}
          onClose={close}
          fallbackFocus={openerRef}
        >
          {saved === undefined || form === undefined ? (
            <>
              <p>{t('graph.form.previewNotSaved')}</p>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={close}>
                  {t('close')}
                </Button>
              </DialogFooter>
            </>
          ) : (
            // With room for the ring of the focus.
            <div className="-m-1 flex max-h-[70vh] flex-col gap-4 overflow-y-auto p-1">
              {props.isChanged && <p>{t('graph.form.previewUnsaved')}</p>}
              <LaunchForm
                workflow={saved.identifier}
                trigger={form}
                title={form.title ?? saved.title}
                isPreview
                onCancel={close}
              />
            </div>
          )}
        </WriteDialog>
      )}
    </div>
  );
}

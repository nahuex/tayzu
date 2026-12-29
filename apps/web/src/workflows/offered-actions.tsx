/**
 * The workflows that are offered on an entity, or when one is created (010 design D6). It is only a
 * place: each one is there for who may launch it.
 */
import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

import { useApiClient } from '../api/api-client-context.js';
import { WriteDialog } from '../catalog/write-dialog.js';

import type { Choice } from './input-values.js';
import { LaunchForm } from './launch-form.js';
import type { Drafts } from './use-inputs-form.js';
import { offeredQuery, type LaunchTrigger, type WorkflowSummary } from './workflow-queries.js';

interface Action {
  readonly workflow: WorkflowSummary;
  readonly trigger: LaunchTrigger;
  /** The field of the entity. */
  readonly input?: string;
}

type Offer = LaunchTrigger['offers'][number];

function actionsOf(
  workflows: readonly WorkflowSummary[],
  isWanted: (offer: Offer) => boolean,
): readonly Action[] {
  return workflows.flatMap((workflow) =>
    workflow.triggers.flatMap((trigger) =>
      trigger.offers.filter(isWanted).map((offer) => ({
        workflow,
        trigger,
        ...(offer.on === 'entity' && { input: offer.input }),
      })),
    ),
  );
}

const titleOf = ({ workflow, trigger }: Action): string => trigger.title ?? workflow.title;

function OfferedActions(props: {
  readonly blueprint: string;
  /** The one of the page. Without it, those that create one. */
  readonly entity?: Choice;
}): React.JSX.Element | null {
  const { blueprint, entity } = props;
  const { t } = useTranslation('workflows');
  const query = useQuery(offeredQuery(useApiClient(), blueprint));
  const openerRef = useRef<HTMLButtonElement>(null);
  const chosen = useRef<Action>(undefined);
  const [open, setOpen] = useState<Action>();
  const on = entity === undefined ? 'create' : 'entity';
  const actions = actionsOf(
    query.data ?? [],
    (offer) => offer.on === on && offer.blueprint === blueprint,
  );
  if (query.isError) {
    return <p className="text-sm text-muted-foreground">{t('actions.error')}</p>;
  }
  if (actions.length === 0) return null;

  function startOf({ input }: Action): Drafts {
    return new Map(input === undefined || entity === undefined ? [] : [[input, [entity]]]);
  }

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button ref={openerRef} type="button" variant="outline">
            {t(entity === undefined ? 'actions.create' : 'actions.open')}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-auto max-w-80"
          // The dialog opens once the menu is gone, which takes the focus back while it leaves.
          onCloseAutoFocus={(event) => {
            if (chosen.current === undefined) return;
            event.preventDefault();
            openerRef.current?.focus();
            setOpen(chosen.current);
            chosen.current = undefined;
          }}
        >
          {actions.map((action) => (
            <DropdownMenuItem
              key={JSON.stringify([
                action.workflow.identifier,
                action.trigger.identifier,
                action.input,
              ])}
              className="wrap-anywhere"
              onSelect={() => {
                chosen.current = action;
              }}
            >
              {action.trigger.openText ?? titleOf(action)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {open !== undefined && (
        <WriteDialog
          title={titleOf(open)}
          {...(open.workflow.description !== null && { description: open.workflow.description })}
          pending={false}
          onClose={() => {
            setOpen(undefined);
          }}
          fallbackFocus={openerRef}
        >
          {/* With room for the ring of the focus. */}
          <div className="-m-1 max-h-[70vh] overflow-y-auto p-1">
            <LaunchForm
              workflow={open.workflow.identifier}
              trigger={open.trigger}
              title={titleOf(open)}
              start={startOf(open)}
              onCancel={() => {
                setOpen(undefined);
              }}
            />
          </div>
        </WriteDialog>
      )}
    </>
  );
}

export function EntityActions(props: {
  readonly blueprint: string;
  readonly entity: Choice;
}): React.JSX.Element {
  // Another entity starts with nothing of this one.
  return <OfferedActions key={props.entity.identifier} {...props} />;
}

export function CreateActions({ blueprint }: { readonly blueprint: string }): React.JSX.Element {
  return <OfferedActions key={blueprint} blueprint={blueprint} />;
}

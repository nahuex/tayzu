/** Below a rule of an entity: its date, its exception, and to ask for one (057 design D6). */
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { AskException, type RuleToAsk } from './ask-exception.js';
import type { EntityDeadline } from './deadline-queries.js';
import { DeadlineText } from './deadline-text.js';
import { ExceptionCard } from './rule-exception.js';

export function RuleDeadline(props: {
  readonly deadline: EntityDeadline;
  readonly rule: Omit<RuleToAsk, 'dueAt'>;
  readonly canAsk: boolean;
}): React.JSX.Element {
  const { rule, canAsk } = props;
  const { dueAt, exception } = props.deadline;
  const { t } = useTranslation('scorecards');
  const ref = useRef<HTMLDivElement>(null);
  const [isAsking, setIsAsking] = useState(false);
  const isOpen = exception?.state === 'waiting' || exception?.state === 'approved';
  return (
    <div ref={ref} tabIndex={-1} className="flex w-full flex-col items-start gap-2 outline-none">
      {dueAt !== undefined && <DeadlineText dueAt={dueAt} />}
      {exception !== undefined && (
        <div className="w-full">
          <ExceptionCard key={exception.id} exception={exception} />
        </div>
      )}
      {dueAt !== undefined && canAsk && !isOpen && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={t('exception.ask.openFor', { title: rule.title })}
          onClick={() => {
            setIsAsking(true);
          }}
        >
          {t('exception.ask.open')}
        </Button>
      )}
      {isAsking && dueAt !== undefined && (
        <AskException
          rule={{ ...rule, dueAt }}
          fallbackFocus={ref}
          onClose={() => {
            setIsAsking(false);
          }}
        />
      )}
    </div>
  );
}

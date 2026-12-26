import { cn } from '@/lib/utils';

/** A state in a frame, which stands out when something failed. Its text says it too. */
export function StateBadge(props: {
  readonly hasFailed: boolean;
  readonly children: string;
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'rounded-md border px-2 py-0.5 text-xs font-medium',
        props.hasFailed && 'border-destructive text-destructive',
      )}
    >
      {props.children}
    </span>
  );
}

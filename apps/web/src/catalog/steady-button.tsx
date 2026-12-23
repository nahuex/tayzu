/**
 * A button that stays in place, and keeps the focus, while it has nothing to do: it is
 * `aria-disabled`, because a `disabled` button drops the focus of who has just pressed it.
 */
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function SteadyButton({
  inactive,
  className,
  onClick,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'onClick'> & {
  readonly inactive: boolean;
  readonly onClick: () => void;
}): React.JSX.Element {
  return (
    <Button
      type="button"
      aria-disabled={inactive}
      className={cn('aria-disabled:pointer-events-none aria-disabled:opacity-50', className)}
      onClick={() => {
        if (!inactive) onClick();
      }}
      {...props}
    />
  );
}

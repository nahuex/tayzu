/** The way back from the page of one item to their list. */
import { Link } from '@tanstack/react-router';
import { ChevronLeftIcon } from 'lucide-react';

export function BackLink(props: {
  readonly to:
    | '/settings/teams'
    | '/settings/integrations'
    | '/settings/blueprints'
    | '/workflows'
    | '/scorecards';
  /** The tab of the list. */
  readonly search?: { readonly tab: 'groups' };
  readonly children: string;
}): React.JSX.Element {
  return (
    <Link
      to={props.to}
      {...(props.search !== undefined && { search: props.search })}
      className="flex items-center gap-1 self-start text-sm text-muted-foreground underline-offset-4 hover:underline"
    >
      <ChevronLeftIcon aria-hidden="true" className="size-4" />
      {props.children}
    </Link>
  );
}

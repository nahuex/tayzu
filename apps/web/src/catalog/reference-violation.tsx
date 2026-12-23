/**
 * Why something was not deleted: the entities that name it, as plain text in the server's
 * order (bare identifiers, possibly of other blueprints, so no link is guessed), and how many
 * more the user may not see. Each page gives its own texts.
 */
import { useId } from 'react';

import { Alert, AlertDescription } from '@/components/ui/alert';

export function ReferenceViolation(props: {
  readonly blocked: string;
  /** The name of the list. */
  readonly label: string;
  readonly referrers: readonly string[];
  /** The text about the hidden ones, or `false` when there are none. */
  readonly hidden: string | false;
}): React.JSX.Element {
  const labelId = useId();
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-col gap-2">
        <p>{props.blocked}</p>
        <p id={labelId}>{props.label}</p>
        <ul aria-labelledby={labelId} className="list-disc pl-5 font-mono text-xs break-all">
          {props.referrers.map((referrer, index) => (
            // A bare identifier may repeat across blueprints: the position is the key.
            <li key={index}>{referrer}</li>
          ))}
        </ul>
        {props.hidden !== false && <p>{props.hidden}</p>}
      </AlertDescription>
    </Alert>
  );
}

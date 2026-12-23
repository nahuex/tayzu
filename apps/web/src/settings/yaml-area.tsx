/** A text area with the number of each line beside it, which are what an error names. */
import type { ComponentProps } from 'react';

import { Textarea } from '@/components/ui/textarea';

/** The same for both, so that a number is beside its line. */
const TEXT = 'py-2 font-mono text-xs leading-5 md:text-xs';

export function YamlArea({
  value,
  errorLine,
  ...props
}: Omit<ComponentProps<'textarea'>, 'value'> & {
  readonly value: string;
  readonly errorLine: number | undefined;
}): React.JSX.Element {
  const count = value.split('\n').length;
  return (
    <div className="flex">
      <div
        aria-hidden="true"
        className={`${TEXT} pr-2 text-right text-muted-foreground select-none`}
      >
        {Array.from({ length: count }, (_item, index) => (
          <div
            key={index}
            className={index + 1 === errorLine ? 'font-semibold text-destructive' : undefined}
          >
            {index + 1}
          </div>
        ))}
      </div>
      {/* Its lines never wrap, and it is as high as its text: only the page scrolls down. */}
      <Textarea
        {...props}
        value={value}
        rows={count}
        wrap="off"
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        className={`${TEXT} field-sizing-fixed min-w-0 flex-1 resize-none overflow-x-auto overflow-y-hidden`}
      />
    </div>
  );
}

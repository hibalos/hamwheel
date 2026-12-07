import { Separator as UiSeparator } from '@ui-sdk/react/separator';
import { cn } from 'cn';
import type * as React from 'react';

export interface SeparatorProps {
  orientation?: 'horizontal' | 'vertical';
  /** Purely visual separators are hidden from assistive technology. */
  decorative?: boolean;
  className?: string;
}

export function Separator({
  orientation = 'horizontal',
  decorative = true,
  className,
}: SeparatorProps): React.JSX.Element {
  return (
    <UiSeparator
      orientation={orientation}
      decorative={decorative}
      className={cn(
        'shrink-0 bg-border',
        orientation === 'horizontal' ? 'h-px w-full' : 'h-4 w-px',
        className,
      )}
    />
  );
}

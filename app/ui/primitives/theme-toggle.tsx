import type * as React from 'react';
import { Button } from './button.js';

export interface ThemeToggleProps {
  ariaLabel: string;
  className?: string;
}

/**
 * Light/dark switch. The document shell script flips `<html data-theme>` and
 * persists the choice in `localStorage`. Hidden when JavaScript is unavailable.
 */
export function ThemeToggle({ ariaLabel, className }: ThemeToggleProps): React.JSX.Element {
  return (
    <Button
      variant="secondary"
      size="sm"
      data-theme-toggle="true"
      data-js-only="true"
      aria-label={ariaLabel}
      title={ariaLabel}
      className={className}
    >
      <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="size-4">
        <circle cx="10" cy="10" r="6.25" />
        <path d="M10 3.75a6.25 6.25 0 0 1 0 12.5Z" fill="currentColor" />
      </svg>
    </Button>
  );
}

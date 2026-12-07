import { Button as UiButton } from '@ui-sdk/react/button';
import { cn } from 'cn';
import type * as React from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends Omit<React.ComponentProps<typeof UiButton>, 'className'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  className?: string;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: 'border-primary bg-primary text-primary-ink hover:bg-primary-hover',
  secondary:
    'border-border-strong bg-surface text-ink-secondary hover:bg-surface-subtle hover:text-ink',
  ghost: 'border-transparent bg-transparent text-ink-secondary hover:bg-surface-subtle hover:text-ink',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-8 px-2.5 text-xs',
  md: 'h-10 px-4 text-sm',
};

/** Styled wrapper around the accessible `@ui-sdk/react` button. */
export function Button({
  type = 'button',
  variant = 'primary',
  size = 'md',
  fullWidth = false,
  className,
  ...props
}: ButtonProps): React.JSX.Element {
  return (
    <UiButton
      type={type}
      className={cn(
        'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border font-medium transition-colors select-none',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'disabled:cursor-not-allowed disabled:opacity-50',
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        fullWidth && 'w-full',
        className,
      )}
      {...props}
    />
  );
}

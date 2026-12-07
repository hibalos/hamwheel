import { cn } from 'cn';
import type * as React from 'react';

export type AlertTone = 'warning' | 'danger';

export interface AlertProps extends React.HTMLAttributes<HTMLDivElement> {
  tone?: AlertTone;
}

const TONE_CLASSES: Record<AlertTone, string> = {
  warning: 'border-warning-border bg-warning-bg text-warning-ink',
  danger: 'border-danger-border bg-danger-bg text-danger-ink',
};

/** Prominent message banner announced to assistive technology via `role="alert"`. */
export function Alert({ tone = 'warning', className, ...props }: AlertProps): React.JSX.Element {
  return (
    <div
      role="alert"
      data-tone={tone}
      className={cn('rounded-xl border px-4 py-3 text-sm leading-relaxed', TONE_CLASSES[tone], className)}
      {...props}
    />
  );
}

export function AlertTitle({
  className,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return <strong className={cn('mb-1 block font-semibold', className)} {...props} />;
}

export function AlertDescription({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return <div className={cn('space-y-1', className)} {...props} />;
}

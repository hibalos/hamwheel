import { cn } from 'cn';
import type * as React from 'react';

export interface CardProps extends React.HTMLAttributes<HTMLElement> {
  as?: 'section' | 'article' | 'div';
}

export function Card({ as: Tag = 'section', className, ...props }: CardProps): React.JSX.Element {
  return (
    <Tag
      className={cn('rounded-xl border border-border bg-surface p-4 shadow-xs sm:p-5', className)}
      {...props}
    />
  );
}

export function CardHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      className={cn('mb-3 flex flex-wrap items-center justify-between gap-2', className)}
      {...props}
    />
  );
}

export function CardTitle({
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>): React.JSX.Element {
  return (
    <h2
      className={cn('m-0 text-sm font-semibold tracking-tight text-ink-secondary sm:text-base', className)}
      {...props}
    />
  );
}

export function CardBody({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return <div className={cn('text-sm text-ink-secondary', className)} {...props} />;
}

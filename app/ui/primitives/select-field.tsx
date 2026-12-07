import { cn } from 'cn';
import type * as React from 'react';

export interface SelectOption {
  value: string;
  label: string;
}

export interface HiddenField {
  name: string;
  value: string;
}

export interface SelectFieldProps {
  name: string;
  value: string;
  options: readonly SelectOption[];
  ariaLabel: string;
  /** Label of the `<noscript>` submit button. */
  submitLabel: string;
  action?: string;
  hiddenFields?: readonly HiddenField[];
  className?: string;
}

/**
 * Native `<select>` inside a GET form. The document shell script submits the form on change
 * (`data-auto-submit="true"`); without JavaScript a `<noscript>` apply button is shown.
 */
export function SelectField({
  name,
  value,
  options,
  ariaLabel,
  submitLabel,
  action = '/',
  hiddenFields = [],
  className,
}: SelectFieldProps): React.JSX.Element {
  return (
    <form method="GET" action={action} className={cn('m-0 inline-flex items-center gap-1.5', className)}>
      {hiddenFields.map((field) => (
        <input key={field.name} type="hidden" name={field.name} value={field.value} />
      ))}
      <select
        name={name}
        aria-label={ariaLabel}
        defaultValue={value}
        data-auto-submit="true"
        className="h-8 max-w-48 cursor-pointer truncate rounded-lg border border-border-strong bg-surface px-2 text-xs font-medium text-ink hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <noscript>
        <button
          type="submit"
          className="inline-flex h-8 cursor-pointer items-center rounded-lg border border-border-strong bg-surface px-2.5 text-xs font-medium text-ink-secondary hover:bg-surface-subtle"
        >
          {submitLabel}
        </button>
      </noscript>
    </form>
  );
}

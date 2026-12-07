import { Field, FieldError, FieldLabel } from '@ui-sdk/react/field';
import {
  PasswordInput,
  PasswordInputControl,
  PasswordInputToggle,
} from '@ui-sdk/react/password-input';
import { cn } from 'cn';
import type * as React from 'react';

export interface PasswordFieldProps {
  name: string;
  label: string;
  /** Server-side error; marks the control invalid and is announced via `role="alert"`. */
  errorMessage?: string;
  required?: boolean;
  autoFocus?: boolean;
  autoComplete?: 'current-password' | 'new-password';
  placeholder?: string;
  toggleLabel?: string;
  className?: string;
}

/**
 * Labelled password input with a show/hide toggle.
 * `@ui-sdk/react/field` generates the ids that link `label[for]`, the input,
 * the toggle's `aria-controls` and the error's `aria-describedby`.
 */
export function PasswordField({
  name,
  label,
  errorMessage,
  required = true,
  autoFocus = false,
  autoComplete = 'current-password',
  placeholder,
  toggleLabel = 'Show password',
  className,
}: PasswordFieldProps): React.JSX.Element {
  const invalid = Boolean(errorMessage);

  return (
    <Field name={name} invalid={invalid} className={cn('flex flex-col gap-1.5', className)}>
      <FieldLabel className="text-sm font-medium text-ink-secondary">{label}</FieldLabel>
      <PasswordInput
        name={name}
        required={required}
        autoComplete={autoComplete}
        className={cn(
          'flex items-center rounded-lg border bg-surface transition-colors',
          'focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-accent',
          invalid ? 'border-danger-border' : 'border-border-strong',
        )}
      >
        <PasswordInputControl
          autoFocus={autoFocus}
          placeholder={placeholder}
          className="h-10 w-full min-w-0 flex-1 bg-transparent px-3 text-sm text-ink placeholder:text-ink-muted focus:outline-none"
        />
        <PasswordInputToggle
          aria-label={toggleLabel}
          data-password-toggle="true"
          data-js-only="true"
          className="mr-1.5 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-4">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </PasswordInputToggle>
      </PasswordInput>
      {errorMessage && (
        <FieldError match role="alert" className="m-0 text-sm font-medium text-danger-ink">
          {errorMessage}
        </FieldError>
      )}
    </Field>
  );
}

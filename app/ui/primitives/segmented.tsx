import {
  SegmentedControl,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import { cn } from 'cn';
import type * as React from 'react';

const GROUP_CLASSES =
  'inline-flex h-8 items-center rounded-lg border border-border-strong bg-surface p-0.5';
const ITEM_CLASSES =
  'inline-flex h-full cursor-pointer items-center justify-center rounded-md px-2.5 text-xs leading-none font-semibold no-underline transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent';
const ITEM_ACTIVE = 'bg-primary text-primary-ink';
const ITEM_IDLE = 'text-ink-muted hover:bg-surface-subtle hover:text-ink';

export interface SegmentedChoiceOption<T extends string = string> {
  value: T;
  label: string;
}

export interface SegmentedChoiceProps<T extends string = string> {
  ariaLabel: string;
  options: readonly SegmentedChoiceOption<T>[];
  value?: T;
  defaultValue?: T;
  /** Form field name; the checked option is submitted with the form. */
  name?: string;
  onValueChange?: (value: T) => void;
  className?: string;
}

/**
 * Single-choice radio group built on `@ui-sdk/react/segmented-control`.
 * In server-rendered pages the document shell script handles clicks and arrow keys.
 */
export function SegmentedChoice<T extends string = string>({
  ariaLabel,
  options,
  value,
  defaultValue,
  name,
  onValueChange,
  className,
}: SegmentedChoiceProps<T>): React.JSX.Element {
  return (
    <SegmentedControl
      aria-label={ariaLabel}
      data-segmented-choice="true"
      value={value}
      defaultValue={defaultValue}
      name={name}
      onValueChange={onValueChange ? (next) => onValueChange(next as T) : undefined}
      className={cn(GROUP_CLASSES, className)}
    >
      {options.map((option) => (
        <SegmentedControlItem
          key={option.value}
          value={option.value}
          className={cn(ITEM_CLASSES, ITEM_IDLE, 'data-checked:bg-primary data-checked:text-primary-ink')}
        >
          {option.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

export interface SegmentedNavItem {
  key: string;
  label: string;
  href: string;
  active: boolean;
  lang?: string;
  hrefLang?: string;
}

export interface SegmentedNavProps {
  ariaLabel: string;
  items: readonly SegmentedNavItem[];
  className?: string;
}

/**
 * Segmented row of navigation links (e.g. a locale switcher).
 * Plain anchors keep it working without JavaScript; the current item has `aria-current="page"`.
 */
export function SegmentedNav({ ariaLabel, items, className }: SegmentedNavProps): React.JSX.Element {
  return (
    <nav aria-label={ariaLabel} className={cn(GROUP_CLASSES, className)}>
      {items.map((item) => (
        <a
          key={item.key}
          href={item.href}
          lang={item.lang}
          hrefLang={item.hrefLang}
          aria-current={item.active ? 'page' : undefined}
          className={cn(ITEM_CLASSES, item.active ? ITEM_ACTIVE : ITEM_IDLE)}
        >
          {item.label}
        </a>
      ))}
    </nav>
  );
}

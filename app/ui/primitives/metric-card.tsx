import { Meter, MeterIndicator, MeterTrack } from '@ui-sdk/react/meter';
import { cn } from 'cn';
import { useId } from 'react';
import type * as React from 'react';

export type MetricTone = 'default' | 'accent' | 'warning' | 'danger';

export interface MetricMeter {
  value: number;
  min?: number;
  max: number;
  /** Text announced as `aria-valuetext`; defaults to the fill percentage of `[min, max]`. */
  valueText?: string;
}

export interface MetricCardProps {
  label: string;
  value: string;
  subtext?: string;
  /** Optional progress meter; `@ui-sdk/react/meter` clamps the fill and `aria-valuenow` to `[min, max]`. */
  meter?: MetricMeter | null;
  /** `warning` / `danger` emphasise the card border to flag an anomaly. */
  tone?: MetricTone;
  className?: string;
}

const CARD_TONE: Record<MetricTone, string> = {
  default: 'border-border',
  accent: 'border-border',
  warning: 'border-2 border-warning-border bg-warning-bg',
  danger: 'border-2 border-danger-border bg-danger-bg',
};

const VALUE_TONE: Record<MetricTone, string> = {
  default: 'text-ink',
  accent: 'text-accent-ink',
  warning: 'text-warning-ink',
  danger: 'text-danger-ink',
};

const INDICATOR_TONE: Record<MetricTone, string> = {
  default: 'bg-accent',
  accent: 'bg-accent',
  warning: 'bg-warning-border',
  danger: 'bg-danger-border',
};

export function MetricCard({
  label,
  value,
  subtext,
  meter,
  tone = 'default',
  className,
}: MetricCardProps): React.JSX.Element {
  const labelId = useId();
  const valueText = meter?.valueText;

  return (
    <div
      data-tone={tone}
      className={cn('flex min-w-0 flex-col rounded-xl border bg-canvas p-3 sm:p-3.5', CARD_TONE[tone], className)}
    >
      <div id={labelId} className="text-xs font-semibold tracking-wide text-ink-muted uppercase">
        {label}
      </div>
      <div className={cn('mt-1 text-lg font-bold tracking-tight tabular-nums sm:text-2xl', VALUE_TONE[tone])}>
        {value}
      </div>
      {subtext && <div className="mt-0.5 text-xs leading-snug text-ink-muted">{subtext}</div>}
      {meter && (
        <Meter
          value={meter.value}
          min={meter.min ?? 0}
          max={meter.max}
          getValueLabel={valueText !== undefined ? () => valueText : undefined}
          aria-labelledby={labelId}
          className="mt-2.5 block"
        >
          <MeterTrack className="h-1.5 w-full overflow-hidden rounded-full bg-surface-subtle">
            <MeterIndicator className={cn('h-full rounded-full', INDICATOR_TONE[tone])} />
          </MeterTrack>
        </Meter>
      )}
    </div>
  );
}

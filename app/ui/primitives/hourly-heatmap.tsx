import { cn } from 'cn';
import type * as React from 'react';

export interface HourlyHeatmapProps {
  /** 24 values; index 0 is `startHour`. Missing entries count as 0. */
  values: readonly number[];
  ariaLabel: string;
  /** Hour of day (0–23) shown in the first cell. */
  startHour?: number;
  formatTick?: (hourPadded: string) => string;
  formatTooltip?: (hourPadded: string, value: number) => string;
  className?: string;
}

const HOURS = 24;
const WIDTH = 520;
const HEIGHT = 92;
const PAD_X = 4;
const GAP = 2;
const CELL_W = (WIDTH - PAD_X * 2 - GAP * (HOURS - 1)) / HOURS;
const CELL_H = 44;

function intensityLevel(value: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (value <= 0) return 0;
  const ratio = value / max;
  if (ratio < 0.25) return 1;
  if (ratio < 0.55) return 2;
  if (ratio < 0.85) return 3;
  return 4;
}

/** 24-cell hour-of-day heatmap with a five-step `--ui-heat-*` colour scale. */
export function HourlyHeatmap({
  values,
  ariaLabel,
  startHour = 0,
  formatTick = (hh) => hh,
  formatTooltip = (hh, value) => `${hh}:00 — ${value}`,
  className,
}: HourlyHeatmapProps): React.JSX.Element {
  const max = Math.max(1, ...values);

  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={ariaLabel} className={cn('block h-auto w-full', className)}>
      {Array.from({ length: HOURS }, (_, idx) => {
        const value = values[idx] ?? 0;
        const hh = String((startHour + idx) % HOURS).padStart(2, '0');
        const level = intensityLevel(value, max);
        const x = Math.round((PAD_X + idx * (CELL_W + GAP)) * 10) / 10;
        return (
          <g key={idx}>
            <rect
              x={x}
              y={8}
              width={Math.round(CELL_W * 10) / 10}
              height={CELL_H}
              rx="4"
              fill={`var(--ui-heat-${level})`}
              data-hour={hh}
              data-level={level}
            >
              <title>{formatTooltip(hh, value)}</title>
            </rect>
            {(idx % 3 === 0 || idx === HOURS - 1) && (
              <text x={Math.round((x + CELL_W / 2) * 10) / 10} y={78} textAnchor="middle" fill="var(--ui-chart-muted)" fontSize="14">
                {formatTick(hh)}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

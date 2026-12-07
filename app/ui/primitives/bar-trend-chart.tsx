import { cn } from 'cn';
import type * as React from 'react';

export interface BarTrendDatum {
  key: string;
  label: string;
  value: number;
  /** Native SVG tooltip text. */
  tooltip: string;
  /** Render this bar in the highlight colour (e.g. an anomaly). */
  highlighted?: boolean;
}

export interface BarTrendChartProps {
  items: readonly BarTrendDatum[];
  ariaLabel: string;
  emptyMessage: string;
  /** Optional dashed reference line (e.g. a median or target). */
  referenceValue?: number | null;
  /** Suffix appended to the top y-axis tick, e.g. `m`. */
  unitSuffix?: string;
  /** Text appended to highlighted bars' tooltips so the highlight is not conveyed by colour alone. */
  highlightLabel?: string;
  className?: string;
}

const WIDTH = 520;
const HEIGHT = 230;
const PAD_LEFT = 56;
const PAD_RIGHT = 12;
const PAD_TOP = 26;
const PAD_BOTTOM = 36;
const CHART_W = WIDTH - PAD_LEFT - PAD_RIGHT;
const CHART_H = HEIGHT - PAD_TOP - PAD_BOTTOM;

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** Responsive SVG bar chart themed through `--ui-chart-*` CSS variables. */
export function BarTrendChart({
  items,
  ariaLabel,
  emptyMessage,
  referenceValue = null,
  unitSuffix = '',
  highlightLabel,
  className,
}: BarTrendChartProps): React.JSX.Element {
  if (items.length === 0) {
    // Plain text so long (e.g. CJK) messages wrap instead of overflowing the SVG viewBox.
    return (
      <p className={cn('m-0 flex min-h-32 items-center justify-center px-4 text-center text-sm text-ink-muted', className)}>
        {emptyMessage}
      </p>
    );
  }

  const maxVal = Math.max(10, referenceValue ?? 0, ...items.map((item) => item.value));
  const niceMax = Math.ceil(maxVal / 100) * 100;
  const baseY = PAD_TOP + CHART_H;
  const slotW = CHART_W / items.length;
  const barW = Math.min(56, Math.max(18, slotW * 0.6));
  const refY = referenceValue !== null ? round1(baseY - (referenceValue / niceMax) * CHART_H) : null;

  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={ariaLabel} className={cn('block h-auto w-full', className)}>
      <line x1={PAD_LEFT} y1={PAD_TOP} x2={WIDTH - PAD_RIGHT} y2={PAD_TOP} stroke="var(--ui-chart-axis)" strokeDasharray="2 3" />
      <line x1={PAD_LEFT} y1={PAD_TOP} x2={PAD_LEFT} y2={baseY} stroke="var(--ui-chart-axis)" />
      <line x1={PAD_LEFT} y1={baseY} x2={WIDTH - PAD_RIGHT} y2={baseY} stroke="var(--ui-chart-axis)" />
      <text x={PAD_LEFT - 6} y={PAD_TOP + 4} textAnchor="end" fill="var(--ui-chart-muted)" fontSize="14">
        {`${niceMax}${unitSuffix}`}
      </text>
      <text x={PAD_LEFT - 6} y={baseY} textAnchor="end" fill="var(--ui-chart-muted)" fontSize="14">
        0
      </text>
      {/* Reference line sits behind bars and value labels so it never hides them. */}
      {refY !== null && (
        <line
          data-reference-line="true"
          x1={PAD_LEFT}
          y1={refY}
          x2={WIDTH - PAD_RIGHT}
          y2={refY}
          stroke="var(--ui-chart-reference)"
          strokeWidth="1.6"
          strokeDasharray="5 4"
        />
      )}
      {items.map((item, idx) => {
        const barH = Math.max(2, (item.value / niceMax) * CHART_H);
        const x = PAD_LEFT + idx * slotW + (slotW - barW) / 2;
        const y = baseY - barH;
        const centerX = round1(x + barW / 2);
        return (
          <g key={item.key}>
            <rect
              x={round1(x)}
              y={round1(y)}
              width={round1(barW)}
              height={round1(barH)}
              rx="4"
              fill={item.highlighted ? 'var(--ui-chart-bar-highlight)' : 'var(--ui-chart-bar)'}
              data-highlighted={item.highlighted ? 'true' : undefined}
            >
              <title>{item.highlighted && highlightLabel ? `${item.tooltip} · ${highlightLabel}` : item.tooltip}</title>
            </rect>
            <text
              x={centerX}
              y={round1(Math.max(16, y - 6))}
              textAnchor="middle"
              fill="var(--ui-chart-label)"
              stroke="var(--ui-chart-label-halo)"
              strokeWidth="3"
              paintOrder="stroke"
              fontSize="15"
              fontWeight="600"
            >
              {Math.round(item.value)}
            </text>
            <text x={centerX} y={HEIGHT - 10} textAnchor="middle" fill="var(--ui-chart-muted)" fontSize="14">
              {item.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export interface BarTrendLegendProps {
  label: string;
  className?: string;
}

/** Header legend explaining the dashed reference line; kept outside the plot so it never overlaps bars. */
export function BarTrendLegend({ label, className }: BarTrendLegendProps): React.JSX.Element {
  return (
    <span className={cn('median-legend', className)}>
      <span aria-hidden="true" className="inline-block w-4 border-t-2 border-dashed border-reference" />
      {label}
    </span>
  );
}

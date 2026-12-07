import { getBinHourIndex, getLogicalDayWindow } from './time.js';
import {
  DEFAULT_MAX_PLAUSIBLE_SPEED_MPS,
  DEFAULT_MIN_COVERAGE_BINS,
  DEFAULT_SESSION_GAP_MIN,
  DEFAULT_WARMUP_DAYS,
  type DailySummaryRecord,
  type NormalizedBin,
} from './types.js';

export interface ComputeDailySummaryInput {
  deviceId: string;
  day: string;
  timezone: string;
  dayCutoffHour: number;
  trackDiameterMm: number;
  bins: NormalizedBin[];
  prevDaySummary?: DailySummaryRecord | null;
  baselineSummaries?: DailySummaryRecord[];
  maxPlausibleSpeedMps?: number;
  sessionGapMin?: number;
  warmupDays?: number;
  minCoverageBins?: number;
  computedAt?: number;
}

export interface ComputeDailySummaryResult {
  summary: DailySummaryRecord;
  median7d: number | null;
  qualifiedBaselineDays: number;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function computeCircumferenceM(trackDiameterMm: number): number {
  return Math.PI * (trackDiameterMm / 1000);
}

export function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export function computeDailySummary(input: ComputeDailySummaryInput): ComputeDailySummaryResult {
  const maxPlausibleSpeedMps = input.maxPlausibleSpeedMps ?? DEFAULT_MAX_PLAUSIBLE_SPEED_MPS;
  const sessionGapMin = input.sessionGapMin ?? DEFAULT_SESSION_GAP_MIN;
  const warmupDays = input.warmupDays ?? DEFAULT_WARMUP_DAYS;
  const minCoverageBins = input.minCoverageBins ?? DEFAULT_MIN_COVERAGE_BINS;
  const computedAt = input.computedAt ?? Math.floor(Date.now() / 1000);

  // Deduplicate defensively by binEndTs and sort ascending
  const deduped = new Map<number, NormalizedBin>();
  for (const bin of input.bins) {
    if (!deduped.has(bin.binEndTs)) {
      deduped.set(bin.binEndTs, bin);
    }
  }
  const sortedBins = Array.from(deduped.values()).sort((a, b) => a.binEndTs - b.binEndTs);

  const window = getLogicalDayWindow(input.day, input.timezone, input.dayCutoffHour);
  const isStandardDay = window.endTs - window.startTs === 86400;

  const circumferenceM = computeCircumferenceM(input.trackDiameterMm);
  let totalRev = 0;
  let activeMinutes = 0;
  let sessionCount = 0;
  let prevActiveBinEndTs: number | null = null;
  let rawMaxSpeedMps: number | null = null;
  const hourlyRaw = new Array<number>(24).fill(0);

  for (const bin of sortedBins) {
    totalRev += bin.rev;

    if (bin.rev > 0) {
      const dist = bin.rev * circumferenceM;
      const hourIdx = isStandardDay
        ? Math.max(0, Math.min(23, Math.floor((bin.binEndTs - 60 - window.startTs) / 3600)))
        : getBinHourIndex(bin.binEndTs, input.timezone, input.dayCutoffHour);
      hourlyRaw[hourIdx] += dist;

      activeMinutes += 1;
      if (prevActiveBinEndTs === null) {
        sessionCount += 1;
      } else {
        const elapsedMin = Math.round((bin.binEndTs - prevActiveBinEndTs) / 60);
        const inactiveGapMin = elapsedMin - 1;
        if (inactiveGapMin >= sessionGapMin) {
          sessionCount += 1;
        }
      }
      prevActiveBinEndTs = bin.binEndTs;

      if (bin.minDtMs !== null && bin.minDtMs >= 1 && bin.minDtMs <= 60000) {
        const speedMps = (circumferenceM * 1000) / bin.minDtMs;
        if (speedMps <= maxPlausibleSpeedMps) {
          rawMaxSpeedMps = rawMaxSpeedMps === null ? speedMps : Math.max(rawMaxSpeedMps, speedMps);
        }
      }
    }
  }

  const distanceM = round2(totalRev * circumferenceM);
  // Keep 4-decimal precision on stored maxSpeedMps so km/h avoids double rounding.
  const maxSpeedMps =
    rawMaxSpeedMps === null ? null : Math.round(rawMaxSpeedMps * 10_000) / 10_000;
  const hourlyDistanceM = hourlyRaw.map((v) => round2(v));

  const prevDayDistance = input.prevDaySummary?.distanceM ?? null;
  const vsPrevDayPct =
    prevDayDistance !== null && prevDayDistance > 0
      ? round1((distanceM / prevDayDistance) * 100)
      : null;

  const qualified = (input.baselineSummaries ?? [])
    .filter((s) => s.binCount >= minCoverageBins)
    .slice(0, 7);
  const qualifiedBaselineDays = qualified.length;

  let median7d: number | null = null;
  let vsMedian7dPct: number | null = null;

  if (qualifiedBaselineDays >= warmupDays) {
    median7d = computeMedian(qualified.map((s) => s.distanceM));
    if (median7d !== null && median7d > 0) {
      vsMedian7dPct = round1((distanceM / median7d) * 100);
    }
  }

  return {
    summary: {
      deviceId: input.deviceId,
      day: input.day,
      totalRev,
      distanceM,
      activeMinutes,
      sessionCount,
      maxSpeedMps,
      binCount: sortedBins.length,
      vsPrevDayPct,
      vsMedian7dPct,
      hourlyDistanceM,
      alerts: [],
      summaryText: null,
      computedAt,
    },
    median7d: median7d !== null ? round2(median7d) : null,
    qualifiedBaselineDays,
  };
}

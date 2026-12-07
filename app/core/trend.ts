import { computeMedian, round2 } from './aggregate.js';
import {
  DomainError,
  NON_MEDICAL_DISCLAIMER,
  type AlertCode,
  type DailySummaryRecord,
} from './types.js';

export const TREND_DEFAULT_DAYS = 7;
export const TREND_MAX_DAYS = 30;

export interface TrendDay {
  day: string;
  total_rev: number;
  distance_m: number;
  active_minutes: number;
  session_count: number;
  max_speed_mps: number | null;
  vs_median_7d_pct: number | null;
  alert_codes: AlertCode[];
}

export interface ActivityTrendResponse {
  device_id: string;
  timezone: string;
  days_requested: number;
  start_day: string;
  end_day: string;
  days: TrendDay[];
  totals: {
    distance_m: number;
    active_minutes: number;
    days_with_data: number;
  };
  median_distance_m: number | null;
  disclaimer: string;
}

/**
 * Parses an optional `days` query parameter into an integer in `1..TREND_MAX_DAYS`.
 * Returns `undefined` when omitted or empty so callers can fall back to `TREND_DEFAULT_DAYS`.
 */
export function parseTrendDaysParam(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === '') {
    return undefined;
  }
  if (!/^\d+$/.test(raw)) {
    throw new DomainError(
      'VALIDATION_ERROR',
      400,
      `days must be an integer between 1 and ${TREND_MAX_DAYS}`,
    );
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > TREND_MAX_DAYS) {
    throw new DomainError(
      'VALIDATION_ERROR',
      400,
      `days must be an integer between 1 and ${TREND_MAX_DAYS}`,
    );
  }
  return parsed;
}

export function toTrendDay(summary: DailySummaryRecord): TrendDay {
  return {
    day: summary.day,
    total_rev: summary.totalRev,
    distance_m: round2(summary.distanceM),
    active_minutes: summary.activeMinutes,
    session_count: summary.sessionCount,
    max_speed_mps: summary.maxSpeedMps !== null ? round2(summary.maxSpeedMps) : null,
    vs_median_7d_pct: summary.vsMedian7dPct,
    alert_codes: summary.alerts.map((a) => a.code),
  };
}

export function buildActivityTrendResponse(params: {
  deviceId: string;
  timezone: string;
  daysRequested: number;
  startDay: string;
  endDay: string;
  days: TrendDay[];
}): ActivityTrendResponse {
  let totalDistanceM = 0;
  let totalActiveMinutes = 0;
  for (const day of params.days) {
    totalDistanceM += day.distance_m;
    totalActiveMinutes += day.active_minutes;
  }

  const rawMedian =
    params.days.length > 0 ? computeMedian(params.days.map((d) => d.distance_m)) : null;

  return {
    device_id: params.deviceId,
    timezone: params.timezone,
    days_requested: params.daysRequested,
    start_day: params.startDay,
    end_day: params.endDay,
    days: params.days,
    totals: {
      distance_m: round2(totalDistanceM),
      active_minutes: totalActiveMinutes,
      days_with_data: params.days.length,
    },
    median_distance_m: rawMedian !== null ? round2(rawMedian) : null,
    disclaimer: NON_MEDICAL_DISCLAIMER,
  };
}

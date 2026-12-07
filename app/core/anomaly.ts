import { getZonedParts } from './time.js';
import {
  DEFAULT_HIGH_SPIKE_MIN_DISTANCE_M,
  DEFAULT_HIGH_SPIKE_RATIO,
  DEFAULT_LOW_ACTIVITY_RATIO,
  DEFAULT_MIN_COVERAGE_BINS,
  DEFAULT_OFFLINE_THRESHOLD_MIN,
  DEFAULT_WARMUP_DAYS,
  type AlertItem,
  type DeviceRecord,
} from './types.js';

export interface EvaluateDailyAlertsInput {
  distanceM: number;
  binCount: number;
  median7d: number | null;
  qualifiedBaselineDays: number;
  warmupDays?: number;
  minCoverageBins?: number;
  lowActivityRatio?: number;
  highSpikeRatio?: number;
  highSpikeMinDistanceM?: number;
}

export function evaluateDailyAlerts(input: EvaluateDailyAlertsInput): AlertItem[] {
  const warmupDays = input.warmupDays ?? DEFAULT_WARMUP_DAYS;
  const minCoverageBins = input.minCoverageBins ?? DEFAULT_MIN_COVERAGE_BINS;
  const lowActivityRatio = input.lowActivityRatio ?? DEFAULT_LOW_ACTIVITY_RATIO;
  const highSpikeRatio = input.highSpikeRatio ?? DEFAULT_HIGH_SPIKE_RATIO;
  const highSpikeMinDistanceM = input.highSpikeMinDistanceM ?? DEFAULT_HIGH_SPIKE_MIN_DISTANCE_M;

  const alerts: AlertItem[] = [];

  if (
    input.qualifiedBaselineDays < warmupDays ||
    input.median7d === null ||
    input.median7d <= 0
  ) {
    return alerts;
  }

  const ratioPct = Math.round((input.distanceM / input.median7d) * 1000) / 10;

  if (
    input.binCount >= minCoverageBins &&
    input.distanceM < lowActivityRatio * input.median7d
  ) {
    alerts.push({
      code: 'low_activity',
      severity: 'warning',
      message: `Activity (${input.distanceM} m) is ${ratioPct}% of the 7-day median (${input.median7d} m).`,
      details: {
        distance_m: input.distanceM,
        median_7d_m: input.median7d,
        ratio_pct: ratioPct,
        bin_count: input.binCount,
      },
    });
  }

  if (
    input.distanceM > highSpikeRatio * input.median7d &&
    input.distanceM >= highSpikeMinDistanceM
  ) {
    alerts.push({
      code: 'high_spike',
      severity: 'warning',
      message: `Activity (${input.distanceM} m) is ${ratioPct}% of the 7-day median (${input.median7d} m); check for sensor chatter.`,
      details: {
        distance_m: input.distanceM,
        median_7d_m: input.median7d,
        ratio_pct: ratioPct,
      },
    });
  }

  return alerts;
}

export interface EvaluateOfflineOptions {
  offlineThresholdMin?: number;
  quietHoursStart?: number;
  quietHoursEnd?: number;
  timezone?: string;
}

export interface OfflineEvaluation {
  isOffline: boolean;
  shouldAlert: boolean;
  inQuietHours: boolean;
  alreadyAlerted: boolean;
  minutesSinceLastSeen: number | null;
}

export function isInQuietHours(
  localHour: number,
  quietHoursStart?: number,
  quietHoursEnd?: number,
): boolean {
  if (
    quietHoursStart === undefined ||
    quietHoursEnd === undefined ||
    !Number.isInteger(quietHoursStart) ||
    !Number.isInteger(quietHoursEnd)
  ) {
    return false;
  }
  if (quietHoursStart === quietHoursEnd) {
    return false;
  }
  if (quietHoursStart < quietHoursEnd) {
    return localHour >= quietHoursStart && localHour < quietHoursEnd;
  }
  // Wraps across midnight, e.g. 22 -> 7
  return localHour >= quietHoursStart || localHour < quietHoursEnd;
}

export function evaluateOfflineStatus(
  device: Pick<DeviceRecord, 'lastRecvTs' | 'lastOfflineAlertTs' | 'timezone'>,
  nowEpochSec: number,
  options: EvaluateOfflineOptions = {},
): OfflineEvaluation {
  const thresholdMin = options.offlineThresholdMin ?? DEFAULT_OFFLINE_THRESHOLD_MIN;

  if (device.lastRecvTs === null) {
    return {
      isOffline: false,
      shouldAlert: false,
      inQuietHours: false,
      alreadyAlerted: false,
      minutesSinceLastSeen: null,
    };
  }

  const elapsedSec = Math.max(0, nowEpochSec - device.lastRecvTs);
  const minutesSinceLastSeen = Math.floor(elapsedSec / 60);
  const isOffline = elapsedSec >= thresholdMin * 60;

  const tz = options.timezone ?? device.timezone;
  const localHour = getZonedParts(nowEpochSec * 1000, tz).hour;
  const inQuietHours = isInQuietHours(localHour, options.quietHoursStart, options.quietHoursEnd);

  const alreadyAlerted =
    device.lastOfflineAlertTs !== null && device.lastOfflineAlertTs >= device.lastRecvTs;

  const shouldAlert = isOffline && !inQuietHours && !alreadyAlerted;

  return {
    isOffline,
    shouldAlert,
    inQuietHours,
    alreadyAlerted,
    minutesSinceLastSeen,
  };
}

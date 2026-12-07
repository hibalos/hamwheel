import { describe, expect, it } from 'vitest';
import { evaluateDailyAlerts, evaluateOfflineStatus, isInQuietHours } from '../core/anomaly.js';

describe('core/anomaly', () => {
  it('suppresses alerts during warmup (< 3 baseline days)', () => {
    const alerts = evaluateDailyAlerts({
      distanceM: 10,
      binCount: 1440,
      median7d: 2000,
      qualifiedBaselineDays: 2,
    });
    expect(alerts).toEqual([]);
  });

  it('triggers low_activity only when < 30% median and >= 50% daily coverage (720 bins)', () => {
    // Below coverage threshold -> no low_activity
    const lowCoverage = evaluateDailyAlerts({
      distanceM: 100,
      binCount: 719,
      median7d: 2000,
      qualifiedBaselineDays: 5,
    });
    expect(lowCoverage).toEqual([]);

    // Exact boundary 30% -> not strictly less
    const atBoundary = evaluateDailyAlerts({
      distanceM: 600,
      binCount: 720,
      median7d: 2000,
      qualifiedBaselineDays: 5,
    });
    expect(atBoundary).toEqual([]);

    // Below 30% with >= 720 bins -> low_activity
    const triggered = evaluateDailyAlerts({
      distanceM: 599,
      binCount: 720,
      median7d: 2000,
      qualifiedBaselineDays: 5,
    });
    expect(triggered).toHaveLength(1);
    expect(triggered[0].code).toBe('low_activity');
  });

  it('triggers high_spike only when > 300% median AND >= 50m', () => {
    // > 300% of 10m = 40m, but < 50m floor -> suppressed
    const belowFloor = evaluateDailyAlerts({
      distanceM: 49,
      binCount: 1440,
      median7d: 10,
      qualifiedBaselineDays: 4,
    });
    expect(belowFloor).toEqual([]);

    // > 300% and >= 50m -> high_spike
    const triggered = evaluateDailyAlerts({
      distanceM: 6100,
      binCount: 1440,
      median7d: 2000,
      qualifiedBaselineDays: 4,
    });
    expect(triggered).toHaveLength(1);
    expect(triggered[0].code).toBe('high_spike');
  });

  it('evaluates offline threshold, quiet hours, and deduplication until recovery', () => {
    const baseSec = Math.floor(Date.UTC(2026, 11, 7, 14, 0, 0) / 1000);

    // 29 min since last seen -> online
    expect(
      evaluateOfflineStatus(
        { lastRecvTs: baseSec - 29 * 60, lastOfflineAlertTs: null, timezone: 'UTC' },
        baseSec,
      ),
    ).toMatchObject({ isOffline: false, shouldAlert: false, minutesSinceLastSeen: 29 });

    // 30 min since last seen -> offline & alert
    expect(
      evaluateOfflineStatus(
        { lastRecvTs: baseSec - 30 * 60, lastOfflineAlertTs: null, timezone: 'UTC' },
        baseSec,
      ),
    ).toMatchObject({ isOffline: true, shouldAlert: true, minutesSinceLastSeen: 30 });

    // Already alerted after lastRecvTs -> deduplicated
    expect(
      evaluateOfflineStatus(
        {
          lastRecvTs: baseSec - 60 * 60,
          lastOfflineAlertTs: baseSec - 30 * 60,
          timezone: 'UTC',
        },
        baseSec,
      ),
    ).toMatchObject({ isOffline: true, shouldAlert: false, alreadyAlerted: true });

    // Recovered later then went offline again -> alerts again
    expect(
      evaluateOfflineStatus(
        {
          lastRecvTs: baseSec - 35 * 60,
          lastOfflineAlertTs: baseSec - 90 * 60,
          timezone: 'UTC',
        },
        baseSec,
      ),
    ).toMatchObject({ isOffline: true, shouldAlert: true, alreadyAlerted: false });

    // Quiet hours suppression (14:00 UTC inside 12..18)
    expect(
      evaluateOfflineStatus(
        { lastRecvTs: baseSec - 45 * 60, lastOfflineAlertTs: null, timezone: 'UTC' },
        baseSec,
        { quietHoursStart: 12, quietHoursEnd: 18 },
      ),
    ).toMatchObject({ isOffline: true, inQuietHours: true, shouldAlert: false });

    // Overnight quiet hours wrap (22..7)
    expect(isInQuietHours(23, 22, 7)).toBe(true);
    expect(isInQuietHours(3, 22, 7)).toBe(true);
    expect(isInQuietHours(7, 22, 7)).toBe(false);
    expect(isInQuietHours(15, 22, 7)).toBe(false);
  });
});

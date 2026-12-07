import { describe, expect, it } from 'vitest';
import { computeCircumferenceM, computeDailySummary, round2 } from '../core/aggregate.js';
import { getLogicalDayWindow } from '../core/time.js';
import type { DailySummaryRecord, NormalizedBin } from '../core/types.js';

function makeBaseline(day: string, distanceM: number, binCount = 1440): DailySummaryRecord {
  return {
    deviceId: 'wheel-01',
    day,
    totalRev: Math.round(distanceM / computeCircumferenceM(195)),
    distanceM,
    activeMinutes: 60,
    sessionCount: 4,
    maxSpeedMps: 1.5,
    binCount,
    vsPrevDayPct: null,
    vsMedian7dPct: null,
    hourlyDistanceM: new Array<number>(24).fill(0),
    alerts: [],
    summaryText: null,
    computedAt: 1_700_000_000,
  };
}

describe('core/aggregate', () => {
  it('computes distance, sessions (5-min inactive gap), max speed guard, and 24h heatmap', () => {
    const win = getLogicalDayWindow('2026-12-07', 'Asia/Tokyo', 12);
    // Create bins inside logical day (win.startTs, win.endTs]
    // Minute 1 (12:01 JST -> hour index 0): 100 rev, minDtMs=310 (~1.98 m/s)
    // Minute 2 (12:02 JST -> hour index 0): 50 rev, minDtMs=50 (~12.25 m/s -> glitch > 5.0 m/s ignored!)
    // Gap of 4 inactive minutes (minutes 3,4,5,6) -> Minute 7 (12:07 JST): SAME session
    // Gap of 5 inactive minutes (minutes 8,9,10,11,12) -> Minute 13 (12:13 JST): NEW session
    // Hour +10 (22:30 JST -> hour index 10): 200 rev, minDtMs=250 (~2.45 m/s) -> NEW session
    const bins: NormalizedBin[] = [
      { deviceId: 'wheel-01', binEndTs: win.startTs + 1 * 60, rev: 100, minDtMs: 310 },
      { deviceId: 'wheel-01', binEndTs: win.startTs + 2 * 60, rev: 50, minDtMs: 50 },
      { deviceId: 'wheel-01', binEndTs: win.startTs + 7 * 60, rev: 20, minDtMs: 400 },
      { deviceId: 'wheel-01', binEndTs: win.startTs + 13 * 60, rev: 30, minDtMs: 350 },
      { deviceId: 'wheel-01', binEndTs: win.startTs + 10 * 3600 + 30 * 60, rev: 200, minDtMs: 250 },
      { deviceId: 'wheel-01', binEndTs: win.startTs + 10 * 3600 + 31 * 60, rev: 0, minDtMs: null },
    ];

    const circ = computeCircumferenceM(195);
    const result = computeDailySummary({
      deviceId: 'wheel-01',
      day: '2026-12-07',
      timezone: 'Asia/Tokyo',
      dayCutoffHour: 12,
      trackDiameterMm: 195,
      bins,
      prevDaySummary: makeBaseline('2026-12-06', 500),
      baselineSummaries: [
        makeBaseline('2026-12-06', 200),
        makeBaseline('2026-12-05', 300),
        makeBaseline('2026-12-04', 400),
        // Low-coverage day should be excluded from baseline
        makeBaseline('2026-12-03', 9999, 100),
      ],
    });

    expect(result.summary.totalRev).toBe(400);
    expect(result.summary.distanceM).toBe(round2(400 * circ));
    expect(result.summary.activeMinutes).toBe(5);
    expect(result.summary.sessionCount).toBe(3);
    // 50ms glitch ignored; fastest plausible is 250ms (stored at 4-decimal precision)
    expect(result.summary.maxSpeedMps).toBeCloseTo((circ * 1000) / 250, 4);
    expect(result.summary.hourlyDistanceM).toHaveLength(24);
    expect(result.summary.hourlyDistanceM[0]).toBe(round2(200 * circ));
    expect(result.summary.hourlyDistanceM[10]).toBe(round2(200 * circ));
    expect(result.summary.hourlyDistanceM[1]).toBe(0);
    expect(result.qualifiedBaselineDays).toBe(3);
    expect(result.median7d).toBe(300);
    expect(result.summary.vsPrevDayPct).toBeCloseTo((result.summary.distanceM / 500) * 100, 1);
    expect(result.summary.vsMedian7dPct).toBeCloseTo((result.summary.distanceM / 300) * 100, 1);
  });

  it('skips 7-day baseline comparison during warmup (< 3 qualified days)', () => {
    const result = computeDailySummary({
      deviceId: 'wheel-01',
      day: '2026-12-07',
      timezone: 'UTC',
      dayCutoffHour: 12,
      trackDiameterMm: 195,
      bins: [],
      baselineSummaries: [
        makeBaseline('2026-12-06', 1000, 1440),
        makeBaseline('2026-12-05', 1200, 1440),
        makeBaseline('2026-12-04', 1100, 719), // < 720 bins (below 50% coverage)
      ],
    });

    expect(result.qualifiedBaselineDays).toBe(2);
    expect(result.median7d).toBeNull();
    expect(result.summary.vsMedian7dPct).toBeNull();
  });

  it('maps hourly buckets accurately on DST 23h spring-forward and 25h fall-back days', () => {
    const circ = computeCircumferenceM(195);

    // 2026-03-08 in America/New_York: 23-hour spring-forward day (02:00 jumps to 03:00 EDT)
    const springWin = getLogicalDayWindow('2026-03-08', 'America/New_York', 0);
    expect(springWin.endTs - springWin.startTs).toBe(23 * 3600);
    const springBins: NormalizedBin[] = [
      // 01:30 EST -> local hour 1
      { deviceId: 'wheel-01', binEndTs: springWin.startTs + 1 * 3600 + 30 * 60, rev: 10, minDtMs: 500 },
      // 03:30 EDT (2.5h after midnight EST) -> local hour 3
      { deviceId: 'wheel-01', binEndTs: springWin.startTs + 2 * 3600 + 30 * 60, rev: 20, minDtMs: 500 },
    ];
    const springRes = computeDailySummary({
      deviceId: 'wheel-01',
      day: '2026-03-08',
      timezone: 'America/New_York',
      dayCutoffHour: 0,
      trackDiameterMm: 195,
      bins: springBins,
    });
    expect(springRes.summary.hourlyDistanceM[1]).toBe(round2(10 * circ));
    expect(springRes.summary.hourlyDistanceM[2]).toBe(0);
    expect(springRes.summary.hourlyDistanceM[3]).toBe(round2(20 * circ));

    // 2026-11-01 in America/New_York: 25-hour fall-back day (01:00 occurs twice)
    const fallWin = getLogicalDayWindow('2026-11-01', 'America/New_York', 0);
    expect(fallWin.endTs - fallWin.startTs).toBe(25 * 3600);
    const fallBins: NormalizedBin[] = [
      // 23:30 EST (24.5h after midnight EDT) -> local hour 23
      { deviceId: 'wheel-01', binEndTs: fallWin.startTs + 24 * 3600 + 30 * 60, rev: 30, minDtMs: 500 },
    ];
    const fallRes = computeDailySummary({
      deviceId: 'wheel-01',
      day: '2026-11-01',
      timezone: 'America/New_York',
      dayCutoffHour: 0,
      trackDiameterMm: 195,
      bins: fallBins,
    });
    expect(fallRes.summary.hourlyDistanceM[23]).toBe(round2(30 * circ));
  });
});

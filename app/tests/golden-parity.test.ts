import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { computeDailySummary, round2 } from '../core/aggregate.js';
import { evaluateDailyAlerts } from '../core/anomaly.js';
import { getLogicalDayWindow } from '../core/time.js';
import type { DailySummaryRecord, NormalizedBin } from '../core/types.js';

interface GoldenActiveBin {
  end_ts: number;
  rev: number;
  min_dt_ms: number | null;
}

interface GoldenExpectedDay {
  day: string;
  timezone: string;
  bin_count: number;
  metrics: {
    total_rev: number;
    distance_m: number;
    active_minutes: number;
    session_count: number;
    max_speed_mps: number | null;
    max_speed_kmh: number | null;
    vs_prev_day_pct: number | null;
    vs_median_7d_pct: number | null;
  };
  hourly_distance_m: number[];
  alerts: string[];
}

interface GoldenFixture {
  scenario: string;
  device_id: string;
  timezone: string;
  day_cutoff_hour: number;
  track_diameter_mm: number;
  bin_range: {
    first_end_ts: number;
    last_end_ts: number;
    step_s: number;
    total_bins: number;
  };
  active_bins: GoldenActiveBin[];
  expected_days: GoldenExpectedDay[];
}

const HERE = dirname(fileURLToPath(import.meta.url));
const GOLDEN_DIR = resolve(HERE, '../../tests/golden');

function reconstructFullBins(doc: GoldenFixture): NormalizedBin[] {
  const activeByTs = new Map<number, GoldenActiveBin>();
  for (const bin of doc.active_bins) {
    activeByTs.set(bin.end_ts, bin);
  }
  const bins: NormalizedBin[] = [];
  for (
    let ts = doc.bin_range.first_end_ts;
    ts <= doc.bin_range.last_end_ts;
    ts += doc.bin_range.step_s
  ) {
    const active = activeByTs.get(ts);
    bins.push({
      deviceId: doc.device_id,
      binEndTs: ts,
      rev: active ? active.rev : 0,
      minDtMs: active ? active.min_dt_ms : null,
    });
  }
  return bins;
}

describe('golden fixture parity (Python simulator vs TypeScript backend)', () => {
  const fixtureFiles = readdirSync(GOLDEN_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort();

  it('discovers all 5 golden fixtures', () => {
    expect(fixtureFiles).toHaveLength(5);
  });

  for (const filename of fixtureFiles) {
    it(`matches ${filename} metrics, 24h heatmap, and daily anomaly alerts`, () => {
      const doc = JSON.parse(
        readFileSync(resolve(GOLDEN_DIR, filename), 'utf-8'),
      ) as GoldenFixture;
      const allBins = reconstructFullBins(doc);
      expect(allBins).toHaveLength(doc.bin_range.total_bins);

      const history: DailySummaryRecord[] = [];
      for (const expected of doc.expected_days) {
        const win = getLogicalDayWindow(expected.day, doc.timezone, doc.day_cutoff_hour);
        const dayBins = allBins.filter((b) => b.binEndTs > win.startTs && b.binEndTs <= win.endTs);

        const prevDaySummary = history.length > 0 ? history[history.length - 1] : null;
        const baselineSummaries = [...history].reverse().slice(0, 7);

        const computed = computeDailySummary({
          deviceId: doc.device_id,
          day: expected.day,
          timezone: doc.timezone,
          dayCutoffHour: doc.day_cutoff_hour,
          trackDiameterMm: doc.track_diameter_mm,
          bins: dayBins,
          prevDaySummary,
          baselineSummaries,
        });

        const alerts = evaluateDailyAlerts({
          distanceM: computed.summary.distanceM,
          binCount: computed.summary.binCount,
          median7d: computed.median7d,
          qualifiedBaselineDays: computed.qualifiedBaselineDays,
        });

        expect(computed.summary.binCount).toBe(expected.bin_count);
        expect(computed.summary.totalRev).toBe(expected.metrics.total_rev);
        expect(computed.summary.distanceM).toBe(expected.metrics.distance_m);
        expect(computed.summary.activeMinutes).toBe(expected.metrics.active_minutes);
        expect(computed.summary.sessionCount).toBe(expected.metrics.session_count);
        expect(
          computed.summary.maxSpeedMps !== null ? round2(computed.summary.maxSpeedMps) : null,
        ).toBe(expected.metrics.max_speed_mps);
        expect(
          computed.summary.maxSpeedMps !== null
            ? round2(computed.summary.maxSpeedMps * 3.6)
            : null,
        ).toBe(expected.metrics.max_speed_kmh);
        expect(computed.summary.vsPrevDayPct).toBe(expected.metrics.vs_prev_day_pct);
        expect(computed.summary.vsMedian7dPct).toBe(expected.metrics.vs_median_7d_pct);
        expect(computed.summary.hourlyDistanceM).toEqual(expected.hourly_distance_m);

        const expectedDailyAlerts = expected.alerts.filter((code) => code !== 'offline');
        expect(alerts.map((a) => a.code)).toEqual(expectedDailyAlerts);

        history.push({ ...computed.summary, alerts });
      }
    });
  }
});

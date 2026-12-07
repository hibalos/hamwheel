import { describe, expect, it, vi } from 'vitest';
import { HamwheelService } from '../core/service.js';
import { getLogicalDayWindow } from '../core/time.js';
import { TREND_DEFAULT_DAYS, TREND_MAX_DAYS } from '../core/trend.js';
import {
  createDefaultConfig,
  DomainError,
  NON_MEDICAL_DISCLAIMER,
  type AppConfig,
  type DailySummaryRecord,
  type DeviceRecord,
} from '../core/types.js';
import { InMemoryTelemetryRepository } from '../repositories/in-memory.js';

let mockRuntime: { config: AppConfig; service: HamwheelService } | null = null;
vi.mock('../lib/runtime.js', () => ({
  createRuntime: () => {
    if (!mockRuntime) {
      throw new Error('mockRuntime not initialized');
    }
    return mockRuntime;
  },
}));

import { GET as trendGet } from '../routes/api/v1/trend.js';

async function callTrendHandler(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const ctx = {
    req: {
      raw: request,
      url: request.url,
      header: (name: string) => request.headers.get(name) ?? undefined,
      query: (name: string) => url.searchParams.get(name) ?? undefined,
    },
  } as unknown as Parameters<typeof trendGet>[0];
  return (await trendGet(ctx)) as Response;
}

function makeDevice(overrides: Partial<DeviceRecord> = {}): DeviceRecord {
  return {
    deviceId: 'wheel-01',
    label: 'Mochi',
    fwVersion: '0.1.0',
    trackDiameterMm: 195,
    timezone: 'UTC',
    dayCutoffHour: 0,
    lastSeq: 10,
    lastRecvTs: Math.floor(Date.UTC(2026, 11, 8, 12, 0, 0) / 1000),
    lastOfflineAlertTs: null,
    createdAt: Math.floor(Date.UTC(2026, 10, 1, 0, 0, 0) / 1000),
    ...overrides,
  };
}

function makeSummary(overrides: Partial<DailySummaryRecord> = {}): DailySummaryRecord {
  return {
    deviceId: 'wheel-01',
    day: '2026-12-07',
    totalRev: 2000,
    distanceM: 1225.22,
    activeMinutes: 45,
    sessionCount: 4,
    maxSpeedMps: 1.5432,
    binCount: 1440,
    vsPrevDayPct: 100,
    vsMedian7dPct: 102.5,
    hourlyDistanceM: new Array<number>(24).fill(50),
    alerts: [],
    summaryText: null,
    computedAt: Math.floor(Date.UTC(2026, 11, 8, 0, 5, 0) / 1000),
    ...overrides,
  };
}

describe('core/trend and HamwheelService.getActivityTrend', () => {
  it('returns ascending trend days, omits missing days without zero-filling, and computes totals and median', async () => {
    expect(TREND_DEFAULT_DAYS).toBe(7);
    expect(TREND_MAX_DAYS).toBe(30);

    const repo = new InMemoryTelemetryRepository();
    repo.seedDevice(makeDevice({ timezone: 'UTC', dayCutoffHour: 12 }));
    const service = new HamwheelService(
      repo,
      createDefaultConfig({ timezone: 'UTC', dayCutoffHour: 12 }),
    );

    // At 2026-12-08 13:00 UTC with dayCutoffHour=12, current day is 2026-12-08,
    // so previous completed day (end_day) is 2026-12-07 and 7d window starts 2026-12-01.
    const nowMs = Date.UTC(2026, 11, 8, 13, 0, 0);

    // Seed one day BEFORE window (should be excluded) and 4 days within window (3 missing days omitted)
    await repo.upsertDailySummary(makeSummary({ day: '2026-11-30', distanceM: 9999 }));
    await repo.upsertDailySummary(
      makeSummary({
        day: '2026-12-02',
        totalRev: 1000,
        distanceM: 100.11,
        activeMinutes: 20,
        sessionCount: 2,
        maxSpeedMps: 1.236,
        vsMedian7dPct: null,
        alerts: [{ code: 'low_activity', severity: 'warning', message: 'Low' }],
      }),
    );
    await repo.upsertDailySummary(
      makeSummary({
        day: '2026-12-04',
        totalRev: 3000,
        distanceM: 300.22,
        activeMinutes: 40,
        sessionCount: 3,
        maxSpeedMps: null,
        vsMedian7dPct: 110.5,
      }),
    );
    await repo.upsertDailySummary(
      makeSummary({
        day: '2026-12-05',
        totalRev: 2000,
        distanceM: 200.33,
        activeMinutes: 30,
        sessionCount: 2,
        maxSpeedMps: 1.884,
        vsMedian7dPct: 95.0,
      }),
    );
    await repo.upsertDailySummary(
      makeSummary({
        day: '2026-12-07',
        totalRev: 4000,
        distanceM: 400.44,
        activeMinutes: 50,
        sessionCount: 5,
        maxSpeedMps: 2.005,
        vsMedian7dPct: 130.2,
        alerts: [{ code: 'high_spike', severity: 'info', message: 'Spike' }],
      }),
    );

    const trend = await service.getActivityTrend({ deviceId: 'wheel-01' }, nowMs);
    expect(trend.device_id).toBe('wheel-01');
    expect(trend.timezone).toBe('UTC');
    expect(trend.days_requested).toBe(7);
    expect(trend.start_day).toBe('2026-12-01');
    expect(trend.end_day).toBe('2026-12-07');
    expect(trend.disclaimer).toBe(NON_MEDICAL_DISCLAIMER);

    // Omitted missing days: 4 days returned in ascending order
    expect(trend.days.map((d) => d.day)).toEqual([
      '2026-12-02',
      '2026-12-04',
      '2026-12-05',
      '2026-12-07',
    ]);
    expect(trend.days[0]).toEqual({
      day: '2026-12-02',
      total_rev: 1000,
      distance_m: 100.11,
      active_minutes: 20,
      session_count: 2,
      max_speed_mps: 1.24,
      vs_median_7d_pct: null,
      alert_codes: ['low_activity'],
    });
    expect(trend.days[1].max_speed_mps).toBeNull();
    expect(trend.days[3].max_speed_mps).toBe(2.01);
    expect(trend.days[3].alert_codes).toEqual(['high_spike']);

    // Totals & median (sorted distances: [100.11, 200.33, 300.22, 400.44] -> (200.33 + 300.22)/2 = 250.275 -> 250.28)
    expect(trend.totals).toEqual({
      distance_m: 1001.1,
      active_minutes: 140,
      days_with_data: 4,
    });
    expect(trend.median_distance_m).toBe(250.28);

    // Before dayCutoffHour (11:00 UTC on Dec 8 -> current day is Dec 7, end_day is Dec 6)
    const beforeCutoffMs = Date.UTC(2026, 11, 8, 11, 0, 0);
    const beforeCutoffTrend = await service.getActivityTrend({ deviceId: 'wheel-01' }, beforeCutoffMs);
    expect(beforeCutoffTrend.start_day).toBe('2026-11-30');
    expect(beforeCutoffTrend.end_day).toBe('2026-12-06');
    expect(beforeCutoffTrend.days.map((d) => d.day)).toEqual([
      '2026-11-30',
      '2026-12-02',
      '2026-12-04',
      '2026-12-05',
    ]);
  });

  it('handles empty data, odd median count, and days boundaries 1 and 30', async () => {
    const repo = new InMemoryTelemetryRepository();
    repo.seedDevice(makeDevice({ timezone: 'UTC', dayCutoffHour: 0 }));
    const service = new HamwheelService(repo, createDefaultConfig());
    const nowMs = Date.UTC(2026, 11, 8, 10, 0, 0);

    // 0 summaries in range
    const emptyTrend = await service.getActivityTrend({ days: 7 }, nowMs);
    expect(emptyTrend.days).toEqual([]);
    expect(emptyTrend.totals).toEqual({
      distance_m: 0,
      active_minutes: 0,
      days_with_data: 0,
    });
    expect(emptyTrend.median_distance_m).toBeNull();

    // Seed 3 days within 30-day window
    await repo.upsertDailySummary(makeSummary({ day: '2026-11-10', distanceM: 111.11 }));
    await repo.upsertDailySummary(makeSummary({ day: '2026-11-20', distanceM: 555.55 }));
    await repo.upsertDailySummary(makeSummary({ day: '2026-12-07', distanceM: 333.33 }));

    const oneDay = await service.getActivityTrend({ days: 1 }, nowMs);
    expect(oneDay.days_requested).toBe(1);
    expect(oneDay.start_day).toBe('2026-12-07');
    expect(oneDay.end_day).toBe('2026-12-07');
    expect(oneDay.days.map((d) => d.day)).toEqual(['2026-12-07']);
    expect(oneDay.median_distance_m).toBe(333.33);

    const thirtyDays = await service.getActivityTrend({ days: 30 }, nowMs);
    expect(thirtyDays.days_requested).toBe(30);
    expect(thirtyDays.start_day).toBe('2026-11-08');
    expect(thirtyDays.end_day).toBe('2026-12-07');
    expect(thirtyDays.totals.days_with_data).toBe(3);
    expect(thirtyDays.median_distance_m).toBe(333.33);
  });

  it('recomputes trend from raw bins when an alternate timezone is requested and omits missing days', async () => {
    const repo = new InMemoryTelemetryRepository();
    repo.seedDevice(makeDevice({ deviceId: 'wheel-01', timezone: 'UTC', dayCutoffHour: 0 }));
    const service = new HamwheelService(
      repo,
      createDefaultConfig({
        timezone: 'UTC',
        dayCutoffHour: 0,
        warmupDays: 3,
        minCoverageBins: 1,
      }),
    );

    // Seed raw bins for 4 days in Asia/Tokyo (3 warmup baseline days + target day 2026-12-07)
    // Skip 2026-12-06 so we confirm missing days are omitted in alternate TZ mode.
    const tokyoDays = [
      { day: '2026-12-03', rev: 100 },
      { day: '2026-12-04', rev: 100 },
      { day: '2026-12-05', rev: 100 },
      { day: '2026-12-07', rev: 200 },
    ];
    const bins = tokyoDays.map((entry) => {
      const win = getLogicalDayWindow(entry.day, 'Asia/Tokyo', 0);
      return {
        deviceId: 'wheel-01',
        binEndTs: win.startTs + 60,
        rev: entry.rev,
        minDtMs: 400,
      };
    });

    await repo.ingestBinsBatch({
      device: {
        deviceId: 'wheel-01',
        trackDiameterMm: 195,
        timezone: 'UTC',
        dayCutoffHour: 0,
        seq: 1,
        recvTs: Math.floor(Date.UTC(2026, 11, 8, 10, 0, 0) / 1000),
      },
      bins,
    });

    // 2026-12-08 02:00 Asia/Tokyo == 2026-12-07 17:00 UTC -> completed Tokyo day is 2026-12-07
    const nowMs = Date.UTC(2026, 11, 7, 17, 0, 0) + 2 * 3600 * 1000;
    const trend = await service.getActivityTrend(
      { deviceId: 'wheel-01', days: 5, timezone: 'Asia/Tokyo' },
      nowMs,
    );

    expect(trend.timezone).toBe('Asia/Tokyo');
    expect(trend.start_day).toBe('2026-12-03');
    expect(trend.end_day).toBe('2026-12-07');
    expect(trend.days.map((d) => d.day)).toEqual([
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-07',
    ]);
    // On 2026-12-07, baseline (Dec 3..5) all have rev=100 while Dec 7 has rev=200 => vs_median_7d_pct ~ 200
    expect(trend.days[3].vs_median_7d_pct).toBe(200);
  });

  it('rejects invalid days, invalid timezone, and missing devices with DomainError', async () => {
    const repo = new InMemoryTelemetryRepository();
    const service = new HamwheelService(repo, createDefaultConfig());

    // 0 devices -> 404 NOT_FOUND
    await expect(service.getActivityTrend()).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });

    repo.seedDevice(makeDevice({ deviceId: 'wheel-01' }));

    // Non-existent deviceId -> 404 NOT_FOUND
    await expect(service.getActivityTrend({ deviceId: 'missing-wheel' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });

    // Invalid days -> 400 VALIDATION_ERROR
    for (const badDays of [0, -1, 31, 3.5, Number.NaN]) {
      await expect(service.getActivityTrend({ days: badDays })).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        status: 400,
      });
    }

    // Invalid timezone -> 400 VALIDATION_ERROR
    await expect(service.getActivityTrend({ timezone: 'Mars/Olympus' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 400,
    });
    await expect(service.getActivityTrend({ timezone: '' })).rejects.toBeInstanceOf(DomainError);
  });

  it('excludes unobserved 0-bin cron days, preserves 0-rev observed days, and supplements un-cronned raw bins in device timezone', async () => {
    const repo = new InMemoryTelemetryRepository();
    repo.seedDevice(makeDevice({ deviceId: 'wheel-01', timezone: 'UTC', dayCutoffHour: 0 }));
    const service = new HamwheelService(
      repo,
      createDefaultConfig({
        deviceTokens: { 'wheel-01': 'tok-1' },
        timezone: 'UTC',
        dayCutoffHour: 0,
        warmupDays: 3,
        minCoverageBins: 1,
      }),
    );

    const nowMs = Date.UTC(2026, 11, 8, 12, 0, 0);
    const winDec07 = getLogicalDayWindow('2026-12-07', 'UTC', 0);

    // 1(B): Before cron, ingest 100 rev on 2026-12-07 -> getSummary and getActivityTrend match (61.26 m)
    await repo.ingestBinsBatch({
      device: {
        deviceId: 'wheel-01',
        trackDiameterMm: 195,
        timezone: 'UTC',
        dayCutoffHour: 0,
        seq: 1,
        recvTs: Math.floor(nowMs / 1000),
      },
      bins: [
        {
          deviceId: 'wheel-01',
          binEndTs: winDec07.startTs + 60,
          rev: 100,
          minDtMs: 400,
        },
      ],
    });

    const preCronSummary = await service.getSummary({ deviceId: 'wheel-01' }, nowMs);
    const preCronTrend = await service.getActivityTrend({ deviceId: 'wheel-01', days: 1 }, nowMs);
    expect(preCronSummary.metrics.distance_m).toBe(61.26);
    expect(preCronTrend.totals.days_with_data).toBe(1);
    expect(preCronTrend.totals.distance_m).toBe(61.26);
    expect(preCronTrend.median_distance_m).toBe(61.26);
    expect(preCronTrend.days[0].distance_m).toBe(61.26);

    // 1(A): Run cron on unobserved 2026-12-06 (0 bins) and observed 2026-12-07 (1 bin, 100 rev)
    await service.runDailyCron({ day: '2026-12-06', nowMs });
    await service.runDailyCron({ day: '2026-12-07', nowMs });

    const utc2d = await service.getActivityTrend({ deviceId: 'wheel-01', days: 2 }, nowMs);
    const etcUtc2d = await service.getActivityTrend(
      { deviceId: 'wheel-01', days: 2, timezone: 'Etc/UTC' },
      nowMs,
    );
    expect(utc2d.totals).toEqual({ distance_m: 61.26, active_minutes: 1, days_with_data: 1 });
    expect(utc2d.median_distance_m).toBe(61.26);
    expect(utc2d.days.map((d) => d.day)).toEqual(['2026-12-07']);
    expect(etcUtc2d.totals).toEqual(utc2d.totals);
    expect(etcUtc2d.median_distance_m).toBe(utc2d.median_distance_m);
    expect(etcUtc2d.days).toEqual(utc2d.days);

    // 1(A'): Observed 0-rev bin on 2026-12-06 must be retained both before and after cron
    const winDec06 = getLogicalDayWindow('2026-12-06', 'UTC', 0);
    await repo.ingestBinsBatch({
      device: {
        deviceId: 'wheel-01',
        trackDiameterMm: 195,
        timezone: 'UTC',
        dayCutoffHour: 0,
        seq: 2,
        recvTs: Math.floor(nowMs / 1000),
      },
      bins: [
        {
          deviceId: 'wheel-01',
          binEndTs: winDec06.startTs + 60,
          rev: 0,
          minDtMs: null,
        },
      ],
    });
    // Clear 2026-12-06 cron summary by running cron on 2026-12-06 again only after testing pre-cron behavior on a fresh day 2026-12-05
    const winDec05 = getLogicalDayWindow('2026-12-05', 'UTC', 0);
    await repo.ingestBinsBatch({
      device: {
        deviceId: 'wheel-01',
        trackDiameterMm: 195,
        timezone: 'UTC',
        dayCutoffHour: 0,
        seq: 3,
        recvTs: Math.floor(nowMs / 1000),
      },
      bins: [
        {
          deviceId: 'wheel-01',
          binEndTs: winDec05.startTs + 60,
          rev: 0,
          minDtMs: null,
        },
      ],
    });
    await service.runDailyCron({ day: '2026-12-06', nowMs });

    // 3 days (2026-12-05 un-cronned 0-rev bin, 2026-12-06 cronned 0-rev bin, 2026-12-07 cronned 100-rev bin)
    const threeDaysUtc = await service.getActivityTrend({ deviceId: 'wheel-01', days: 3 }, nowMs);
    const threeDaysEtc = await service.getActivityTrend(
      { deviceId: 'wheel-01', days: 3, timezone: 'Etc/UTC' },
      nowMs,
    );
    expect(threeDaysUtc.totals.days_with_data).toBe(3);
    expect(threeDaysUtc.days.map((d) => [d.day, d.distance_m])).toEqual([
      ['2026-12-05', 0],
      ['2026-12-06', 0],
      ['2026-12-07', 61.26],
    ]);
    expect(threeDaysUtc.median_distance_m).toBe(0);
    expect(threeDaysEtc.days).toEqual(threeDaysUtc.days);
    expect(threeDaysEtc.totals).toEqual(threeDaysUtc.totals);
    expect(threeDaysEtc.median_distance_m).toBe(threeDaysUtc.median_distance_m);

    // 2 days (2026-12-06 0-rev observed + 2026-12-07 100-rev) -> median 30.63 in both UTC and Etc/UTC
    const twoDaysUtc = await service.getActivityTrend({ deviceId: 'wheel-01', days: 2 }, nowMs);
    const twoDaysEtc = await service.getActivityTrend(
      { deviceId: 'wheel-01', days: 2, timezone: 'Etc/UTC' },
      nowMs,
    );
    expect(twoDaysUtc.totals.days_with_data).toBe(2);
    expect(twoDaysUtc.median_distance_m).toBe(30.63);
    expect(twoDaysEtc.totals).toEqual(twoDaysUtc.totals);
    expect(twoDaysEtc.median_distance_m).toBe(30.63);
  });

  it('prefers persisted daily_summaries while supplementing un-cronned days with baseline parity against getSummary', async () => {
    const repo = new InMemoryTelemetryRepository();
    repo.seedDevice(makeDevice({ deviceId: 'wheel-01', timezone: 'UTC', dayCutoffHour: 0 }));
    const service = new HamwheelService(
      repo,
      createDefaultConfig({
        timezone: 'UTC',
        dayCutoffHour: 0,
        warmupDays: 3,
        minCoverageBins: 1,
      }),
    );

    const nowMs = Date.UTC(2026, 11, 8, 12, 0, 0);
    // Stored summaries for 2026-12-04..2026-12-06 (binCount >= 1) and unobserved 2026-12-03 (binCount: 0)
    await repo.upsertDailySummary(makeSummary({ day: '2026-12-03', totalRev: 0, distanceM: 0, activeMinutes: 0, sessionCount: 0, maxSpeedMps: null, binCount: 0 }));
    await repo.upsertDailySummary(makeSummary({ day: '2026-12-04', distanceM: 100, binCount: 10 }));
    await repo.upsertDailySummary(makeSummary({ day: '2026-12-05', distanceM: 100, binCount: 10 }));
    await repo.upsertDailySummary(makeSummary({ day: '2026-12-06', distanceM: 100, binCount: 10 }));

    // Un-cronned raw bin for 2026-12-07 (~61.26 m)
    const winDec07 = getLogicalDayWindow('2026-12-07', 'UTC', 0);
    await repo.ingestBinsBatch({
      device: {
        deviceId: 'wheel-01',
        trackDiameterMm: 195,
        timezone: 'UTC',
        dayCutoffHour: 0,
        seq: 1,
        recvTs: Math.floor(nowMs / 1000),
      },
      bins: [
        {
          deviceId: 'wheel-01',
          binEndTs: winDec07.startTs + 60,
          rev: 100,
          minDtMs: 400,
        },
      ],
    });

    const summaryDec07 = await service.getSummary({ deviceId: 'wheel-01', day: '2026-12-07' }, nowMs);
    const trend = await service.getActivityTrend({ deviceId: 'wheel-01', days: 5 }, nowMs);

    expect(trend.days.map((d) => d.day)).toEqual([
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
      '2026-12-07',
    ]);
    expect(trend.days[0].distance_m).toBe(100);
    expect(trend.days[3].distance_m).toBe(summaryDec07.metrics.distance_m);
    expect(trend.days[3].vs_median_7d_pct).toBe(summaryDec07.metrics.vs_median_7d_pct);
    expect(trend.days[3].alert_codes).toEqual(summaryDec07.alerts.map((a) => a.code));
  });
});

describe('GET /api/v1/trend route', () => {
  it('enforces viewer auth (bearer or cookie), validates query params, and sets Cache-Control: private, no-store', async () => {
    const repo = new InMemoryTelemetryRepository();
    repo.seedDevice(makeDevice({ deviceId: 'wheel-01', timezone: 'UTC' }));
    const config = createDefaultConfig({
      viewerToken: 'viewer-secret',
      timezone: 'UTC',
    });
    const service = new HamwheelService(repo, config);
    mockRuntime = { config, service };

    // Unauthenticated -> 401 with Cache-Control: private, no-store
    const unauth = await callTrendHandler(new Request('http://localhost/api/v1/trend'));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('cache-control')).toBe('private, no-store');

    // Bearer auth -> 200 with Cache-Control: private, no-store
    const authedBearer = await callTrendHandler(
      new Request('http://localhost/api/v1/trend?days=14', {
        headers: { Authorization: 'Bearer viewer-secret' },
      }),
    );
    expect(authedBearer.status).toBe(200);
    expect(authedBearer.headers.get('cache-control')).toBe('private, no-store');
    const bodyBearer = (await authedBearer.json()) as { days_requested: number };
    expect(bodyBearer.days_requested).toBe(14);

    // Cookie auth -> 200
    const authedCookie = await callTrendHandler(
      new Request('http://localhost/api/v1/trend?days=', {
        headers: { Cookie: 'hamwheel_viewer=viewer-secret' },
      }),
    );
    expect(authedCookie.status).toBe(200);
    const bodyCookie = (await authedCookie.json()) as { days_requested: number };
    expect(bodyCookie.days_requested).toBe(7);

    // Invalid days strings -> 400
    for (const raw of ['abc', '7.5', '7abc', '0', '31', '-1']) {
      const badRes = await callTrendHandler(
        new Request(`http://localhost/api/v1/trend?days=${encodeURIComponent(raw)}`, {
          headers: { Authorization: 'Bearer viewer-secret' },
        }),
      );
      expect(badRes.status).toBe(400);
      expect(badRes.headers.get('cache-control')).toBe('private, no-store');
    }

    // Invalid tz -> 400, missing device_id -> 404 (all with Cache-Control: private, no-store)
    const badTz = await callTrendHandler(
      new Request('http://localhost/api/v1/trend?tz=Not/ATimezone', {
        headers: { Authorization: 'Bearer viewer-secret' },
      }),
    );
    expect(badTz.status).toBe(400);
    expect(badTz.headers.get('cache-control')).toBe('private, no-store');

    const missingDev = await callTrendHandler(
      new Request('http://localhost/api/v1/trend?device_id=unknown-dev', {
        headers: { Authorization: 'Bearer viewer-secret' },
      }),
    );
    expect(missingDev.status).toBe(404);
    expect(missingDev.headers.get('cache-control')).toBe('private, no-store');
  });

  it('allows unauthenticated access in dev-open mode when VIEWER_TOKEN is unset', async () => {
    const repo = new InMemoryTelemetryRepository();
    repo.seedDevice(makeDevice({ deviceId: 'wheel-01', timezone: 'UTC' }));
    const config = createDefaultConfig({ timezone: 'UTC' });
    const service = new HamwheelService(repo, config);
    mockRuntime = { config, service };

    const res = await callTrendHandler(new Request('http://localhost/api/v1/trend'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });
});

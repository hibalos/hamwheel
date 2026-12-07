import { describe, expect, it, vi } from 'vitest';
import { computeCircumferenceM, round2 } from '../core/aggregate.js';
import { HamwheelService } from '../core/service.js';
import { getLogicalDayWindow } from '../core/time.js';
import { createDefaultConfig, DomainError, type AppConfig } from '../core/types.js';
import {
  renderDashboardHtml,
  renderLoginHtml,
  resolveDashboardLang,
  resolveDashboardTimeZone,
} from '../lib/dashboard.js';
import {
  buildLangCookieHeader,
  buildTzCookieHeader,
  readJsonBodyWithLimit,
} from '../lib/http.js';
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

import { GET as dashboardGet, POST as dashboardPost } from '../routes/index.js';
import { POST as binsPost } from '../routes/api/v1/bins.js';
import { POST as pulsesPost } from '../routes/api/v1/pulses.js';
import { POST as cronPost } from '../routes/api/v1/internal/cron.js';

async function callHandler(
  handler: (c: Parameters<typeof dashboardGet>[0]) => Promise<unknown> | unknown,
  request: Request,
): Promise<Response> {
  const url = new URL(request.url);
  const ctx = {
    req: {
      raw: request,
      url: request.url,
      header: (name: string) => request.headers.get(name) ?? undefined,
      query: (name: string) => url.searchParams.get(name) ?? undefined,
      formData: () => request.formData(),
    },
  } as unknown as Parameters<typeof dashboardGet>[0];
  return (await handler(ctx)) as Response;
}

describe('core/service end-to-end flows', () => {
  it('enforces idempotent bin ingestion across duplicate uploads and device reboots', async () => {
    const repo = new InMemoryTelemetryRepository();
    const config = createDefaultConfig({
      deviceTokens: { 'wheel-01': 'dev-token-1' },
      timezone: 'UTC',
      dayCutoffHour: 12,
    });
    const service = new HamwheelService(repo, config);

    const recvMs = Date.UTC(2026, 11, 7, 15, 2, 0);
    const payload = {
      v: 1,
      device_id: 'wheel-01',
      fw: '0.1.0',
      seq: 5,
      now_ms: 120_000,
      bins: [
        { end_ms: 60_000, rev: 10, min_dt_ms: 400 },
        { end_ms: 120_000, rev: 15, min_dt_ms: 350 },
      ],
    };
    const bytes = JSON.stringify(payload).length;

    const first = await service.ingestBins(payload, bytes, 'Bearer dev-token-1', recvMs);
    expect(first).toEqual({ ack_seq: 5, accepted: 2, duplicates: 0 });

    // Re-send exact same batch (e.g. client missed ACK)
    const second = await service.ingestBins(payload, bytes, 'Bearer dev-token-1', recvMs);
    expect(second).toEqual({ ack_seq: 5, accepted: 0, duplicates: 2 });

    // Device reboots (seq resets to 1, now_ms resets to 60_000) and uploads next minute
    const nextRecvMs = Date.UTC(2026, 11, 7, 15, 3, 0);
    const rebootPayload = {
      v: 1,
      device_id: 'wheel-01',
      fw: '0.1.0',
      seq: 1,
      now_ms: 60_000,
      bins: [{ end_ms: 60_000, rev: 20, min_dt_ms: 300 }],
    };
    const third = await service.ingestBins(
      rebootPayload,
      JSON.stringify(rebootPayload).length,
      'Bearer dev-token-1',
      nextRecvMs,
    );
    expect(third).toEqual({ ack_seq: 1, accepted: 1, duplicates: 0 });

    const summary = await service.getSummary({ day: '2026-12-07', deviceId: 'wheel-01' }, nextRecvMs);
    expect(summary.metrics.total_rev).toBe(45);
    expect(summary.metrics.active_minutes).toBe(3);
  });

  it('gates /api/v1/pulses behind ENABLE_PULSES_API and folds pulses into summary', async () => {
    const repo = new InMemoryTelemetryRepository();
    const disabledService = new HamwheelService(
      repo,
      createDefaultConfig({
        deviceTokens: { 'sim-01': 'sim-token' },
        enablePulsesApi: false,
      }),
    );

    const t0 = Date.UTC(2026, 11, 7, 14, 0, 10);
    const pulses = [
      { device_id: 'sim-01', t: new Date(t0).toISOString() },
      { device_id: 'sim-01', t: new Date(t0 + 5).toISOString() }, // debounced
      { device_id: 'sim-01', t: new Date(t0 + 400).toISOString() },
    ];
    const bytes = JSON.stringify(pulses).length;

    await expect(
      disabledService.ingestPulses(pulses, bytes, 'Bearer sim-token', t0 + 1000),
    ).rejects.toThrow(DomainError);

    const enabledService = new HamwheelService(
      repo,
      createDefaultConfig({
        deviceTokens: { 'sim-01': 'sim-token' },
        enablePulsesApi: true,
      }),
    );

    const res = await enabledService.ingestPulses(pulses, bytes, 'Bearer sim-token', t0 + 1000);
    expect(res.pulses_processed).toBe(2);
    expect(res.pulses_debounced).toBe(1);
    expect(res.bins).toBe(1);

    const summary = await enabledService.getSummary(
      { day: '2026-12-07', deviceId: 'sim-01' },
      t0 + 1000,
    );
    expect(summary.metrics.total_rev).toBe(2);
  });

  it('runs daily cron rollup, alerts, webhook queue retry, and 90-day bin purge', async () => {
    const repo = new InMemoryTelemetryRepository();
    const config = createDefaultConfig({
      deviceTokens: { 'wheel-01': 'tok-1' },
      timezone: 'UTC',
      dayCutoffHour: 12,
      webhookUrl: 'https://example.invalid/webhook',
      webhookFormat: 'json',
      webhookMaxAttempts: 5,
      retentionDays: 90,
    });
    const service = new HamwheelService(repo, config);

    // Seed 3 warmup baseline days (~2000m each, full 1440-bin coverage)
    const days = ['2026-12-04', '2026-12-05', '2026-12-06'];
    repo.seedDevice({
      deviceId: 'wheel-01',
      label: 'Mochi',
      fwVersion: '0.1.0',
      trackDiameterMm: 195,
      timezone: 'UTC',
      dayCutoffHour: 12,
      lastSeq: 100,
      lastRecvTs: Math.floor(Date.UTC(2026, 11, 8, 12, 0, 0) / 1000),
      lastOfflineAlertTs: null,
      createdAt: Math.floor(Date.UTC(2026, 11, 1, 0, 0, 0) / 1000),
    });
    for (const d of days) {
      await repo.upsertDailySummary({
        deviceId: 'wheel-01',
        day: d,
        totalRev: 3265,
        distanceM: 2000,
        activeMinutes: 80,
        sessionCount: 6,
        maxSpeedMps: 1.8,
        binCount: 1440,
        vsPrevDayPct: 100,
        vsMedian7dPct: 100,
        hourlyDistanceM: new Array<number>(24).fill(83.33),
        alerts: [],
        summaryText: null,
        computedAt: Math.floor(Date.UTC(2026, 11, 7, 12, 5, 0) / 1000),
      });
    }

    // Populate 720 bins on 2026-12-07 with very low activity (100 rev ~= 61.3m < 30% of 2000m)
    const win = getLogicalDayWindow('2026-12-07', 'UTC', 12);
    const lowBins = Array.from({ length: 720 }, (_, i) => ({
      deviceId: 'wheel-01',
      binEndTs: win.startTs + (i + 1) * 60,
      rev: i === 0 ? 100 : 0,
      minDtMs: i === 0 ? 350 : null,
    }));
    // Also add 1 ancient bin (> 90 days old) to test purge
    const ancientBin = {
      deviceId: 'wheel-01',
      binEndTs: Math.floor(Date.UTC(2026, 7, 1, 0, 0, 0) / 1000),
      rev: 50,
      minDtMs: 400,
    };

    await repo.ingestBinsBatch({
      device: {
        deviceId: 'wheel-01',
        fwVersion: '0.1.0',
        trackDiameterMm: 195,
        timezone: 'UTC',
        dayCutoffHour: 12,
        seq: 200,
        recvTs: Math.floor(Date.UTC(2026, 11, 8, 12, 0, 0) / 1000),
      },
      bins: [ancientBin, ...lowBins],
    });

    // Tick 1 at 2026-12-08 12:05 UTC: webhook endpoint fails with 503
    const failFetch = vi.fn<typeof fetch>(async () => new Response('down', { status: 503 }));
    const cronTime1 = Date.UTC(2026, 11, 8, 12, 5, 0);
    const tick1 = await service.runDailyCron({ nowMs: cronTime1, fetchImpl: failFetch });

    expect(tick1.summaries_computed).toBe(1);
    expect(tick1.webhooks_enqueued).toBe(1);
    expect(tick1.webhooks_sent).toBe(0);
    expect(tick1.webhooks_failed).toBe(1);
    expect(tick1.bins_purged).toBe(1);

    const stored = await service.getSummary({ day: '2026-12-07', deviceId: 'wheel-01' }, cronTime1);
    expect(stored.alerts.map((a) => a.code)).toContain('low_activity');

    // Health check shows 1 pending webhook (unauthenticated shows only { ok: true })
    expect(await service.getHealth(false, cronTime1)).toEqual({ ok: true });
    const authedHealth = await service.getHealth(true, cronTime1);
    expect('webhook_queue' in authedHealth && authedHealth.webhook_queue).toEqual({
      pending: 1,
      failed: 0,
      sent: 0,
    });

    // Tick 2: webhook recovers -> queued item succeeds (and dedupe_key prevents duplicate enqueue)
    const okFetch = vi.fn<typeof fetch>(async () => new Response('ok', { status: 200 }));
    const tick2 = await service.runDailyCron({
      day: '2026-12-07',
      nowMs: cronTime1 + 60_000,
      fetchImpl: okFetch,
    });
    expect(tick2.webhooks_enqueued).toBe(0);
    expect(tick2.webhooks_sent).toBe(1);
    expect(tick2.webhooks_failed).toBe(0);

    // Dashboard data & HTML/SVG rendering smoke test
    const dashData = await service.getDashboardData('wheel-01', cronTime1 + 60_000);
    // Regression check (QA Finding #2): chart median must match the previous-days baseline (2000m),
    // excluding the latest low-activity day (61.3m).
    expect(dashData.median7dM).toBe(2000);
    const html = renderDashboardHtml(dashData, { viewerAuthEnabled: false });
    expect(html).toContain('7-Day Distance Trend');
    expect(html).toContain('24-Hour Activity Heatmap');
    expect(html).toContain('low_activity');
    expect(html).toContain('For observation only; not a veterinary diagnosis.');
  });

  it('computes max_speed_kmh without double rounding and supports 00:00-24:00 all-day default', async () => {
    const repo = new InMemoryTelemetryRepository();
    const service = new HamwheelService(
      repo,
      createDefaultConfig({
        deviceTokens: { 'wheel-01': 'tok-1' },
        timezone: 'UTC',
        trackDiameterMm: 195,
      }),
    );

    // Default dayCutoffHour should be 0 (all-day 00:00-24:00)
    const recvMs = Date.UTC(2026, 11, 7, 10, 5, 0);
    // min_dt_ms = 621 ms on 195mm track -> 0.9865... m/s -> 0.99 m/s, 3.55 km/h (no double rounding)
    const payload = {
      v: 1,
      device_id: 'wheel-01',
      fw: '0.1.0',
      seq: 1,
      now_ms: 60_000,
      bins: [{ end_ms: 60_000, rev: 10, min_dt_ms: 621 }],
    };
    await service.ingestBins(payload, JSON.stringify(payload).length, 'Bearer tok-1', recvMs);

    const summary = await service.getSummary({ day: '2026-12-07', deviceId: 'wheel-01' }, recvMs);
    expect(summary.window_start).toBe('2026-12-07T00:00:00Z');
    expect(summary.window_end).toBe('2026-12-08T00:00:00Z');
    expect(summary.metrics.max_speed_mps).toBe(0.99);
    expect(summary.metrics.max_speed_kmh).toBe(3.55);

    // EN / JA language switcher & locale resolution
    expect(resolveDashboardLang({ queryLang: 'ja', cookieLang: 'en' })).toBe('ja');
    expect(resolveDashboardLang({ cookieLang: 'ja', acceptLanguage: 'en-US' })).toBe('ja');
    expect(resolveDashboardLang({ acceptLanguage: 'ja,en-US;q=0.9' })).toBe('ja');
    expect(resolveDashboardLang({ acceptLanguage: 'fr-FR' })).toBe('en');

    const dashData = await service.getDashboardData('wheel-01', recvMs);
    const jaHtml = renderDashboardHtml(dashData, { viewerAuthEnabled: false, lang: 'ja' });
    expect(jaHtml).toContain('<html lang="ja">');
    expect(jaHtml).toContain('ハムスター向け 回し車活動量テレメトリ');
    expect(jaHtml).toContain('走行距離');
    expect(jaHtml).toContain('24時間 活動ヒートマップ (00:00–24:00)');
    expect(jaHtml).toContain('日本語');
    expect(jaHtml).toContain('獣医学的な診断ではありません');

    // Timezone selector & live heatmap timezone shift (10:05 UTC -> 19:05 Asia/Tokyo)
    expect(
      resolveDashboardTimeZone({
        queryTz: 'Asia/Tokyo',
        cookieTz: 'UTC',
        defaultTz: 'UTC',
      }),
    ).toBe('Asia/Tokyo');
    expect(
      resolveDashboardTimeZone({
        queryTz: 'Invalid/Zone',
        cookieTz: 'America/New_York',
        defaultTz: 'UTC',
      }),
    ).toBe('America/New_York');

    const tokyoSummary = await service.getSummary(
      { day: '2026-12-07', deviceId: 'wheel-01', timezone: 'Asia/Tokyo' },
      recvMs,
    );
    expect(tokyoSummary.timezone).toBe('Asia/Tokyo');
    expect(tokyoSummary.hourly_distance_m[10]).toBe(0);
    expect(tokyoSummary.hourly_distance_m[19]).toBeGreaterThan(0);

    const tokyoDash = await service.getDashboardData('wheel-01', recvMs, 'Asia/Tokyo');
    const tokyoHtml = renderDashboardHtml(tokyoDash, {
      viewerAuthEnabled: false,
      lang: 'ja',
      timezone: 'Asia/Tokyo',
    });
    expect(tokyoHtml).toContain('<select name="tz"');
    expect(tokyoHtml).toContain('<option value="Asia/Tokyo" selected>Asia/Tokyo</option>');
    expect(tokyoHtml).toContain('2026-12-06 (Asia/Tokyo)');
    expect(tokyoHtml).toContain('2026-12-07 19:05 Asia/Tokyo');
  });

  it('keeps Asia/Tokyo dashboard card, 7-day bar chart, median line, and heatmap 100% consistent on a UTC device', async () => {
    const repo = new InMemoryTelemetryRepository();
    const config = createDefaultConfig({
      deviceTokens: { 'wheel-01': 'tok-1' },
      timezone: 'UTC',
      dayCutoffHour: 0,
      trackDiameterMm: 195,
      warmupDays: 3,
      minCoverageBins: 720,
    });
    const service = new HamwheelService(repo, config);

    // Seed 8 full days of raw bins so Asia/Tokyo (UTC+9) has 7 completed days (2026-12-01..2026-12-07)
    // plus enough baseline coverage. Put active revolutions at 16:00 UTC (= 01:00 JST next calendar day!)
    // so UTC daily rollups and Asia/Tokyo daily rollups intentionally differ!
    const startTs = getLogicalDayWindow('2026-11-29', 'UTC', 0).startTs;
    const endTs = getLogicalDayWindow('2026-12-07', 'UTC', 0).endTs;
    const bins: Array<{ deviceId: string; binEndTs: number; rev: number; minDtMs: number | null }> = [];
    const revsByJstDay: Record<string, number> = {
      '2026-11-30': 2000,
      '2026-12-01': 2000,
      '2026-12-02': 2000,
      '2026-12-03': 2000,
      '2026-12-04': 2000,
      '2026-12-05': 2000,
      '2026-12-06': 2000,
      '2026-12-07': 100, // low_activity on 2026-12-07 in JST!
    };

    for (let ts = startTs + 60; ts <= endTs; ts += 60) {
      let rev = 0;
      let minDtMs: number | null = null;
      // Pick the single bin at 01:01 JST (16:01 UTC of previous UTC day)
      const jstDate = new Date((ts - 60 + 9 * 3600) * 1000);
      const jstDay = jstDate.toISOString().slice(0, 10);
      if (jstDate.getUTCHours() === 1 && jstDate.getUTCMinutes() === 0 && revsByJstDay[jstDay]) {
        rev = revsByJstDay[jstDay];
        minDtMs = 400;
      }
      bins.push({ deviceId: 'wheel-01', binEndTs: ts, rev, minDtMs });
    }

    const nowMs = Date.UTC(2026, 11, 8, 2, 0, 0); // 2026-12-08 02:00 UTC = 2026-12-08 11:00 JST
    await repo.ingestBinsBatch({
      device: {
        deviceId: 'wheel-01',
        fwVersion: '0.1.0',
        trackDiameterMm: 195,
        timezone: 'UTC',
        dayCutoffHour: 0,
        seq: 1,
        recvTs: Math.floor(nowMs / 1000),
      },
      bins,
    });

    // Also run UTC cron so stale/different UTC daily_summaries exist in DB
    for (const d of ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07']) {
      await service.runDailyCron({ day: d, nowMs });
    }

    const tokyoDash = await service.getDashboardData('wheel-01', nowMs, ' Asia/Tokyo ');
    expect(tokyoDash.selectedDevice?.timezone).toBe('Asia/Tokyo');
    expect(tokyoDash.latestSummary?.day).toBe('2026-12-07');
    expect(tokyoDash.latestSummary?.timezone).toBe('Asia/Tokyo');
    expect(tokyoDash.recentSummaries).toHaveLength(7);

    // Rightmost bar in 7-day chart MUST equal latest card 100%
    const rightmost = tokyoDash.recentSummaries[tokyoDash.recentSummaries.length - 1];
    expect(rightmost.day).toBe(tokyoDash.latestSummary?.day);
    expect(rightmost.distanceM).toBe(tokyoDash.latestSummary?.metrics.distance_m);
    expect(rightmost.totalRev).toBe(100);
    expect(rightmost.alerts).toEqual(tokyoDash.latestSummary?.alerts);
    expect(tokyoDash.latestSummary?.alerts.map((a) => a.code)).toContain('low_activity');

    // 7-day median line MUST equal baseline median of 2000 rev in JST
    const expectedBaselineDist = round2(2000 * computeCircumferenceM(195));
    expect(tokyoDash.median7dM).toBe(expectedBaselineDist);
    expect(tokyoDash.latestSummary?.metrics.vs_median_7d_pct).toBe(5);
    expect(tokyoDash.latestSummary?.metrics.vs_prev_day_pct).toBe(5);

    // Heatmap must place activity in JST hour 1 (01:00 JST), not UTC hour 16
    expect(tokyoDash.latestSummary?.hourly_distance_m[1]).toBe(round2(100 * computeCircumferenceM(195)));
    expect(tokyoDash.latestSummary?.hourly_distance_m[16]).toBe(0);

    // West-of-UTC (America/Los_Angeles): at 2026-12-08 02:00 UTC it is 2026-12-07 18:00 PST,
    // so 2026-12-07 PST is STILL IN PROGRESS; dashboard MUST select latest completed PST day 2026-12-06!
    const laDash = await service.getDashboardData('wheel-01', nowMs, 'America/Los_Angeles');
    expect(laDash.selectedDevice?.timezone).toBe('America/Los_Angeles');
    expect(laDash.latestSummary?.day).toBe('2026-12-06');
    expect(laDash.recentSummaries[laDash.recentSummaries.length - 1].day).toBe('2026-12-06');
  });

  it('only falls back to stored device-TZ summary for purged days older than retentionDays', async () => {
    const repo = new InMemoryTelemetryRepository();
    const config = createDefaultConfig({
      timezone: 'UTC',
      dayCutoffHour: 0,
      retentionDays: 90,
    });
    const service = new HamwheelService(repo, config);
    const nowMs = Date.UTC(2026, 11, 8, 12, 0, 0);

    repo.seedDevice({
      deviceId: 'wheel-01',
      label: 'Mochi',
      fwVersion: '0.1.0',
      trackDiameterMm: 195,
      timezone: 'UTC',
      dayCutoffHour: 0,
      lastSeq: 10,
      lastRecvTs: Math.floor(nowMs / 1000),
      lastOfflineAlertTs: null,
      createdAt: Math.floor(Date.UTC(2026, 0, 1) / 1000),
    });

    // Seed stored UTC daily summaries for a recent day (within 90d) and an old purged day (> 90d)
    for (const day of ['2026-12-05', '2026-08-01']) {
      await repo.upsertDailySummary({
        deviceId: 'wheel-01',
        day,
        totalRev: 1000,
        distanceM: 612.61,
        activeMinutes: 30,
        sessionCount: 2,
        maxSpeedMps: 1.5,
        binCount: 1440,
        vsPrevDayPct: null,
        vsMedian7dPct: null,
        hourlyDistanceM: new Array<number>(24).fill(0),
        alerts: [],
        summaryText: null,
        computedAt: Math.floor(nowMs / 1000),
      });
    }

    // Recent day with 0 bins in Asia/Tokyo MUST return true 0-bin Asia/Tokyo summary (NOT UTC fallback)
    const recentJst = await service.getSummary(
      { day: '2026-12-05', deviceId: 'wheel-01', timezone: 'Asia/Tokyo' },
      nowMs,
    );
    expect(recentJst.timezone).toBe('Asia/Tokyo');
    expect(recentJst.metrics.total_rev).toBe(0);
    expect(recentJst.metrics.distance_m).toBe(0);

    // Purged historical day (> 90d old) with 0 raw bins falls back to stored rollup AND declares UTC (device.timezone)
    const oldFallback = await service.getSummary(
      { day: '2026-08-01', deviceId: 'wheel-01', timezone: 'Asia/Tokyo' },
      nowMs,
    );
    expect(oldFallback.timezone).toBe('UTC');
    expect(oldFallback.window_start).toBe('2026-08-01T00:00:00Z');
    expect(oldFallback.metrics.total_rev).toBe(1000);
  });

  it('rounds webhook max_speed_mps to 2 decimals while preserving un-double-rounded km/h and caps folded pulses at 900 bins', async () => {
    const repo = new InMemoryTelemetryRepository();
    const config = createDefaultConfig({
      deviceTokens: { 'wheel-01': 'tok-1' },
      enablePulsesApi: true,
      timezone: 'UTC',
      dayCutoffHour: 0,
      trackDiameterMm: 195,
      webhookUrl: 'https://example.invalid/hook',
      webhookFormat: 'json',
    });
    const service = new HamwheelService(repo, config);

    // 1. Webhook payload max_speed_mps rounding check (min_dt_ms = 621 -> 0.9865 m/s -> 0.99 m/s, 3.55 km/h)
    const binTs = Date.UTC(2026, 11, 7, 10, 5, 0);
    await service.ingestBins(
      {
        v: 1,
        device_id: 'wheel-01',
        seq: 1,
        now_ms: 60_000,
        bins: [{ end_ms: 60_000, rev: 10, min_dt_ms: 621 }],
      },
      128,
      'Bearer tok-1',
      binTs,
    );

    const capturedBodies: string[] = [];
    const mockFetch = vi.fn<typeof fetch>(async (_url, init) => {
      capturedBodies.push(String(init?.body ?? ''));
      return new Response('ok', { status: 200 });
    });

    await service.runDailyCron({
      day: '2026-12-07',
      nowMs: Date.UTC(2026, 11, 8, 0, 5, 0),
      fetchImpl: mockFetch,
    });
    expect(capturedBodies).toHaveLength(1);
    const webhookPayload = JSON.parse(capturedBodies[0]) as {
      metrics: { max_speed_mps: number; max_speed_kmh: number };
    };
    expect(webhookPayload.metrics.max_speed_mps).toBe(0.99);
    expect(webhookPayload.metrics.max_speed_kmh).toBe(3.55);

    // 2. Pulses folded bin cap (> 900 minute bins rejected with 422 VALIDATION_ERROR)
    const baseMs = Date.UTC(2026, 11, 7, 0, 0, 10);
    const tooManyBinPulses = Array.from({ length: 901 }, (_, i) => ({
      device_id: 'wheel-01',
      t: baseMs + i * 60_000,
    }));
    await expect(
      service.ingestPulses(
        tooManyBinPulses,
        JSON.stringify(tooManyBinPulses).length,
        'Bearer tok-1',
        baseMs + 902 * 60_000,
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 422,
    });
  });

  it('handles Accept-Language q-weights, CJK SVG pill width, accessibility markup, HttpOnly cookies, and streaming body limits', async () => {
    // Accept-Language q-weights (descending q, ignore q=0, preserve tie order)
    expect(resolveDashboardLang({ acceptLanguage: 'en-US;q=0.5, ja;q=0.9' })).toBe('ja');
    expect(resolveDashboardLang({ acceptLanguage: 'ja;q=0, en-US;q=0.8' })).toBe('en');
    expect(resolveDashboardLang({ acceptLanguage: 'ja;q=0, fr-FR;q=0.9' })).toBe('en');
    expect(resolveDashboardLang({ acceptLanguage: 'en;q=0.8, ja;q=0.8' })).toBe('en');

    // HttpOnly on lang and tz cookies
    expect(buildLangCookieHeader('ja', true)).toContain('HttpOnly');
    expect(buildTzCookieHeader('Asia/Tokyo', true)).toContain('HttpOnly');

    // Login error accessibility attributes
    const loginHtml = renderLoginHtml('Invalid token', 'ja');
    expect(loginHtml).toContain('aria-invalid="true"');
    expect(loginHtml).toContain('role="alert"');
    expect(loginHtml).toContain('lang="en" hreflang="en"');
    expect(loginHtml).toContain('lang="ja" hreflang="ja"');

    // Dashboard localized unknown FW, noscript fallback button, and CJK-aware median pill width
    const repo = new InMemoryTelemetryRepository();
    const service = new HamwheelService(repo, createDefaultConfig({ timezone: 'UTC' }));
    const nowMs = Date.UTC(2026, 11, 8, 12, 0, 0);
    repo.seedDevice({
      deviceId: 'wheel-01',
      label: 'もち',
      fwVersion: null,
      trackDiameterMm: 195,
      timezone: 'Asia/Tokyo',
      dayCutoffHour: 0,
      lastSeq: 1,
      lastRecvTs: Math.floor(nowMs / 1000),
      lastOfflineAlertTs: null,
      createdAt: Math.floor(nowMs / 1000) - 86400 * 5,
    });
    for (const day of ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07']) {
      await repo.upsertDailySummary({
        deviceId: 'wheel-01',
        day,
        totalRev: 4000,
        distanceM: 2500,
        activeMinutes: 60,
        sessionCount: 4,
        maxSpeedMps: 1.5,
        binCount: 1440,
        vsPrevDayPct: 100,
        vsMedian7dPct: 100,
        hourlyDistanceM: new Array<number>(24).fill(100),
        alerts: [],
        summaryText: null,
        computedAt: Math.floor(nowMs / 1000),
      });
    }
    const dashData = await service.getDashboardData('wheel-01', nowMs);
    const jaHtml = renderDashboardHtml(dashData, {
      viewerAuthEnabled: false,
      lang: 'ja',
      timezone: dashData.selectedDevice?.timezone,
    });
    expect(jaHtml).toContain('FW: 不明');
    expect(jaHtml).toContain('<noscript><button type="submit"');
    // Median label sits in the card header legend (outside the SVG bar area so it never overlaps bar values)
    expect(jaHtml).toContain('class="median-legend"');
    expect(jaHtml).toContain('7日中央値: 2500 m');

    // Streaming body cap without Content-Length cancels reader as soon as total > maxBytes
    let chunksPulled = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;
        controller.enqueue(new Uint8Array(64).fill(65));
      },
      cancel() {
        cancelled = true;
      },
    });
    const req = new Request('http://localhost/api/v1/bins', {
      method: 'POST',
      body: stream,
      // @ts-expect-error Node fetch requires duplex for ReadableStream request body
      duplex: 'half',
    });
    await expect(readJsonBodyWithLimit(req, 100)).rejects.toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
      status: 413,
    });
    expect(chunksPulled).toBe(2);
    expect(cancelled).toBe(true);
  });

  it('route guards: POST / non-form returns 400, unauth /api/v1/bins & pulses reject 401 before JSON parse, GET / preserves device timezone, and cron validates day upfront', async () => {
    const repo = new InMemoryTelemetryRepository();
    const config = createDefaultConfig({
      deviceTokens: { 'wheel-01': 'tok-1' },
      enablePulsesApi: true,
      allowDevCron: true,
      timezone: 'UTC',
    });
    const service = new HamwheelService(repo, config);
    mockRuntime = { config, service };

    // 1. POST / with non-form content type returns 400 VALIDATION_ERROR (not 503)
    const badPostRes = await callHandler(
      dashboardPost,
      new Request('http://localhost/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"action":"login"}',
      }),
    );
    expect(badPostRes.status).toBe(400);
    const badPostJson = (await badPostRes.json()) as { error: { code: string } };
    expect(badPostJson.error.code).toBe('VALIDATION_ERROR');

    // 2. Unauthenticated POST /api/v1/bins with malformed JSON returns 401 BEFORE JSON parsing
    const unauthBinsRes = await callHandler(
      binsPost,
      new Request('http://localhost/api/v1/bins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not-valid-json',
      }),
    );
    expect(unauthBinsRes.status).toBe(401);

    // 3. Unauthenticated POST /api/v1/pulses with malformed JSON returns 401 BEFORE JSON parsing
    const unauthPulsesRes = await callHandler(
      pulsesPost,
      new Request('http://localhost/api/v1/pulses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not-valid-json',
      }),
    );
    expect(unauthPulsesRes.status).toBe(401);

    // 4. POST /api/v1/internal/cron validates day upfront even with 0 devices
    const badCronRes = await callHandler(
      cronPost,
      new Request('http://localhost/api/v1/internal/cron', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ day: '2026-02-30' }),
      }),
    );
    expect(badCronRes.status).toBe(400);

    // 5. GET / without ?tz= or hamwheel_tz cookie preserves device.timezone (Asia/Tokyo) over config.timezone (UTC)
    repo.seedDevice({
      deviceId: 'wheel-tokyo',
      label: 'Mochi',
      fwVersion: '0.1.0',
      trackDiameterMm: 195,
      timezone: 'Asia/Tokyo',
      dayCutoffHour: 0,
      lastSeq: 1,
      lastRecvTs: Math.floor(Date.now() / 1000),
      lastOfflineAlertTs: null,
      createdAt: Math.floor(Date.now() / 1000) - 3600,
    });
    const getRes = await callHandler(dashboardGet, new Request('http://localhost/'));
    expect(getRes.status).toBe(200);
    const getHtml = await getRes.text();
    expect(getHtml).toContain('<option value="Asia/Tokyo" selected>Asia/Tokyo</option>');
    expect(getHtml).toContain('(Asia/Tokyo)');
  });
});

import { computeDailySummary, computeMedian, round2 } from './aggregate.js';
import { evaluateDailyAlerts, evaluateOfflineStatus } from './anomaly.js';
import { verifyDeviceAuth } from './auth.js';
import {
  foldPulsesToBins,
  validateBinsPayload,
  validatePayloadSize,
  validatePulsesPayload,
} from './ingest.js';
import type { TelemetryRepository } from './repository.js';
import {
  addCalendarDays,
  getLogicalDayWindow,
  getPreviousCompletedDay,
  isValidTimeZone,
  reconstructBins,
} from './time.js';
import {
  DEFAULT_MAX_FOLDED_BINS_PER_REQUEST,
  DEFAULT_PURGE_CHUNK_LIMIT,
  DomainError,
  NON_MEDICAL_DISCLAIMER,
  type AppConfig,
  type BinsIngestResponse,
  type CronRunResult,
  type DailySummaryRecord,
  type DailySummaryResponse,
  type DashboardData,
  type DeviceRecord,
  type HealthDeviceStatus,
  type HealthResponse,
  type NormalizedBin,
  type PulsesIngestResponse,
  type WebhookEventPayload,
} from './types.js';
import {
  buildActivityTrendResponse,
  toTrendDay,
  TREND_DEFAULT_DAYS,
  TREND_MAX_DAYS,
  type ActivityTrendResponse,
} from './trend.js';
import { deliverWebhook, generateLlmSummary, sanitizeUntrustedLabel } from './webhook.js';

function formatDailySummaryResponse(
  device: Pick<DeviceRecord, 'deviceId' | 'timezone' | 'dayCutoffHour'>,
  summary: DailySummaryRecord,
): DailySummaryResponse {
  const window = getLogicalDayWindow(summary.day, device.timezone, device.dayCutoffHour);
  return {
    device_id: summary.deviceId,
    day: summary.day,
    timezone: device.timezone,
    window_start: window.windowStartIso,
    window_end: window.windowEndIso,
    metrics: {
      total_rev: summary.totalRev,
      distance_m: summary.distanceM,
      active_minutes: summary.activeMinutes,
      session_count: summary.sessionCount,
      max_speed_mps: summary.maxSpeedMps !== null ? round2(summary.maxSpeedMps) : null,
      max_speed_kmh: summary.maxSpeedMps !== null ? round2(summary.maxSpeedMps * 3.6) : null,
      vs_prev_day_pct: summary.vsPrevDayPct,
      vs_median_7d_pct: summary.vsMedian7dPct,
    },
    hourly_distance_m: summary.hourlyDistanceM,
    alerts: summary.alerts,
    summary_text: summary.summaryText,
    disclaimer: NON_MEDICAL_DISCLAIMER,
  };
}

export class HamwheelService {
  constructor(
    private readonly repo: TelemetryRepository,
    private readonly config: AppConfig,
  ) {}

  async ingestBins(
    rawPayload: unknown,
    payloadBytes: number,
    authHeader: string | null | undefined,
    recvEpochMs: number = Date.now(),
  ): Promise<BinsIngestResponse> {
    validatePayloadSize(payloadBytes);
    const req = validateBinsPayload(rawPayload);
    verifyDeviceAuth(authHeader, req.device_id, this.config.deviceTokens);

    const normalizedBins = reconstructBins(req.device_id, req.now_ms, req.bins, recvEpochMs);
    const recvTs = Math.floor(recvEpochMs / 1000);

    const { accepted, duplicates } = await this.repo.ingestBinsBatch({
      device: {
        deviceId: req.device_id,
        fwVersion: req.fw ?? null,
        trackDiameterMm: this.config.trackDiameterMm,
        timezone: this.config.timezone,
        dayCutoffHour: this.config.dayCutoffHour,
        seq: req.seq,
        recvTs,
      },
      bins: normalizedBins,
    });

    return {
      ack_seq: req.seq,
      accepted,
      duplicates,
    };
  }

  async ingestPulses(
    rawPayload: unknown,
    payloadBytes: number,
    authHeader: string | null | undefined,
    recvEpochMs: number = Date.now(),
  ): Promise<PulsesIngestResponse> {
    if (!this.config.enablePulsesApi) {
      throw new DomainError(
        'DISABLED',
        403,
        'POST /api/v1/pulses is disabled; set ENABLE_PULSES_API=true for local development',
      );
    }

    // Raw pulses endpoint accepts up to 5,000 items (larger than 32KB bins limit)
    validatePayloadSize(payloadBytes, 512 * 1024);
    const pulses = validatePulsesPayload(rawPayload);

    const deviceIds = new Set(pulses.map((p) => p.device_id));
    for (const deviceId of deviceIds) {
      verifyDeviceAuth(authHeader, deviceId, this.config.deviceTokens);
    }

    const folded = foldPulsesToBins(pulses, { recvEpochMs });

    let totalFoldedBins = 0;
    for (const bins of folded.binsByDevice.values()) {
      totalFoldedBins += bins.length;
    }
    if (totalFoldedBins > DEFAULT_MAX_FOLDED_BINS_PER_REQUEST) {
      throw new DomainError(
        'VALIDATION_ERROR',
        422,
        `Folded pulse batch exceeds ${DEFAULT_MAX_FOLDED_BINS_PER_REQUEST} minute bins limit`,
      );
    }

    const recvTs = Math.floor(recvEpochMs / 1000);

    let totalAccepted = 0;
    let totalDuplicates = 0;
    let totalBins = 0;

    for (const [deviceId, bins] of folded.binsByDevice.entries()) {
      totalBins += bins.length;
      const res = await this.repo.upsertFoldedBins({
        device: {
          deviceId,
          trackDiameterMm: this.config.trackDiameterMm,
          timezone: this.config.timezone,
          dayCutoffHour: this.config.dayCutoffHour,
          recvTs,
        },
        bins,
      });
      totalAccepted += res.accepted;
      totalDuplicates += res.duplicates;
    }

    return {
      accepted: totalAccepted,
      duplicates: totalDuplicates,
      bins: totalBins,
      pulses_processed: folded.pulsesProcessed,
      pulses_debounced: folded.pulsesDebounced,
    };
  }

  async getSummary(
    params: { day?: string; deviceId?: string; timezone?: string } = {},
    nowMs: number = Date.now(),
  ): Promise<DailySummaryResponse> {
    const device = await this.resolveDevice(params.deviceId);
    if (!device) {
      throw new DomainError('NOT_FOUND', 404, 'No registered devices found');
    }

    const trimmedTz = params.timezone?.trim();
    if (params.timezone !== undefined && !isValidTimeZone(trimmedTz)) {
      throw new DomainError('VALIDATION_ERROR', 400, `Invalid IANA timezone: ${params.timezone}`);
    }
    const effectiveTz = trimmedTz ?? device.timezone;
    const effectiveDevice = { ...device, timezone: effectiveTz };

    const nowSec = Math.floor(nowMs / 1000);
    const targetDay =
      params.day ?? getPreviousCompletedDay(nowSec, effectiveTz, device.dayCutoffHour);

    // Validate day format early
    const window = getLogicalDayWindow(targetDay, effectiveTz, device.dayCutoffHour);

    // Fast path: reuse stored daily_summaries when viewing in the device's configured timezone
    if (effectiveTz === device.timezone) {
      const stored = await this.repo.getDailySummary(device.deviceId, targetDay);
      if (stored) {
        return formatDailySummaryResponse(device, stored);
      }
    } else {
      // Alternate viewing timezone: only fall back to stored device-TZ rollup for days older
      // than retentionDays where raw minute bins have been purged.
      const retentionCutoffTs = nowSec - this.config.retentionDays * 86400;
      if (window.endTs <= retentionCutoffTs) {
        const targetBins = await this.repo.getBinsInRange(
          device.deviceId,
          window.startTs,
          window.endTs,
        );
        if (targetBins.length === 0) {
          const storedFallback = await this.repo.getDailySummary(device.deviceId, targetDay);
          if (storedFallback) {
            return formatDailySummaryResponse(device, storedFallback);
          }
        }
      }

      const computedRange = await this.computeSummariesInTimezone(
        device,
        effectiveTz,
        targetDay,
        8,
        nowSec,
      );
      const latest = computedRange[computedRange.length - 1];
      return formatDailySummaryResponse(effectiveDevice, latest.summary);
    }

    // Compute dynamically on-the-fly when cron hasn't persisted today's/target day's summary yet
    const [bins, prevDaySummary, baselineSummaries] = await Promise.all([
      this.repo.getBinsInRange(device.deviceId, window.startTs, window.endTs),
      this.repo.getDailySummary(device.deviceId, addCalendarDays(targetDay, -1)),
      this.repo.listRecentDailySummaries(device.deviceId, targetDay, 7),
    ]);

    const computed = computeDailySummary({
      deviceId: device.deviceId,
      day: targetDay,
      timezone: effectiveTz,
      dayCutoffHour: device.dayCutoffHour,
      trackDiameterMm: device.trackDiameterMm,
      bins,
      prevDaySummary,
      baselineSummaries,
      maxPlausibleSpeedMps: this.config.maxPlausibleSpeedMps,
      warmupDays: this.config.warmupDays,
      minCoverageBins: this.config.minCoverageBins,
      computedAt: nowSec,
    });

    const alerts = evaluateDailyAlerts({
      distanceM: computed.summary.distanceM,
      binCount: computed.summary.binCount,
      median7d: computed.median7d,
      qualifiedBaselineDays: computed.qualifiedBaselineDays,
      warmupDays: this.config.warmupDays,
      minCoverageBins: this.config.minCoverageBins,
      lowActivityRatio: this.config.lowActivityRatio,
      highSpikeRatio: this.config.highSpikeRatio,
      highSpikeMinDistanceM: this.config.highSpikeMinDistanceM,
    });

    return formatDailySummaryResponse(effectiveDevice, { ...computed.summary, alerts });
  }

  async getActivityTrend(
    params: { deviceId?: string; days?: number; timezone?: string } = {},
    nowMs: number = Date.now(),
  ): Promise<ActivityTrendResponse> {
    const days = params.days ?? TREND_DEFAULT_DAYS;
    if (
      typeof days !== 'number' ||
      !Number.isInteger(days) ||
      days < 1 ||
      days > TREND_MAX_DAYS
    ) {
      throw new DomainError(
        'VALIDATION_ERROR',
        400,
        `days must be an integer between 1 and ${TREND_MAX_DAYS}`,
      );
    }

    const trimmedTz = params.timezone?.trim();
    if (params.timezone !== undefined && !isValidTimeZone(trimmedTz)) {
      throw new DomainError('VALIDATION_ERROR', 400, `Invalid IANA timezone: ${params.timezone}`);
    }

    const device = await this.resolveDevice(params.deviceId);
    if (!device) {
      throw new DomainError(
        'NOT_FOUND',
        404,
        params.deviceId ? `Device not found: ${params.deviceId}` : 'No registered devices found',
      );
    }

    const effectiveTz = trimmedTz ?? device.timezone;
    const nowSec = Math.floor(nowMs / 1000);
    const endDay = getPreviousCompletedDay(nowSec, effectiveTz, device.dayCutoffHour);
    const startDay = addCalendarDays(endDay, -(days - 1));

    let trendDays: DailySummaryRecord[];
    if (effectiveTz === device.timezone) {
      trendDays = await this.resolveTrendSummariesInDeviceTimezone(
        device,
        startDay,
        endDay,
        days,
        nowSec,
      );
    } else {
      const computed = await this.computeSummariesInTimezone(
        device,
        effectiveTz,
        endDay,
        days + 7,
        nowSec,
      );
      trendDays = computed
        .map((entry) => entry.summary)
        .filter((s) => s.day >= startDay && s.day <= endDay && s.binCount > 0)
        .sort((a, b) => a.day.localeCompare(b.day));
    }

    return buildActivityTrendResponse({
      deviceId: device.deviceId,
      timezone: effectiveTz,
      daysRequested: days,
      startDay,
      endDay,
      days: trendDays.map(toTrendDay),
    });
  }

  async getHealth(authenticated: boolean, nowMs: number = Date.now()): Promise<HealthResponse> {
    if (!authenticated) {
      return { ok: true };
    }

    const nowSec = Math.floor(nowMs / 1000);
    const [devices, webhookQueue] = await Promise.all([
      this.repo.listDevices(),
      this.repo.getWebhookQueueStats(),
    ]);

    return {
      ok: true,
      timestamp: new Date(nowMs).toISOString(),
      devices: devices.map((d) => this.toHealthDeviceStatus(d, nowSec)),
      webhook_queue: webhookQueue,
    };
  }

  async getDashboardData(
    deviceId?: string,
    nowMs: number = Date.now(),
    timezoneOverride?: string,
  ): Promise<DashboardData> {
    const nowSec = Math.floor(nowMs / 1000);
    const allDevices = await this.repo.listDevices();
    const healthDevices = allDevices.map((d) => this.toHealthDeviceStatus(d, nowSec));

    if (allDevices.length === 0) {
      return {
        devices: [],
        selectedDevice: null,
        latestSummary: null,
        recentSummaries: [],
        median7dM: null,
        disclaimer: NON_MEDICAL_DISCLAIMER,
      };
    }

    const selected =
      (deviceId ? allDevices.find((d) => d.deviceId === deviceId) : allDevices[0]) ?? allDevices[0];
    const trimmedOverride = timezoneOverride?.trim();
    const effectiveTz =
      trimmedOverride && isValidTimeZone(trimmedOverride) ? trimmedOverride : selected.timezone;
    const selectedStatus = {
      ...this.toHealthDeviceStatus(selected, nowSec),
      timezone: effectiveTz,
    };

    if (effectiveTz === selected.timezone) {
      // Fast path: reuse persisted daily_summaries when viewing in the device's configured timezone.
      // Fetch up to 8 summaries so the chart baseline median (previous up to 7 days,
      // excluding the latest day) matches latestSummary.metrics.vs_median_7d_pct.
      const latestSummariesDesc = await this.repo.listLatestDailySummaries(selected.deviceId, 8);
      const recentSummaries = [...latestSummariesDesc.slice(0, 7)].reverse(); // oldest -> newest

      let latestSummary: DailySummaryResponse | null = null;
      if (latestSummariesDesc.length > 0) {
        latestSummary = formatDailySummaryResponse(selected, latestSummariesDesc[0]);
      } else {
        // Fallback if cron hasn't persisted any daily_summaries yet
        latestSummary = await this.getSummary(
          {
            deviceId: selected.deviceId,
            timezone: effectiveTz,
          },
          nowMs,
        );
      }

      const baselineCandidates = latestSummariesDesc.slice(1, 8);
      const qualified = baselineCandidates.filter((s) => s.binCount >= this.config.minCoverageBins);
      const median7dM =
        qualified.length >= this.config.warmupDays
          ? computeMedian(qualified.map((s) => s.distanceM))
          : null;

      return {
        devices: healthDevices,
        selectedDevice: selectedStatus,
        latestSummary,
        recentSummaries,
        median7dM: median7dM !== null ? round2(median7dM) : null,
        disclaimer: NON_MEDICAL_DISCLAIMER,
      };
    }

    // Alternate viewing timezone: compute latest completed day in effectiveTz + 13 preceding days
    // in a single getBinsInRange query so latest card, 7-day bar chart, 7-day median line,
    // vs_prev_day_pct, vs_median_7d_pct, anomaly alerts, and 24-hour heatmap all agree 100%.
    const effectiveDevice = { ...selected, timezone: effectiveTz };
    const latestDay = getPreviousCompletedDay(nowSec, effectiveTz, selected.dayCutoffHour);
    const computedRange = await this.computeSummariesInTimezone(
      selected,
      effectiveTz,
      latestDay,
      14,
      nowSec,
    );
    const latestEntry = computedRange[computedRange.length - 1];
    const recentSummaries = computedRange.slice(-7).map((entry) => entry.summary);
    const latestSummary = formatDailySummaryResponse(effectiveDevice, latestEntry.summary);

    return {
      devices: healthDevices,
      selectedDevice: selectedStatus,
      latestSummary,
      recentSummaries,
      median7dM: latestEntry.median7d,
      disclaimer: NON_MEDICAL_DISCLAIMER,
    };
  }

  async runDailyCron(
    options: { day?: string; nowMs?: number; fetchImpl?: typeof fetch } = {},
  ): Promise<CronRunResult> {
    const nowMs = options.nowMs ?? Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const fetchImpl = options.fetchImpl ?? fetch;

    const devices = await this.repo.listDevices();

    let summariesComputed = 0;
    let offlineAlertsTriggered = 0;
    let webhooksEnqueued = 0;

    for (const device of devices) {
      const targetDay =
        options.day ?? getPreviousCompletedDay(nowSec, device.timezone, device.dayCutoffHour);
      const window = getLogicalDayWindow(targetDay, device.timezone, device.dayCutoffHour);

      const [bins, prevDaySummary, baselineSummaries] = await Promise.all([
        this.repo.getBinsInRange(device.deviceId, window.startTs, window.endTs),
        this.repo.getDailySummary(device.deviceId, addCalendarDays(targetDay, -1)),
        this.repo.listRecentDailySummaries(device.deviceId, targetDay, 7),
      ]);

      const computed = computeDailySummary({
        deviceId: device.deviceId,
        day: targetDay,
        timezone: device.timezone,
        dayCutoffHour: device.dayCutoffHour,
        trackDiameterMm: device.trackDiameterMm,
        bins,
        prevDaySummary,
        baselineSummaries,
        maxPlausibleSpeedMps: this.config.maxPlausibleSpeedMps,
        warmupDays: this.config.warmupDays,
        minCoverageBins: this.config.minCoverageBins,
        computedAt: nowSec,
      });

      const alerts = evaluateDailyAlerts({
        distanceM: computed.summary.distanceM,
        binCount: computed.summary.binCount,
        median7d: computed.median7d,
        qualifiedBaselineDays: computed.qualifiedBaselineDays,
        warmupDays: this.config.warmupDays,
        minCoverageBins: this.config.minCoverageBins,
        lowActivityRatio: this.config.lowActivityRatio,
        highSpikeRatio: this.config.highSpikeRatio,
        highSpikeMinDistanceM: this.config.highSpikeMinDistanceM,
      });

      const offlineEval = evaluateOfflineStatus(device, nowSec, {
        offlineThresholdMin: this.config.offlineThresholdMin,
        quietHoursStart: this.config.quietHoursStart,
        quietHoursEnd: this.config.quietHoursEnd,
        timezone: device.timezone,
      });

      if (offlineEval.shouldAlert) {
        offlineAlertsTriggered += 1;
        alerts.push({
          code: 'offline',
          severity: 'warning',
          message: `No telemetry received for ${offlineEval.minutesSinceLastSeen ?? 0} minutes.`,
          details: {
            minutes_since_last_seen: offlineEval.minutesSinceLastSeen,
            last_recv_ts: device.lastRecvTs,
          },
        });
        await this.repo.updateDeviceOfflineAlertTs(device.deviceId, nowSec);
      }

      const summaryEvent: WebhookEventPayload = {
        event: 'daily_summary',
        generated_at: new Date(nowMs).toISOString(),
        device_id: sanitizeUntrustedLabel(device.deviceId, 64),
        device_label: sanitizeUntrustedLabel(device.label || device.deviceId, 24),
        day: targetDay,
        timezone: device.timezone,
        metrics: {
          total_rev: computed.summary.totalRev,
          distance_m: computed.summary.distanceM,
          active_minutes: computed.summary.activeMinutes,
          session_count: computed.summary.sessionCount,
          max_speed_mps:
            computed.summary.maxSpeedMps !== null ? round2(computed.summary.maxSpeedMps) : null,
          max_speed_kmh:
            computed.summary.maxSpeedMps !== null ? round2(computed.summary.maxSpeedMps * 3.6) : null,
          vs_prev_day_pct: computed.summary.vsPrevDayPct,
          vs_median_7d_pct: computed.summary.vsMedian7dPct,
        },
        alerts,
        summary_text: null,
        disclaimer: NON_MEDICAL_DISCLAIMER,
      };

      const llmText = await generateLlmSummary(this.config, summaryEvent, fetchImpl);
      summaryEvent.summary_text = llmText;

      const finalSummary: DailySummaryRecord = {
        ...computed.summary,
        alerts,
        summaryText: llmText,
      };

      await this.repo.upsertDailySummary(finalSummary);
      summariesComputed += 1;

      if (this.config.webhookUrl) {
        const enqueued = await this.repo.enqueueWebhook({
          dedupeKey: `daily:${device.deviceId}:${targetDay}`,
          payloadJson: JSON.stringify(summaryEvent),
          nowSec,
        });
        if (enqueued) webhooksEnqueued += 1;
      }
    }

    // Flush pending webhooks (single attempt per row per cron tick)
    let webhooksSent = 0;
    let webhooksFailed = 0;
    if (this.config.webhookUrl) {
      const pending = await this.repo.listPendingWebhooks(this.config.webhookMaxAttempts, 10);
      for (const item of pending) {
        let parsedEvent: WebhookEventPayload;
        try {
          parsedEvent = JSON.parse(item.payloadJson) as WebhookEventPayload;
        } catch {
          await this.repo.markWebhookAttemptFailed(
            item.id,
            'Corrupted payload_json',
            this.config.webhookMaxAttempts,
          );
          webhooksFailed += 1;
          continue;
        }

        const delivery = await deliverWebhook(this.config, parsedEvent, fetchImpl);
        if (delivery.ok) {
          await this.repo.markWebhookSent(item.id, nowSec);
          webhooksSent += 1;
        } else {
          await this.repo.markWebhookAttemptFailed(
            item.id,
            delivery.error ?? 'Unknown delivery error',
            this.config.webhookMaxAttempts,
          );
          webhooksFailed += 1;
        }
      }
    }

    // Purge raw bins older than retentionDays (chunked <= 2000 rows)
    const cutoffTs = nowSec - this.config.retentionDays * 86400;
    const binsPurged = await this.repo.purgeOldBins(cutoffTs, DEFAULT_PURGE_CHUNK_LIMIT);

    return {
      ok: true,
      day: options.day ?? null,
      processed_devices: devices.length,
      summaries_computed: summariesComputed,
      offline_alerts_triggered: offlineAlertsTriggered,
      webhooks_enqueued: webhooksEnqueued,
      webhooks_sent: webhooksSent,
      webhooks_failed: webhooksFailed,
      bins_purged: binsPurged,
    };
  }

  private async computeSummariesInTimezone(
    device: DeviceRecord,
    effectiveTz: string,
    endDay: string,
    numDays: number,
    nowSec: number,
  ): Promise<Array<{ summary: DailySummaryRecord; median7d: number | null }>> {
    const days: string[] = [];
    for (let offset = -(numDays - 1); offset <= 0; offset++) {
      days.push(addCalendarDays(endDay, offset));
    }

    const windows = days.map((day) =>
      getLogicalDayWindow(day, effectiveTz, device.dayCutoffHour),
    );
    const allBins = await this.repo.getBinsInRange(
      device.deviceId,
      windows[0].startTs,
      windows[windows.length - 1].endTs,
    );

    const binsByDay: NormalizedBin[][] = windows.map(() => []);
    let cursor = 0;
    for (let i = 0; i < windows.length; i++) {
      const win = windows[i];
      while (cursor < allBins.length && allBins[cursor].binEndTs <= win.startTs) {
        cursor += 1;
      }
      while (cursor < allBins.length && allBins[cursor].binEndTs <= win.endTs) {
        binsByDay[i].push(allBins[cursor]);
        cursor += 1;
      }
    }

    const results: Array<{ summary: DailySummaryRecord; median7d: number | null }> = [];
    for (let i = 0; i < days.length; i++) {
      const prevDaySummary = i > 0 ? results[i - 1].summary : null;
      const baselineSummaries: DailySummaryRecord[] = [];
      for (let j = i - 1; j >= Math.max(0, i - 7); j--) {
        baselineSummaries.push(results[j].summary);
      }

      const computed = computeDailySummary({
        deviceId: device.deviceId,
        day: days[i],
        timezone: effectiveTz,
        dayCutoffHour: device.dayCutoffHour,
        trackDiameterMm: device.trackDiameterMm,
        bins: binsByDay[i],
        prevDaySummary,
        baselineSummaries,
        maxPlausibleSpeedMps: this.config.maxPlausibleSpeedMps,
        warmupDays: this.config.warmupDays,
        minCoverageBins: this.config.minCoverageBins,
        computedAt: nowSec,
      });

      const alerts = evaluateDailyAlerts({
        distanceM: computed.summary.distanceM,
        binCount: computed.summary.binCount,
        median7d: computed.median7d,
        qualifiedBaselineDays: computed.qualifiedBaselineDays,
        warmupDays: this.config.warmupDays,
        minCoverageBins: this.config.minCoverageBins,
        lowActivityRatio: this.config.lowActivityRatio,
        highSpikeRatio: this.config.highSpikeRatio,
        highSpikeMinDistanceM: this.config.highSpikeMinDistanceM,
      });

      results.push({
        summary: { ...computed.summary, alerts },
        median7d: computed.median7d,
      });
    }

    return results;
  }

  private async resolveTrendSummariesInDeviceTimezone(
    device: DeviceRecord,
    startDay: string,
    endDay: string,
    days: number,
    nowSec: number,
  ): Promise<DailySummaryRecord[]> {
    const stored = await this.repo.listRecentDailySummaries(
      device.deviceId,
      addCalendarDays(endDay, 1),
      days + 7,
    );
    const storedByDay = new Map(stored.map((s) => [s.day, s]));

    const targetDays: string[] = [];
    for (let offset = -(days - 1); offset <= 0; offset++) {
      targetDays.push(addCalendarDays(endDay, offset));
    }

    const missingTargetDays = targetDays.filter((d) => !storedByDay.has(d));
    if (missingTargetDays.length === 0) {
      return targetDays
        .map((d) => storedByDay.get(d)!)
        .filter((s) => s.binCount > 0);
    }

    // Supplement un-cronned days from raw minute_bins in a single range query while
    // reusing persisted daily_summaries whenever available.
    const computeStartDay = addCalendarDays(missingTargetDays[0], -7);
    const computeEndDay = missingTargetDays[missingTargetDays.length - 1];
    const computeRangeDays: string[] = [];
    for (let cursorDay = computeStartDay; cursorDay <= computeEndDay; cursorDay = addCalendarDays(cursorDay, 1)) {
      computeRangeDays.push(cursorDay);
    }

    const uncachedDays = computeRangeDays.filter((d) => !storedByDay.has(d));
    const firstUncachedWin = getLogicalDayWindow(
      uncachedDays[0],
      device.timezone,
      device.dayCutoffHour,
    );
    const lastUncachedWin = getLogicalDayWindow(
      uncachedDays[uncachedDays.length - 1],
      device.timezone,
      device.dayCutoffHour,
    );
    const allBins = await this.repo.getBinsInRange(
      device.deviceId,
      firstUncachedWin.startTs,
      lastUncachedWin.endTs,
    );

    const windows = computeRangeDays.map((d) =>
      getLogicalDayWindow(d, device.timezone, device.dayCutoffHour),
    );
    const binsByDay: NormalizedBin[][] = windows.map(() => []);
    let binCursor = 0;
    for (let i = 0; i < windows.length; i++) {
      const win = windows[i];
      while (binCursor < allBins.length && allBins[binCursor].binEndTs <= win.startTs) {
        binCursor += 1;
      }
      while (binCursor < allBins.length && allBins[binCursor].binEndTs <= win.endTs) {
        binsByDay[i].push(allBins[binCursor]);
        binCursor += 1;
      }
    }

    const resolvedByDay = new Map<string, DailySummaryRecord>();
    for (let i = 0; i < computeRangeDays.length; i++) {
      const day = computeRangeDays[i];
      const persisted = storedByDay.get(day);
      if (persisted) {
        resolvedByDay.set(day, persisted);
        continue;
      }

      const prevDayKey = addCalendarDays(day, -1);
      const prevDaySummary = resolvedByDay.get(prevDayKey) ?? storedByDay.get(prevDayKey) ?? null;
      const baselineSummaries: DailySummaryRecord[] = [];
      for (let offset = 1; offset <= 7; offset++) {
        const baseKey = addCalendarDays(day, -offset);
        const base = resolvedByDay.get(baseKey) ?? storedByDay.get(baseKey);
        if (base) {
          baselineSummaries.push(base);
        }
      }

      const computed = computeDailySummary({
        deviceId: device.deviceId,
        day,
        timezone: device.timezone,
        dayCutoffHour: device.dayCutoffHour,
        trackDiameterMm: device.trackDiameterMm,
        bins: binsByDay[i],
        prevDaySummary,
        baselineSummaries,
        maxPlausibleSpeedMps: this.config.maxPlausibleSpeedMps,
        warmupDays: this.config.warmupDays,
        minCoverageBins: this.config.minCoverageBins,
        computedAt: nowSec,
      });

      const alerts = evaluateDailyAlerts({
        distanceM: computed.summary.distanceM,
        binCount: computed.summary.binCount,
        median7d: computed.median7d,
        qualifiedBaselineDays: computed.qualifiedBaselineDays,
        warmupDays: this.config.warmupDays,
        minCoverageBins: this.config.minCoverageBins,
        lowActivityRatio: this.config.lowActivityRatio,
        highSpikeRatio: this.config.highSpikeRatio,
        highSpikeMinDistanceM: this.config.highSpikeMinDistanceM,
      });

      resolvedByDay.set(day, { ...computed.summary, alerts });
    }

    const result: DailySummaryRecord[] = [];
    for (const day of targetDays) {
      const summary = storedByDay.get(day) ?? resolvedByDay.get(day);
      if (summary && summary.binCount > 0) {
        result.push(summary);
      }
    }
    return result;
  }

  private async resolveDevice(deviceId?: string): Promise<DeviceRecord | null> {
    if (deviceId) {
      return this.repo.getDevice(deviceId);
    }
    const devices = await this.repo.listDevices();
    return devices[0] ?? null;
  }

  private toHealthDeviceStatus(device: DeviceRecord, nowSec: number): HealthDeviceStatus {
    const offlineEval = evaluateOfflineStatus(device, nowSec, {
      offlineThresholdMin: this.config.offlineThresholdMin,
      quietHoursStart: this.config.quietHoursStart,
      quietHoursEnd: this.config.quietHoursEnd,
      timezone: device.timezone,
    });
    return {
      device_id: device.deviceId,
      label: device.label || device.deviceId,
      fw_version: device.fwVersion,
      last_seq: device.lastSeq,
      last_recv_ts: device.lastRecvTs,
      offline: offlineEval.isOffline,
      minutes_since_last_seen: offlineEval.minutesSinceLastSeen,
      track_diameter_mm: device.trackDiameterMm,
      timezone: device.timezone,
      day_cutoff_hour: device.dayCutoffHour,
    };
  }
}

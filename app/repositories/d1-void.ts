import { and, asc, count, db, desc, eq, gt, lt, lte, sql, type BatchItem } from 'void/db';
import type {
  IngestBinsBatchInput,
  TelemetryRepository,
  UpsertFoldedBinsInput,
} from '../core/repository.js';
import type {
  AlertItem,
  DailySummaryRecord,
  DeviceRecord,
  NormalizedBin,
  WebhookQueueItem,
  WebhookQueueStats,
  WebhookStatus,
} from '../core/types.js';
import { dailySummaries, devices, minuteBins, webhookQueue } from '../db/schema.js';

// D1 enforces a maximum of 100 bound parameters per SQL statement.
// minute_bins has 4 columns, so 20 rows = 80 params per INSERT statement.
const BIN_INSERT_CHUNK_SIZE = 20;

function mapDeviceRow(row: typeof devices.$inferSelect): DeviceRecord {
  return {
    deviceId: row.deviceId,
    label: row.label,
    fwVersion: row.fwVersion,
    trackDiameterMm: row.trackDiameterMm,
    timezone: row.timezone,
    dayCutoffHour: row.dayCutoffHour,
    lastSeq: row.lastSeq,
    lastRecvTs: row.lastRecvTs,
    lastOfflineAlertTs: row.lastOfflineAlertTs,
    createdAt: row.createdAt,
  };
}

function parseJsonArray<T>(raw: string, fallback: T[]): T[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function mapSummaryRow(row: typeof dailySummaries.$inferSelect): DailySummaryRecord {
  return {
    deviceId: row.deviceId,
    day: row.day,
    totalRev: row.totalRev,
    distanceM: row.distanceM,
    activeMinutes: row.activeMinutes,
    sessionCount: row.sessionCount,
    maxSpeedMps: row.maxSpeedMps,
    binCount: row.binCount,
    vsPrevDayPct: row.vsPrevDayPct,
    vsMedian7dPct: row.vsMedian7dPct,
    hourlyDistanceM: parseJsonArray<number>(row.hourlyDistanceJson, new Array<number>(24).fill(0)),
    alerts: parseJsonArray<AlertItem>(row.alertsJson, []),
    summaryText: row.summaryText,
    computedAt: row.computedAt,
  };
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export class VoidD1TelemetryRepository implements TelemetryRepository {
  async getDevice(deviceId: string): Promise<DeviceRecord | null> {
    const rows = await db
      .select()
      .from(devices)
      .where(eq(devices.deviceId, deviceId))
      .limit(1);
    return rows[0] ? mapDeviceRow(rows[0]) : null;
  }

  async listDevices(): Promise<DeviceRecord[]> {
    const rows = await db.select().from(devices).orderBy(asc(devices.deviceId));
    return rows.map(mapDeviceRow);
  }

  async ingestBinsBatch(
    input: IngestBinsBatchInput,
  ): Promise<{ accepted: number; duplicates: number }> {
    const { device, bins } = input;

    const deviceUpsert = db
      .insert(devices)
      .values({
        deviceId: device.deviceId,
        label: device.deviceId,
        fwVersion: device.fwVersion ?? null,
        trackDiameterMm: device.trackDiameterMm,
        timezone: device.timezone,
        dayCutoffHour: device.dayCutoffHour,
        lastSeq: device.seq,
        lastRecvTs: device.recvTs,
        lastOfflineAlertTs: null,
        createdAt: device.recvTs,
      })
      .onConflictDoUpdate({
        target: devices.deviceId,
        set: {
          fwVersion:
            device.fwVersion !== undefined && device.fwVersion !== null
              ? device.fwVersion
              : sql`${devices.fwVersion}`,
          lastSeq: device.seq,
          lastRecvTs: device.recvTs,
        },
      });

    const binChunks = chunkArray(bins, BIN_INSERT_CHUNK_SIZE);
    const binStatements = binChunks.map((chunk) =>
      db
        .insert(minuteBins)
        .values(
          chunk.map((b) => ({
            deviceId: b.deviceId,
            binEndTs: b.binEndTs,
            rev: b.rev,
            minDtMs: b.minDtMs,
          })),
        )
        .onConflictDoNothing()
        .returning({ binEndTs: minuteBins.binEndTs }),
    );

    const batchItems: [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]] = [
      deviceUpsert,
      ...binStatements,
    ];

    const results = await db.batch(batchItems);
    let accepted = 0;
    for (let i = 1; i < results.length; i++) {
      const inserted = results[i] as Array<{ binEndTs: number }>;
      accepted += Array.isArray(inserted) ? inserted.length : 0;
    }

    return {
      accepted,
      duplicates: Math.max(0, bins.length - accepted),
    };
  }

  async upsertFoldedBins(
    input: UpsertFoldedBinsInput,
  ): Promise<{ accepted: number; duplicates: number }> {
    const { device, bins } = input;
    const deviceUpsert = db
      .insert(devices)
      .values({
        deviceId: device.deviceId,
        label: device.deviceId,
        fwVersion: null,
        trackDiameterMm: device.trackDiameterMm,
        timezone: device.timezone,
        dayCutoffHour: device.dayCutoffHour,
        lastSeq: 0,
        lastRecvTs: device.recvTs,
        lastOfflineAlertTs: null,
        createdAt: device.recvTs,
      })
      .onConflictDoUpdate({
        target: devices.deviceId,
        set: {
          lastRecvTs: device.recvTs,
        },
      });

    if (bins.length === 0) {
      await deviceUpsert;
      return { accepted: 0, duplicates: 0 };
    }

    const binChunks = chunkArray(bins, BIN_INSERT_CHUNK_SIZE);
    const upsertStatements = binChunks.map((chunk) =>
      db
        .insert(minuteBins)
        .values(
          chunk.map((b) => ({
            deviceId: b.deviceId,
            binEndTs: b.binEndTs,
            rev: b.rev,
            minDtMs: b.minDtMs,
          })),
        )
        .onConflictDoUpdate({
          target: [minuteBins.deviceId, minuteBins.binEndTs],
          set: {
            rev: sql`excluded.rev`,
            minDtMs: sql`excluded.min_dt_ms`,
          },
        }),
    );

    const batchItems: [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]] = [
      deviceUpsert,
      ...upsertStatements,
    ];
    await db.batch(batchItems);

    return { accepted: bins.length, duplicates: 0 };
  }

  async getBinsInRange(
    deviceId: string,
    startTsExclusive: number,
    endTsInclusive: number,
  ): Promise<NormalizedBin[]> {
    const rows = await db
      .select()
      .from(minuteBins)
      .where(
        and(
          eq(minuteBins.deviceId, deviceId),
          gt(minuteBins.binEndTs, startTsExclusive),
          lte(minuteBins.binEndTs, endTsInclusive),
        ),
      )
      .orderBy(asc(minuteBins.binEndTs));

    return rows.map((r) => ({
      deviceId: r.deviceId,
      binEndTs: r.binEndTs,
      rev: r.rev,
      minDtMs: r.minDtMs,
    }));
  }

  async getDailySummary(deviceId: string, day: string): Promise<DailySummaryRecord | null> {
    const rows = await db
      .select()
      .from(dailySummaries)
      .where(and(eq(dailySummaries.deviceId, deviceId), eq(dailySummaries.day, day)))
      .limit(1);
    return rows[0] ? mapSummaryRow(rows[0]) : null;
  }

  async listRecentDailySummaries(
    deviceId: string,
    beforeDayExclusive: string,
    limit: number,
  ): Promise<DailySummaryRecord[]> {
    const rows = await db
      .select()
      .from(dailySummaries)
      .where(and(eq(dailySummaries.deviceId, deviceId), lt(dailySummaries.day, beforeDayExclusive)))
      .orderBy(desc(dailySummaries.day))
      .limit(limit);
    return rows.map(mapSummaryRow);
  }

  async listLatestDailySummaries(deviceId: string, limit: number): Promise<DailySummaryRecord[]> {
    const rows = await db
      .select()
      .from(dailySummaries)
      .where(eq(dailySummaries.deviceId, deviceId))
      .orderBy(desc(dailySummaries.day))
      .limit(limit);
    return rows.map(mapSummaryRow);
  }

  async upsertDailySummary(summary: DailySummaryRecord): Promise<void> {
    await db
      .insert(dailySummaries)
      .values({
        deviceId: summary.deviceId,
        day: summary.day,
        totalRev: summary.totalRev,
        distanceM: summary.distanceM,
        activeMinutes: summary.activeMinutes,
        sessionCount: summary.sessionCount,
        maxSpeedMps: summary.maxSpeedMps,
        binCount: summary.binCount,
        vsPrevDayPct: summary.vsPrevDayPct,
        vsMedian7dPct: summary.vsMedian7dPct,
        hourlyDistanceJson: JSON.stringify(summary.hourlyDistanceM),
        alertsJson: JSON.stringify(summary.alerts),
        summaryText: summary.summaryText,
        computedAt: summary.computedAt,
      })
      .onConflictDoUpdate({
        target: [dailySummaries.deviceId, dailySummaries.day],
        set: {
          totalRev: summary.totalRev,
          distanceM: summary.distanceM,
          activeMinutes: summary.activeMinutes,
          sessionCount: summary.sessionCount,
          maxSpeedMps: summary.maxSpeedMps,
          binCount: summary.binCount,
          vsPrevDayPct: summary.vsPrevDayPct,
          vsMedian7dPct: summary.vsMedian7dPct,
          hourlyDistanceJson: JSON.stringify(summary.hourlyDistanceM),
          alertsJson: JSON.stringify(summary.alerts),
          summaryText: summary.summaryText,
          computedAt: summary.computedAt,
        },
      });
  }

  async updateDeviceOfflineAlertTs(deviceId: string, alertTs: number): Promise<void> {
    await db
      .update(devices)
      .set({ lastOfflineAlertTs: alertTs })
      .where(eq(devices.deviceId, deviceId));
  }

  async enqueueWebhook(input: {
    dedupeKey: string;
    payloadJson: string;
    nowSec: number;
  }): Promise<boolean> {
    const inserted = await db
      .insert(webhookQueue)
      .values({
        dedupeKey: input.dedupeKey,
        payloadJson: input.payloadJson,
        status: 'pending',
        attempts: 0,
        lastError: null,
        createdAt: input.nowSec,
        sentAt: null,
      })
      .onConflictDoNothing()
      .returning({ id: webhookQueue.id });
    return inserted.length > 0;
  }

  async listPendingWebhooks(maxAttempts: number, limit: number): Promise<WebhookQueueItem[]> {
    const rows = await db
      .select()
      .from(webhookQueue)
      .where(and(eq(webhookQueue.status, 'pending'), lt(webhookQueue.attempts, maxAttempts)))
      .orderBy(asc(webhookQueue.createdAt), asc(webhookQueue.id))
      .limit(limit);

    return rows.map((r) => ({
      id: r.id,
      dedupeKey: r.dedupeKey,
      payloadJson: r.payloadJson,
      status: r.status as WebhookStatus,
      attempts: r.attempts,
      lastError: r.lastError,
      createdAt: r.createdAt,
      sentAt: r.sentAt,
    }));
  }

  async markWebhookSent(id: number, sentAt: number): Promise<void> {
    await db
      .update(webhookQueue)
      .set({
        status: 'sent',
        attempts: sql`${webhookQueue.attempts} + 1`,
        sentAt,
        lastError: null,
      })
      .where(eq(webhookQueue.id, id));
  }

  async markWebhookAttemptFailed(
    id: number,
    error: string,
    maxAttempts: number,
  ): Promise<void> {
    const truncated = error.slice(0, 500);
    await db
      .update(webhookQueue)
      .set({
        attempts: sql`${webhookQueue.attempts} + 1`,
        lastError: truncated,
        status: sql`CASE WHEN ${webhookQueue.attempts} + 1 >= ${maxAttempts} THEN 'failed' ELSE 'pending' END`,
      })
      .where(eq(webhookQueue.id, id));
  }

  async getWebhookQueueStats(): Promise<WebhookQueueStats> {
    const rows = await db
      .select({
        status: webhookQueue.status,
        total: count(),
      })
      .from(webhookQueue)
      .groupBy(webhookQueue.status);

    const stats: WebhookQueueStats = { pending: 0, failed: 0, sent: 0 };
    for (const row of rows) {
      if (row.status === 'pending') stats.pending = Number(row.total);
      else if (row.status === 'failed') stats.failed = Number(row.total);
      else if (row.status === 'sent') stats.sent = Number(row.total);
    }
    return stats;
  }

  async purgeOldBins(olderThanTs: number, chunkLimit: number): Promise<number> {
    const res = await db.run(
      sql`DELETE FROM minute_bins WHERE rowid IN (SELECT rowid FROM minute_bins WHERE bin_end_ts < ${olderThanTs} LIMIT ${chunkLimit})`,
    );
    const meta = (res as { meta?: { changes?: number } }).meta;
    return typeof meta?.changes === 'number' ? meta.changes : 0;
  }
}

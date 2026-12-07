import type {
  IngestBinsBatchInput,
  TelemetryRepository,
  UpsertFoldedBinsInput,
} from '../core/repository.js';
import type {
  DailySummaryRecord,
  DeviceRecord,
  NormalizedBin,
  WebhookQueueItem,
  WebhookQueueStats,
} from '../core/types.js';

export class InMemoryTelemetryRepository implements TelemetryRepository {
  private readonly devices = new Map<string, DeviceRecord>();
  private readonly bins = new Map<string, Map<number, NormalizedBin>>();
  private readonly summaries = new Map<string, Map<string, DailySummaryRecord>>();
  private readonly webhooks: WebhookQueueItem[] = [];
  private readonly webhookDedupeKeys = new Set<string>();
  private nextWebhookId = 1;

  seedDevice(device: DeviceRecord): void {
    this.devices.set(device.deviceId, { ...device });
  }

  getAllWebhooks(): WebhookQueueItem[] {
    return this.webhooks.map((w) => ({ ...w }));
  }

  async getDevice(deviceId: string): Promise<DeviceRecord | null> {
    const dev = this.devices.get(deviceId);
    return dev ? { ...dev } : null;
  }

  async listDevices(): Promise<DeviceRecord[]> {
    return Array.from(this.devices.values())
      .sort((a, b) => a.deviceId.localeCompare(b.deviceId))
      .map((d) => ({ ...d }));
  }

  async ingestBinsBatch(
    input: IngestBinsBatchInput,
  ): Promise<{ accepted: number; duplicates: number }> {
    const { device, bins } = input;
    const existing = this.devices.get(device.deviceId);
    if (!existing) {
      this.devices.set(device.deviceId, {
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
      });
    } else {
      existing.fwVersion = device.fwVersion ?? existing.fwVersion;
      existing.lastSeq = device.seq;
      existing.lastRecvTs = device.recvTs;
    }

    let deviceBins = this.bins.get(device.deviceId);
    if (!deviceBins) {
      deviceBins = new Map<number, NormalizedBin>();
      this.bins.set(device.deviceId, deviceBins);
    }

    let accepted = 0;
    let duplicates = 0;
    for (const bin of bins) {
      if (deviceBins.has(bin.binEndTs)) {
        duplicates += 1;
      } else {
        deviceBins.set(bin.binEndTs, { ...bin });
        accepted += 1;
      }
    }

    return { accepted, duplicates };
  }

  async upsertFoldedBins(
    input: UpsertFoldedBinsInput,
  ): Promise<{ accepted: number; duplicates: number }> {
    const { device, bins } = input;
    const existing = this.devices.get(device.deviceId);
    if (!existing) {
      this.devices.set(device.deviceId, {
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
      });
    } else {
      existing.lastRecvTs = device.recvTs;
    }

    let deviceBins = this.bins.get(device.deviceId);
    if (!deviceBins) {
      deviceBins = new Map<number, NormalizedBin>();
      this.bins.set(device.deviceId, deviceBins);
    }

    let accepted = 0;
    let duplicates = 0;
    for (const bin of bins) {
      if (deviceBins.has(bin.binEndTs)) {
        duplicates += 1;
      } else {
        accepted += 1;
      }
      deviceBins.set(bin.binEndTs, { ...bin });
    }

    return { accepted, duplicates };
  }

  async getBinsInRange(
    deviceId: string,
    startTsExclusive: number,
    endTsInclusive: number,
  ): Promise<NormalizedBin[]> {
    const deviceBins = this.bins.get(deviceId);
    if (!deviceBins) return [];
    const rows: NormalizedBin[] = [];
    for (const bin of deviceBins.values()) {
      if (bin.binEndTs > startTsExclusive && bin.binEndTs <= endTsInclusive) {
        rows.push({ ...bin });
      }
    }
    rows.sort((a, b) => a.binEndTs - b.binEndTs);
    return rows;
  }

  async getDailySummary(deviceId: string, day: string): Promise<DailySummaryRecord | null> {
    const devSummaries = this.summaries.get(deviceId);
    const found = devSummaries?.get(day);
    return found ? structuredClone(found) : null;
  }

  async listRecentDailySummaries(
    deviceId: string,
    beforeDayExclusive: string,
    limit: number,
  ): Promise<DailySummaryRecord[]> {
    const devSummaries = this.summaries.get(deviceId);
    if (!devSummaries) return [];
    return Array.from(devSummaries.values())
      .filter((s) => s.day < beforeDayExclusive)
      .sort((a, b) => b.day.localeCompare(a.day))
      .slice(0, limit)
      .map((s) => structuredClone(s));
  }

  async listLatestDailySummaries(deviceId: string, limit: number): Promise<DailySummaryRecord[]> {
    const devSummaries = this.summaries.get(deviceId);
    if (!devSummaries) return [];
    return Array.from(devSummaries.values())
      .sort((a, b) => b.day.localeCompare(a.day))
      .slice(0, limit)
      .map((s) => structuredClone(s));
  }

  async upsertDailySummary(summary: DailySummaryRecord): Promise<void> {
    let devSummaries = this.summaries.get(summary.deviceId);
    if (!devSummaries) {
      devSummaries = new Map<string, DailySummaryRecord>();
      this.summaries.set(summary.deviceId, devSummaries);
    }
    devSummaries.set(summary.day, structuredClone(summary));
  }

  async updateDeviceOfflineAlertTs(deviceId: string, alertTs: number): Promise<void> {
    const dev = this.devices.get(deviceId);
    if (dev) {
      dev.lastOfflineAlertTs = alertTs;
    }
  }

  async enqueueWebhook(input: {
    dedupeKey: string;
    payloadJson: string;
    nowSec: number;
  }): Promise<boolean> {
    if (this.webhookDedupeKeys.has(input.dedupeKey)) {
      return false;
    }
    this.webhookDedupeKeys.add(input.dedupeKey);
    this.webhooks.push({
      id: this.nextWebhookId++,
      dedupeKey: input.dedupeKey,
      payloadJson: input.payloadJson,
      status: 'pending',
      attempts: 0,
      lastError: null,
      createdAt: input.nowSec,
      sentAt: null,
    });
    return true;
  }

  async listPendingWebhooks(maxAttempts: number, limit: number): Promise<WebhookQueueItem[]> {
    return this.webhooks
      .filter((w) => w.status === 'pending' && w.attempts < maxAttempts)
      .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)
      .slice(0, limit)
      .map((w) => ({ ...w }));
  }

  async markWebhookSent(id: number, sentAt: number): Promise<void> {
    const item = this.webhooks.find((w) => w.id === id);
    if (item) {
      item.status = 'sent';
      item.attempts += 1;
      item.sentAt = sentAt;
      item.lastError = null;
    }
  }

  async markWebhookAttemptFailed(
    id: number,
    error: string,
    maxAttempts: number,
  ): Promise<void> {
    const item = this.webhooks.find((w) => w.id === id);
    if (item) {
      item.attempts += 1;
      item.lastError = error.slice(0, 500);
      if (item.attempts >= maxAttempts) {
        item.status = 'failed';
      }
    }
  }

  async getWebhookQueueStats(): Promise<WebhookQueueStats> {
    let pending = 0;
    let failed = 0;
    let sent = 0;
    for (const w of this.webhooks) {
      if (w.status === 'pending') pending += 1;
      else if (w.status === 'failed') failed += 1;
      else if (w.status === 'sent') sent += 1;
    }
    return { pending, failed, sent };
  }

  async purgeOldBins(olderThanTs: number, chunkLimit: number): Promise<number> {
    const candidates: Array<{ deviceId: string; binEndTs: number }> = [];
    for (const [deviceId, devBins] of this.bins.entries()) {
      for (const binEndTs of devBins.keys()) {
        if (binEndTs < olderThanTs) {
          candidates.push({ deviceId, binEndTs });
        }
      }
    }
    const toDelete = candidates.slice(0, chunkLimit);
    for (const item of toDelete) {
      this.bins.get(item.deviceId)?.delete(item.binEndTs);
    }
    return toDelete.length;
  }
}

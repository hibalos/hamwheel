import type {
  DailySummaryRecord,
  DeviceRecord,
  NormalizedBin,
  WebhookQueueItem,
  WebhookQueueStats,
} from './types.js';

export interface IngestBinsBatchInput {
  device: {
    deviceId: string;
    fwVersion?: string | null;
    trackDiameterMm: number;
    timezone: string;
    dayCutoffHour: number;
    seq: number;
    recvTs: number;
  };
  bins: NormalizedBin[];
}

export interface UpsertFoldedBinsInput {
  device: {
    deviceId: string;
    trackDiameterMm: number;
    timezone: string;
    dayCutoffHour: number;
    recvTs: number;
  };
  bins: NormalizedBin[];
}

export interface TelemetryRepository {
  getDevice(deviceId: string): Promise<DeviceRecord | null>;
  listDevices(): Promise<DeviceRecord[]>;
  ingestBinsBatch(input: IngestBinsBatchInput): Promise<{ accepted: number; duplicates: number }>;
  upsertFoldedBins(input: UpsertFoldedBinsInput): Promise<{ accepted: number; duplicates: number }>;
  getBinsInRange(
    deviceId: string,
    startTsExclusive: number,
    endTsInclusive: number,
  ): Promise<NormalizedBin[]>;
  getDailySummary(deviceId: string, day: string): Promise<DailySummaryRecord | null>;
  listRecentDailySummaries(
    deviceId: string,
    beforeDayExclusive: string,
    limit: number,
  ): Promise<DailySummaryRecord[]>;
  listLatestDailySummaries(deviceId: string, limit: number): Promise<DailySummaryRecord[]>;
  upsertDailySummary(summary: DailySummaryRecord): Promise<void>;
  updateDeviceOfflineAlertTs(deviceId: string, alertTs: number): Promise<void>;
  enqueueWebhook(input: { dedupeKey: string; payloadJson: string; nowSec: number }): Promise<boolean>;
  listPendingWebhooks(maxAttempts: number, limit: number): Promise<WebhookQueueItem[]>;
  markWebhookSent(id: number, sentAt: number): Promise<void>;
  markWebhookAttemptFailed(id: number, error: string, maxAttempts: number): Promise<void>;
  getWebhookQueueStats(): Promise<WebhookQueueStats>;
  purgeOldBins(olderThanTs: number, chunkLimit: number): Promise<number>;
}

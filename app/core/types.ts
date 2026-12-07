export const DEFAULT_TRACK_DIAMETER_MM = 195.0;
export const DEFAULT_TIMEZONE = 'UTC';
export const DEFAULT_DAY_CUTOFF_HOUR = 0;
export const DEFAULT_DEBOUNCE_MS = 15;
export const DEFAULT_MAX_BINS_PER_REQUEST = 120;
export const DEFAULT_MAX_PAYLOAD_BYTES = 32 * 1024;
export const DEFAULT_MAX_PULSES_PER_REQUEST = 5000;
export const DEFAULT_MAX_FOLDED_BINS_PER_REQUEST = 900;
export const DEFAULT_FUTURE_GUARD_SEC = 60;
export const DEFAULT_MAX_PLAUSIBLE_SPEED_MPS = 5.0;
export const DEFAULT_SESSION_GAP_MIN = 5;
export const DEFAULT_WARMUP_DAYS = 3;
export const DEFAULT_MIN_COVERAGE_BINS = 720;
export const DEFAULT_LOW_ACTIVITY_RATIO = 0.3;
export const DEFAULT_HIGH_SPIKE_RATIO = 3.0;
export const DEFAULT_HIGH_SPIKE_MIN_DISTANCE_M = 50;
export const DEFAULT_OFFLINE_THRESHOLD_MIN = 30;
export const DEFAULT_RETENTION_DAYS = 90;
export const DEFAULT_PURGE_CHUNK_LIMIT = 2000;
export const DEFAULT_WEBHOOK_TIMEOUT_MS = 8000;
export const DEFAULT_WEBHOOK_MAX_ATTEMPTS = 5;
export const NON_MEDICAL_DISCLAIMER = 'For observation only; not a veterinary diagnosis.';
export const NON_MEDICAL_DISCLAIMER_JA =
  '※本データは観察の参考情報であり、獣医学的な診断ではありません。異変を感じた場合は獣医師にご相談ください。';

export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'DISABLED'
  | 'SERVICE_UNAVAILABLE';

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly status: number;

  constructor(code: ErrorCode, status: number, message: string) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = status;
  }
}

export interface BinInput {
  end_ms?: number;
  end_ts?: number;
  rev: number;
  min_dt_ms: number | null;
}

export interface BinsIngestRequest {
  v: number;
  device_id: string;
  fw?: string;
  seq: number;
  now_ms: number;
  bins: BinInput[];
}

export interface BinsIngestResponse {
  ack_seq: number;
  accepted: number;
  duplicates: number;
}

export interface PulseInput {
  device_id: string;
  t: string | number;
}

export interface PulsesIngestResponse {
  accepted: number;
  duplicates: number;
  bins: number;
  pulses_processed: number;
  pulses_debounced: number;
}

export interface NormalizedBin {
  deviceId: string;
  binEndTs: number;
  rev: number;
  minDtMs: number | null;
}

export interface DeviceRecord {
  deviceId: string;
  label: string;
  fwVersion: string | null;
  trackDiameterMm: number;
  timezone: string;
  dayCutoffHour: number;
  lastSeq: number;
  lastRecvTs: number | null;
  lastOfflineAlertTs: number | null;
  createdAt: number;
}

export type AlertCode = 'low_activity' | 'high_spike' | 'offline';

export interface AlertItem {
  code: AlertCode;
  severity: 'info' | 'warning';
  message: string;
  details?: Record<string, number | string | null>;
}

export interface DailyMetrics {
  total_rev: number;
  distance_m: number;
  active_minutes: number;
  session_count: number;
  max_speed_mps: number | null;
  max_speed_kmh: number | null;
  vs_prev_day_pct: number | null;
  vs_median_7d_pct: number | null;
}

export interface DailySummaryRecord {
  deviceId: string;
  day: string;
  totalRev: number;
  distanceM: number;
  activeMinutes: number;
  sessionCount: number;
  maxSpeedMps: number | null;
  binCount: number;
  vsPrevDayPct: number | null;
  vsMedian7dPct: number | null;
  hourlyDistanceM: number[];
  alerts: AlertItem[];
  summaryText: string | null;
  computedAt: number;
}

export interface DailySummaryResponse {
  device_id: string;
  day: string;
  timezone: string;
  window_start: string;
  window_end: string;
  metrics: DailyMetrics;
  hourly_distance_m: number[];
  alerts: AlertItem[];
  summary_text: string | null;
  disclaimer: string;
}

export type WebhookFormat = 'json' | 'discord' | 'slack' | 'ntfy';

export type WebhookLang = 'en' | 'ja';

export type WebhookStatus = 'pending' | 'sent' | 'failed';

export interface WebhookQueueItem {
  id: number;
  dedupeKey: string;
  payloadJson: string;
  status: WebhookStatus;
  attempts: number;
  lastError: string | null;
  createdAt: number;
  sentAt: number | null;
}

export interface WebhookEventPayload {
  event: 'daily_summary' | 'device_offline';
  generated_at: string;
  device_id: string;
  device_label: string;
  day?: string;
  timezone: string;
  metrics?: DailyMetrics;
  alerts: AlertItem[];
  summary_text?: string | null;
  minutes_since_last_seen?: number | null;
  disclaimer: string;
}

export interface HealthDeviceStatus {
  device_id: string;
  label: string;
  fw_version: string | null;
  last_seq: number;
  last_recv_ts: number | null;
  offline: boolean;
  minutes_since_last_seen: number | null;
  track_diameter_mm: number;
  timezone: string;
  day_cutoff_hour: number;
}

export interface WebhookQueueStats {
  pending: number;
  failed: number;
  sent: number;
}

export type HealthResponse =
  | { ok: true }
  | {
      ok: true;
      timestamp: string;
      devices: HealthDeviceStatus[];
      webhook_queue: WebhookQueueStats;
    };

export interface CronRunResult {
  ok: true;
  day: string | null;
  processed_devices: number;
  summaries_computed: number;
  offline_alerts_triggered: number;
  webhooks_enqueued: number;
  webhooks_sent: number;
  webhooks_failed: number;
  bins_purged: number;
}

export interface DashboardData {
  devices: HealthDeviceStatus[];
  selectedDevice: HealthDeviceStatus | null;
  latestSummary: DailySummaryResponse | null;
  recentSummaries: DailySummaryRecord[];
  median7dM: number | null;
  disclaimer: string;
}

export interface AppConfig {
  deviceTokens: Record<string, string>;
  viewerToken?: string;
  cronSecret?: string;
  allowDevCron: boolean;
  enablePulsesApi: boolean;
  timezone: string;
  dayCutoffHour: number;
  trackDiameterMm: number;
  retentionDays: number;
  warmupDays: number;
  minCoverageBins: number;
  maxPlausibleSpeedMps: number;
  lowActivityRatio: number;
  highSpikeRatio: number;
  highSpikeMinDistanceM: number;
  offlineThresholdMin: number;
  quietHoursStart?: number;
  quietHoursEnd?: number;
  webhookUrl?: string;
  webhookFormat: WebhookFormat;
  webhookLang: WebhookLang;
  webhookAuthToken?: string;
  webhookExtraHeader?: string;
  webhookSigningSecret?: string;
  webhookTimeoutMs: number;
  webhookMaxAttempts: number;
  llmEnabled: boolean;
  llmApiBaseUrl?: string;
  llmApiKey?: string;
  llmModel?: string;
}

export function createDefaultConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    deviceTokens: {},
    allowDevCron: false,
    enablePulsesApi: false,
    timezone: DEFAULT_TIMEZONE,
    dayCutoffHour: DEFAULT_DAY_CUTOFF_HOUR,
    trackDiameterMm: DEFAULT_TRACK_DIAMETER_MM,
    retentionDays: DEFAULT_RETENTION_DAYS,
    warmupDays: DEFAULT_WARMUP_DAYS,
    minCoverageBins: DEFAULT_MIN_COVERAGE_BINS,
    maxPlausibleSpeedMps: DEFAULT_MAX_PLAUSIBLE_SPEED_MPS,
    lowActivityRatio: DEFAULT_LOW_ACTIVITY_RATIO,
    highSpikeRatio: DEFAULT_HIGH_SPIKE_RATIO,
    highSpikeMinDistanceM: DEFAULT_HIGH_SPIKE_MIN_DISTANCE_M,
    offlineThresholdMin: DEFAULT_OFFLINE_THRESHOLD_MIN,
    webhookFormat: 'json',
    webhookLang: 'en',
    webhookTimeoutMs: DEFAULT_WEBHOOK_TIMEOUT_MS,
    webhookMaxAttempts: DEFAULT_WEBHOOK_MAX_ATTEMPTS,
    llmEnabled: false,
    ...overrides,
  };
}

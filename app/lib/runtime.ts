import { env } from 'void/env';
import { parseDeviceTokens } from '../core/auth.js';
import { HamwheelService } from '../core/service.js';
import { createDefaultConfig, type AppConfig, type WebhookFormat, type WebhookLang } from '../core/types.js';
import { VoidD1TelemetryRepository } from '../repositories/d1-void.js';

export function loadRuntimeConfig(): AppConfig {
  return createDefaultConfig({
    deviceTokens: parseDeviceTokens(env.DEVICE_TOKENS),
    viewerToken: env.VIEWER_TOKEN,
    cronSecret: env.CRON_SECRET,
    allowDevCron: env.ALLOW_DEV_CRON,
    enablePulsesApi: env.ENABLE_PULSES_API,
    timezone: env.TIMEZONE,
    dayCutoffHour: env.DAY_CUTOFF_HOUR,
    trackDiameterMm: env.TRACK_DIAMETER_MM,
    retentionDays: env.RETENTION_DAYS,
    warmupDays: env.WARMUP_DAYS,
    minCoverageBins: env.MIN_COVERAGE_BINS,
    maxPlausibleSpeedMps: env.MAX_PLAUSIBLE_SPEED_MPS,
    lowActivityRatio: env.LOW_ACTIVITY_RATIO,
    highSpikeRatio: env.HIGH_SPIKE_RATIO,
    highSpikeMinDistanceM: env.HIGH_SPIKE_MIN_DISTANCE_M,
    offlineThresholdMin: env.OFFLINE_THRESHOLD_MIN,
    quietHoursStart: env.QUIET_HOURS_START,
    quietHoursEnd: env.QUIET_HOURS_END,
    webhookUrl: env.WEBHOOK_URL,
    webhookFormat: env.WEBHOOK_FORMAT as WebhookFormat,
    webhookLang: env.WEBHOOK_LANG as WebhookLang,
    webhookAuthToken: env.WEBHOOK_AUTH_TOKEN,
    webhookExtraHeader: env.WEBHOOK_EXTRA_HEADER,
    webhookSigningSecret: env.WEBHOOK_SIGNING_SECRET,
    llmEnabled: env.LLM_ENABLED,
    llmApiBaseUrl: env.LLM_API_BASE_URL,
    llmApiKey: env.LLM_API_KEY,
    llmModel: env.LLM_MODEL,
  });
}

export function createRuntime(): { config: AppConfig; service: HamwheelService } {
  const config = loadRuntimeConfig();
  const repo = new VoidD1TelemetryRepository();
  const service = new HamwheelService(repo, config);
  return { config, service };
}

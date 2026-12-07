import { boolean, defineEnv, number, oneOf, string } from 'void/env';

export default defineEnv({
  // Auth & security (never put real secrets in defaults or git)
  DEVICE_TOKENS: string().optional(),
  VIEWER_TOKEN: string().optional(),
  CRON_SECRET: string().optional(),
  ALLOW_DEV_CRON: boolean().default(false),
  ENABLE_PULSES_API: boolean().default(false),

  // Generic wheel & logical-day defaults (0 = 00:00-24:00 all-day calendar window)
  TIMEZONE: string().default('UTC'),
  DAY_CUTOFF_HOUR: number().default(0),
  TRACK_DIAMETER_MM: number().default(195),
  RETENTION_DAYS: number().default(90),

  // Anomaly & baseline thresholds
  WARMUP_DAYS: number().default(3),
  MIN_COVERAGE_BINS: number().default(720),
  MAX_PLAUSIBLE_SPEED_MPS: number().default(5),
  LOW_ACTIVITY_RATIO: number().default(0.3),
  HIGH_SPIKE_RATIO: number().default(3),
  HIGH_SPIKE_MIN_DISTANCE_M: number().default(50),
  OFFLINE_THRESHOLD_MIN: number().default(30),
  QUIET_HOURS_START: number().optional(),
  QUIET_HOURS_END: number().optional(),

  // Generic Webhook notifications (optional)
  WEBHOOK_URL: string().optional(),
  WEBHOOK_FORMAT: oneOf(['json', 'discord', 'slack', 'ntfy'] as const).default('json'),
  WEBHOOK_LANG: oneOf(['en', 'ja'] as const).default('en'),
  WEBHOOK_AUTH_TOKEN: string().optional(),
  WEBHOOK_EXTRA_HEADER: string().optional(),
  WEBHOOK_SIGNING_SECRET: string().optional(),

  // Optional OpenAI-compatible LLM one-liner (default OFF)
  LLM_ENABLED: boolean().default(false),
  LLM_API_BASE_URL: string().optional(),
  LLM_API_KEY: string().optional(),
  LLM_MODEL: string().optional(),
});

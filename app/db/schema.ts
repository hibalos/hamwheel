import { index, integer, primaryKey, real, sqliteTable, text } from 'void/schema-d1';

export const devices = sqliteTable('devices', {
  deviceId: text('device_id').primaryKey(),
  label: text('label').notNull().default(''),
  fwVersion: text('fw_version'),
  trackDiameterMm: real('track_diameter_mm').notNull().default(195.0),
  timezone: text('timezone').notNull().default('UTC'),
  dayCutoffHour: integer('day_cutoff_hour').notNull().default(0),
  lastSeq: integer('last_seq').notNull().default(0),
  lastRecvTs: integer('last_recv_ts'),
  lastOfflineAlertTs: integer('last_offline_alert_ts'),
  createdAt: integer('created_at').notNull(),
});

export const minuteBins = sqliteTable(
  'minute_bins',
  {
    deviceId: text('device_id')
      .notNull()
      .references(() => devices.deviceId, { onDelete: 'cascade' }),
    binEndTs: integer('bin_end_ts').notNull(),
    rev: integer('rev').notNull(),
    minDtMs: integer('min_dt_ms'),
  },
  (table) => [
    primaryKey({ columns: [table.deviceId, table.binEndTs] }),
    index('idx_minute_bins_purge').on(table.binEndTs),
  ],
);

export const dailySummaries = sqliteTable(
  'daily_summaries',
  {
    deviceId: text('device_id')
      .notNull()
      .references(() => devices.deviceId, { onDelete: 'cascade' }),
    day: text('day').notNull(),
    totalRev: integer('total_rev').notNull(),
    distanceM: real('distance_m').notNull(),
    activeMinutes: integer('active_minutes').notNull(),
    sessionCount: integer('session_count').notNull(),
    maxSpeedMps: real('max_speed_mps'),
    binCount: integer('bin_count').notNull(),
    vsPrevDayPct: real('vs_prev_day_pct'),
    vsMedian7dPct: real('vs_median_7d_pct'),
    hourlyDistanceJson: text('hourly_distance_json').notNull(),
    alertsJson: text('alerts_json').notNull().default('[]'),
    summaryText: text('summary_text'),
    computedAt: integer('computed_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.deviceId, table.day] })],
);

export const webhookQueue = sqliteTable(
  'webhook_queue',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    dedupeKey: text('dedupe_key').notNull().unique(),
    payloadJson: text('payload_json').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    createdAt: integer('created_at').notNull(),
    sentAt: integer('sent_at'),
  },
  (table) => [index('idx_webhook_queue_status').on(table.status, table.createdAt)],
);

-- Hamwheel initial schema (standard SQLite DDL for Cloudflare D1 & local SQLite)

CREATE TABLE IF NOT EXISTS devices (
  device_id             TEXT PRIMARY KEY,
  label                 TEXT NOT NULL DEFAULT '',
  fw_version            TEXT,
  track_diameter_mm     REAL NOT NULL DEFAULT 195.0,
  timezone              TEXT NOT NULL DEFAULT 'UTC',
  day_cutoff_hour       INTEGER NOT NULL DEFAULT 0,
  last_seq              INTEGER NOT NULL DEFAULT 0,
  last_recv_ts          INTEGER,
  last_offline_alert_ts INTEGER,
  created_at            INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS minute_bins (
  device_id   TEXT NOT NULL REFERENCES devices(device_id) ON DELETE CASCADE,
  bin_end_ts  INTEGER NOT NULL,
  rev         INTEGER NOT NULL,
  min_dt_ms   INTEGER,
  PRIMARY KEY (device_id, bin_end_ts)
);

CREATE INDEX IF NOT EXISTS idx_minute_bins_purge ON minute_bins (bin_end_ts);

CREATE TABLE IF NOT EXISTS daily_summaries (
  device_id            TEXT NOT NULL REFERENCES devices(device_id) ON DELETE CASCADE,
  day                  TEXT NOT NULL,
  total_rev            INTEGER NOT NULL,
  distance_m           REAL NOT NULL,
  active_minutes       INTEGER NOT NULL,
  session_count        INTEGER NOT NULL,
  max_speed_mps        REAL,
  bin_count            INTEGER NOT NULL,
  vs_prev_day_pct      REAL,
  vs_median_7d_pct     REAL,
  hourly_distance_json TEXT NOT NULL,
  alerts_json          TEXT NOT NULL DEFAULT '[]',
  summary_text         TEXT,
  computed_at          INTEGER NOT NULL,
  PRIMARY KEY (device_id, day)
);

CREATE TABLE IF NOT EXISTS webhook_queue (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key   TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',
  attempts     INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT,
  created_at   INTEGER NOT NULL,
  sent_at      INTEGER
);

CREATE INDEX IF NOT EXISTS idx_webhook_queue_status ON webhook_queue (status, created_at);

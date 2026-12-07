# Protocol, Schema & Core Domain Specification (v1)

> **Status**: Implemented (v0.1.0 simulator-first; unverified on real hardware)  
> **Scope**: Board-agnostic HTTP/JSON protocol, shared SQLite/D1 schema, pure aggregation/anomaly logic, and generic Webhook / LLM notifications.  
> **Design goal**: Keep it minimal, generic, and easy to fork — no hardcoding to a single timezone, hamster wheel, or chat platform.

---

## 1. HTTP/JSON Protocol (v1)

- **Transport**: HTTPS (TLS 1.2+) in production; plain HTTP allowed for local dev (`http://127.0.0.1:5173`, `:8787`, `:8000`).
- **Encoding**: UTF-8, `application/json`.
- **No RTC/NTP required on devices**: Devices report monotonic uptime (`now_ms`, `end_ms`), and the server reconstructs wall-clock time on ingest.

### 1.1 Endpoints

| Method | Path | Purpose | Auth |
|---|---|---|---|
| `POST` | `/api/v1/bins` | Standard device upload (1-minute bins, batched on reconnect) | Device Bearer token |
| `POST` | `/api/v1/pulses` | Dev/simulator raw pulse upload (`ENABLE_PULSES_API=true` only) | Device Bearer token |
| `GET` | `/api/v1/summary` | Daily summary (`?day=YYYY-MM-DD&device_id=...&tz=...`) | Viewer Bearer / token |
| `GET` | `/api/v1/health` | Basic liveness (`{"ok":true}`), or device status when authenticated | Optional / Viewer |

### 1.2 Auth & Errors

- **Device auth**: `Authorization: Bearer <DEVICE_TOKEN>`. Map `device_id -> token` in server secrets (`DEVICE_TOKENS` JSON) using constant-time comparison. Return `401` if invalid, `403` if token doesn't match `device_id`.
- **Viewer auth**: `Authorization: Bearer <VIEWER_TOKEN>` (or simple cookie login for the tiny dashboard). Never pass tokens in URL query strings.
- **Error shape**:
  ```json
  { "error": { "code": "VALIDATION_ERROR", "message": "bins must have 1..120 items" } }
  ```
  - `400/422`: malformed JSON, invalid values, `bins.length > 120`, future timestamp (`> +60s`)
  - `413`: payload > `32 KB`
  - `503`: temporary DB/quota error (device keeps RAM buffer and retries with backoff)

### 1.3 `POST /api/v1/bins`

**Request** (max `120` bins / `32 KB` per request):
```json
{
  "v": 1,
  "device_id": "wheel-01",
  "fw": "0.1.0",
  "seq": 1234,
  "now_ms": 86400000,
  "bins": [
    { "end_ms": 86340000, "rev": 17, "min_dt_ms": 310 },
    { "end_ms": 86400000, "rev": 0,  "min_dt_ms": null }
  ]
}
```

- `seq`: monotonically increasing sequence number of the last bin in the batch (devices pop buffered bins `<= ack_seq`).
- `now_ms`, `end_ms`: 64-bit monotonic uptime in ms (`0 <= end_ms <= now_ms`). Devices **must** sample fresh `now_ms` on retry.
- `end_ts` (optional, UTC epoch seconds): accepted for simulators, NTP-capable devices, or serial bridges; overrides `end_ms` reconstruction when present.
- `rev`: revolutions in that 60s window (`>= 0`).
- `min_dt_ms`: shortest inter-pulse interval in ms (`1..60000`) or `null` when `rev == 0` or on an isolated pulse after >60s idle.

**Response (`200 OK`)**:
```json
{ "ack_seq": 1234, "accepted": 2, "duplicates": 0 }
```

### 1.4 Timestamp Reconstruction & Idempotency

Simple, predictable rules:

1. Compute wall-clock bin end:
   - If `bin.end_ts` is given: `abs_end_ms = bin.end_ts * 1000`.
   - Otherwise: `abs_end_ms = recv_epoch_ms - (now_ms - bin.end_ms)`.
2. Round to nearest minute boundary (UTC epoch seconds, multiple of 60):
   - `bin_end_ts = Math.round(abs_end_ms / 60000) * 60`.
   - If consecutive bins in the same batch (`end_ms - prev_end_ms >= 55000`) collide on the same rounded minute due to jitter, advance the second by `+60s`.
3. **Idempotency**:
   - `PRIMARY KEY (device_id, bin_end_ts)` with `INSERT ... ON CONFLICT DO NOTHING`.
   - Re-sent batches, reordered uploads, and device reboots (where `now_ms`/`seq` reset to 0) all stay safe without duplicate counting.
   - All inserts + checkpoint update run in a single `db.batch()` (atomic in D1 and SQLite).

### 1.5 `POST /api/v1/pulses` (Dev / Simulator Only)

Accepts an array of `{ "device_id": "sim-01", "t": "2026-12-08T01:23:45.678Z" }` (up to 5,000 items), applies 15 ms debounce, folds into 1-minute bins, and upserts into `minute_bins`. Disabled in production by default (`ENABLE_PULSES_API=false`).

### 1.6 `GET /api/v1/summary?day=YYYY-MM-DD&tz=...`

Optional `?tz=<IANA>` (e.g., `?tz=Asia/Tokyo`) overrides the display timezone on the fly for window formatting and hourly heatmap projection.

```json
{
  "device_id": "wheel-01",
  "day": "2026-12-07",
  "timezone": "Asia/Tokyo",
  "window_start": "2026-12-07T00:00:00+09:00",
  "window_end": "2026-12-08T00:00:00+09:00",
  "metrics": {
    "total_rev": 4120,
    "distance_m": 2523.96,
    "active_minutes": 94,
    "session_count": 7,
    "max_speed_mps": 1.98,
    "max_speed_kmh": 7.13,
    "vs_prev_day_pct": 92.1,
    "vs_median_7d_pct": 95.9
  },
  "hourly_distance_m": [0, 0, "... 24 numbers starting at day_cutoff_hour ..."],
  "alerts": [],
  "summary_text": null,
  "disclaimer": "For observation only; not a veterinary diagnosis."
}
```

### 1.7 USB Serial Line Format (Optional: micro:bit / Wired Sensors)

For boards without Wi-Fi (forwarded by `tools/serial_bridge.py` to `/api/v1/bins`):
- Device → Bridge: `B,<seq>,<end_ms>,<rev>,<min_dt_ms>` (`-` for `null`), optional startup line `H,<now_ms>,<fw>`.
- Bridge → Device: `ACK,<seq>` after the backend returns `200 OK`.

---

## 2. Shared Database Schema (Cloudflare D1 / SQLite)

Standard SQLite DDL so the exact same migrations work on Cloudflare D1 (`void/db`) and any local SQLite self-host. Keep indexes minimal to stay well inside D1 Free tier limits (1 device = ~1,440 bins/day).

```sql
-- Registered devices and per-wheel settings
CREATE TABLE IF NOT EXISTS devices (
  device_id            TEXT PRIMARY KEY,
  label                TEXT NOT NULL DEFAULT '',
  fw_version           TEXT,
  track_diameter_mm    REAL NOT NULL DEFAULT 195.0, -- running surface inner diameter
  timezone             TEXT NOT NULL DEFAULT 'UTC',
  day_cutoff_hour      INTEGER NOT NULL DEFAULT 0, -- 00:00 to 24:00 (all-day default; set 12 for noon-to-noon)
  last_seq             INTEGER NOT NULL DEFAULT 0,
  last_recv_ts         INTEGER,
  last_offline_alert_ts INTEGER,
  created_at           INTEGER NOT NULL
);

-- Raw 1-minute telemetry bins (retained for RETENTION_DAYS, default 90)
CREATE TABLE IF NOT EXISTS minute_bins (
  device_id   TEXT NOT NULL REFERENCES devices(device_id) ON DELETE CASCADE,
  bin_end_ts  INTEGER NOT NULL, -- UTC epoch seconds (multiple of 60)
  rev         INTEGER NOT NULL,
  min_dt_ms   INTEGER,          -- NULL when rev = 0 or isolated pulse
  PRIMARY KEY (device_id, bin_end_ts)
);

CREATE INDEX IF NOT EXISTS idx_minute_bins_purge ON minute_bins (bin_end_ts);

-- Pre-computed daily rollups (kept indefinitely; read by dashboard & 7-day baseline)
CREATE TABLE IF NOT EXISTS daily_summaries (
  device_id            TEXT NOT NULL REFERENCES devices(device_id) ON DELETE CASCADE,
  day                  TEXT NOT NULL, -- 'YYYY-MM-DD' (logical day start date)
  total_rev            INTEGER NOT NULL,
  distance_m           REAL NOT NULL,
  active_minutes       INTEGER NOT NULL,
  session_count        INTEGER NOT NULL,
  max_speed_mps        REAL,
  bin_count            INTEGER NOT NULL,
  vs_prev_day_pct      REAL,
  vs_median_7d_pct     REAL,
  hourly_distance_json TEXT NOT NULL, -- JSON array of 24 numbers
  alerts_json          TEXT NOT NULL DEFAULT '[]',
  summary_text         TEXT,          -- optional LLM one-liner
  computed_at          INTEGER NOT NULL,
  PRIMARY KEY (device_id, day)
);

-- Simple webhook retry queue (retried on next Cron; no in-request retry loops)
CREATE TABLE IF NOT EXISTS webhook_queue (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key   TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending', -- pending | sent | failed
  attempts     INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT,
  created_at   INTEGER NOT NULL,
  sent_at      INTEGER
);

CREATE INDEX IF NOT EXISTS idx_webhook_queue_status ON webhook_queue (status, created_at);
```

**Retention & Free-tier hygiene**:
- Every query filters by `(device_id, bin_end_ts)` or `(device_id, day)` — no full-table scans.
- Daily Cron deletes raw bins older than `RETENTION_DAYS` (default `90`) in chunks of at most `2000` rows (`rowid IN (SELECT rowid FROM minute_bins WHERE bin_end_ts < ? LIMIT 2000)`).

---

## 3. Core Domain Logic (Pure Functions)

All calculations live in framework-free pure functions (`app/core/`) so they are trivial to unit-test and port.

### 3.1 Logical Day & Metrics

- **Logical day (`day = YYYY-MM-DD`)**: `day {day_cutoff_hour}:00` to `(day + 1) {day_cutoff_hour}:00` in the configured IANA `timezone` (default `DAY_CUTOFF_HOUR=0` for an all-day `00:00–24:00` window; optionally set `12` for noon-to-noon nocturnal grouping or `9` for morning reports).
- **Distance**: `total_rev * Math.PI * (track_diameter_mm / 1000)` (note: `track_diameter_mm` is the *inner running track diameter*, not the outer wheel shell).
- **Active minutes**: count of bins with `rev >= 1`.
- **Sessions**: group active bins; start a new session when the gap of inactive minutes is `>= 5` minutes.
- **Max speed**: `circumference_m * 1000 / min(valid min_dt_ms)`. Ignore impossible glitches faster than `MAX_PLAUSIBLE_SPEED_MPS` (default `5.0 m/s`).
- **Hourly heatmap**: 24-element array indexed `0..23` starting from `day_cutoff_hour` (`(local_hour - day_cutoff_hour + 24) % 24`).
- **Baseline**: median `distance_m` of the previous up to 7 finalized days (with `bin_count >= 720`, i.e. >=50% coverage). Skip comparison until at least `WARMUP_DAYS` (default `3`) baseline days exist.

### 3.2 Explainable Anomaly Rules

All thresholds are configurable via environment variables or device settings:

| Alert | Default Condition | Guard |
|---|---|---|
| `low_activity` | `distance_m < 0.30 * median_7d` | Requires `>= 3` baseline days and `>= 50%` daily coverage |
| `high_spike` | `distance_m > 3.00 * median_7d` (possible sensor chatter) | Requires `>= 3` baseline days and `distance_m >= 50 m` |
| `offline` | No upload for `>= 30 min` | Optional quiet-hours filter (e.g., nighttime only); deduplicated until device recovers |

> **Medical disclaimer**: Every summary, alert, and README states clearly that metrics are for observation only and are **not** a veterinary diagnosis.

---

## 4. Generic Webhook & Optional LLM Integration

Instead of coupling the codebase to one bot platform, the backend uses a **generic HTTP Webhook** and an **optional OpenAI-compatible LLM client**.

### 4.1 Generic Webhook Notifier

- **Config**:
  - `WEBHOOK_URL` (optional; if unset, notifications are simply skipped)
  - `WEBHOOK_FORMAT`: `json` (default, generic structured payload) | `discord` | `slack` | `ntfy`
  - `WEBHOOK_AUTH_TOKEN` (optional `Authorization: Bearer <token>`)
  - `WEBHOOK_EXTRA_HEADER` (optional extra header, e.g., `X-Automation-Key:<token>` for Grok Bot routines)
- **Delivery contract**:
  - Timeout: `8s`. **No retry loop inside the Cron invocation** (respects Cloudflare Free 10 ms CPU budget).
  - On failure, keep row in `webhook_queue` (`attempts < 5`) and retry on the next Cron tick.
  - Sends **only aggregated daily metrics and alert codes** — never raw bins, tokens, or IPs.
- **Grok Bot / Discord / Slack examples**: Documented in `examples/` as simple configuration recipes rather than hardcoded logic.
- **Untrusted-data hygiene**: When feeding the webhook JSON into an LLM routine (like Grok Bot), sanitize `label`/`device_id` to safe characters and instruct the prompt to treat the JSON strictly as data.

### 4.2 Optional LLM One-Liner (Default OFF)

- **Config**: `LLM_ENABLED=false` (default), `LLM_API_BASE_URL` (e.g., `https://api.x.ai/v1` or `https://api.openai.com/v1`), `LLM_API_KEY`, `LLM_MODEL` (never hardcoded).
- **Graceful degradation**: Runs only if explicitly enabled; any failure falls back to `summary_text = null` without blocking summary storage or webhook delivery.

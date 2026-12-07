# Backend & Web Architecture (Cloudflare Void)

> **Status**: Implemented (v0.1.0 simulator-first; unverified on real hardware)  
> **Scope**: Cloudflare Void full-stack app (`app/`), pure-core separation (Wrangler escape hatch), Cron & Free-tier constraints, minimal dashboard, and optional self-host parity.

---

## 1. Why Cloudflare Void (and How We Avoid Lock-In)

**Cloudflare Void** (`voidzero-dev/void`, MIT) is a Vite-native full-stack framework targeting Cloudflare Workers and D1:
- Single Vite project (`app/`) for API routes (`routes/api/v1/`), tiny dashboard (`routes/index.ts` + `lib/dashboard.ts`), scheduled jobs (`crons/`), and D1 (`void/db` automatic resource inference & migrations).
- Zero-boilerplate developer experience: `pnpm run dev` (local D1 + API + UI on `http://127.0.0.1:5173`) and `pnpm exec void deploy` (provisions D1, applies migrations, deploys Worker).
- No `cloudflared` tunnel and no always-on home server required — Wi-Fi microcontrollers POST directly to Cloudflare over HTTPS.

### Honest Trade-offs & Escape Hatch

Because Void is relatively new (open-sourced late 2026), we protect the project with one simple architectural rule:

> **Keep all domain logic in `app/core/` with zero imports from `void/*`, `drizzle-orm`, or `hono`.**

```text
Void Adapters (thin)        Pure Domain (portable TS)       Storage
────────────────────        ─────────────────────────       ───────
routes/api/v1/*   ───────▶  app/core/ (ingest, time,   ──▶  TelemetryRepository
crons/daily.ts    ───────▶    aggregate, anomaly,      ──▶    ├─ d1-void.ts (default)
routes/index.ts   ───────▶    webhook, service)        ──▶    └─ in-memory.ts (tests)
```

- **M1 Spike check**: In Milestone 1, verify `void/db` migrations, `crons/` deployment on Cloudflare Free tier, and CPU time (<10 ms).
- **Escape hatch**: If Void's Cron or ORM overhead hits a snag, `app/core/` and the standard SQLite migrations move cleanly to a plain Wrangler Worker in ~1 day with zero domain rewrites.

---

## 2. Project Layout (`app/`)

```text
app/
├─ void.config.ts
├─ env.ts                     # Checked-in Void v1.13 env schema
├─ env.sample                 # Local template (copy to app/.env)
├─ db/
│   ├─ schema.ts              # Drizzle SQLite schema matching migrations/0001_init.sql
│   └─ migrations/0001_init.sql
├─ core/                      # Pure TypeScript (zero void/*, drizzle-orm, or hono imports)
│   ├─ types.ts               # Shared domain types & error classes
│   ├─ auth.ts                # Constant-time Bearer / cookie / cron verification
│   ├─ time.ts                # Timestamp reconstruction & logical-day windows
│   ├─ ingest.ts              # Validation, pulse folding, batch checks
│   ├─ aggregate.ts           # Daily metrics, sessions, 7-day median, 24h array
│   ├─ anomaly.ts             # low_activity, high_spike, offline rules
│   ├─ webhook.ts             # Generic JSON / Discord / Slack / ntfy formatter
│   ├─ service.ts             # Application service orchestrating ingest, summary & cron
│   └─ repository.ts          # TelemetryRepository interface
├─ repositories/
│   ├─ d1-void.ts             # void/db implementation
│   └─ in-memory.ts           # Fast unit/golden test store
├─ lib/
│   ├─ dashboard.ts           # Inline-SVG bilingual (EN/JA) dashboard & timezone renderer
│   ├─ http.ts                # Cookie, body, and error HTTP helpers
│   └─ runtime.ts             # Void env + repository wiring
├─ routes/
│   ├─ index.ts               # GET/POST / lightweight dashboard (?lang=, ?tz=, cookie auth)
│   └─ api/v1/
│       ├─ bins.ts            # POST /api/v1/bins
│       ├─ pulses.ts          # POST /api/v1/pulses (dev only)
│       ├─ summary.ts         # GET  /api/v1/summary (?day=, ?device_id=, ?tz=)
│       ├─ health.ts          # GET  /api/v1/health
│       └─ internal/cron.ts   # POST /api/v1/internal/cron (manual/CI/external fallback)
├─ crons/
│   └─ daily-summary.ts       # Scheduled daily rollup ('5 0 * * *'), alerts, webhook flush, 90d purge
└─ tests/                     # Vitest unit + golden regression tests
```

---

## 3. Scheduling & Cloudflare Free-Tier Guardrails

### 3.1 Day Cutoff vs. Cron Alignment

To make sure a logical day is complete before sending the summary, schedule the Cron **5 minutes after the cutoff hour** (in UTC):

| Preset | Logical Day | Cron (UTC) | Notes |
|---|---|---|---|
| **All-day UTC default** | `00:00 -> 24:00` UTC (`DAY_CUTOFF_HOUR=0`) | `'5 0 * * *'` (00:05 UTC) | Default in `app/crons/daily-summary.ts`; works out-of-the-box anywhere |
| **All-day local (e.g., JST)** | `00:00 -> 24:00` `Asia/Tokyo` | `'5 15 * * *'` (00:05 JST) | Calendar-day rollup in local timezone |
| **Nocturnal optional (e.g., JST)** | `12:00 -> 12:00` `Asia/Tokyo` (`DAY_CUTOFF_HOUR=12`) | `'5 3 * * *'` (12:05 JST) | Keeps overnight hamster sessions in a single logical day |

- **Hybrid Cron support**: Primary execution is Void's `crons/daily-summary.ts`. We also expose `POST /api/v1/internal/cron` (protected by `CRON_SECRET`, disabled if unset) for local E2E testing, manual re-runs, or users who prefer an external scheduler (e.g., GitHub Actions) when their Cloudflare account's 5-Cron limit is full.
- **Offline detection**: Default uses 1 Cron (real-time status via `/api/v1/health` + daily summary check). Users who want proactive 30-minute offline push alerts can optionally enable a second tiny Cron (`*/30 * * * *`) that reads only the `devices` table.

### 3.2 Staying Safely Inside Cloudflare Free Tier

| Limit (Free) | Expected Usage (1 Device) | Design Rule |
|---|---|---|
| Worker CPU: **10 ms** | ~2–5 ms | Keep batches `<= 120` bins; read only `daily_summaries` (7 rows) for baselines; keep webhook retry outside the request loop |
| D1 Queries: **50 / invocation** | 1–6 | Always use `db.batch()` for multi-bin inserts |
| D1 Writes: **100k rows / day** | ~3–5k rows / day | Minimal indexes; `ON CONFLICT DO NOTHING`; purge 90-day bins in <=2,000-row chunks |
| D1 Reads: **5M rows / day** | <50k rows / day | All queries indexed; dashboard reads `daily_summaries` only |
| Worker Requests: **100k / day** | ~1,500 / day | Reject unauthenticated `401` and oversized `413` before touching D1 |

---

## 4. Minimal Dashboard (`GET /`)

One lightweight page rendered by `app/routes/index.ts` and `app/lib/dashboard.ts` (no heavy charting library — plain inline SVG):
1. **Language & timezone controls**: built-in **EN / 日本語 language switcher** (`?lang=en|ja`, cookie + `Accept-Language` fallback) and **IANA timezone selector** (`?tz=...`, cookie-persisted; `GET /api/v1/summary?tz=...` supports the same override).
2. **Latest day summary**: distance (m / km), active minutes, max speed, vs. previous day & 7-day median.
3. **Alert banner** (when triggered) + short non-medical disclaimer.
4. **7-day distance bar chart** (with 7-day median line).
5. **24-hour activity heatmap** (ordered from `day_cutoff_hour`, default `00:00–24:00`).
6. **Device health strip**: last seen time, firmware version, online/offline badge.

**Protection**: If `VIEWER_TOKEN` is set, gate the dashboard via a simple token form setting an `HttpOnly; Secure; SameSite=Lax` cookie (or let users put Cloudflare Access in front). Local dev can leave `VIEWER_TOKEN` unset for frictionless testing.

---

## 5. Secrets & Cloudflare IoT Gotchas

### Environment Variables

| Variable | Secret? | Purpose |
|---|---|---|
| `DEVICE_TOKENS` | Yes | JSON map `{"wheel-01":"<token>"}` (`pnpm exec void secret put`) |
| `VIEWER_TOKEN` | Yes | Protects `/api/v1/summary`, detailed `/health`, and `/` |
| `CRON_SECRET` / `ALLOW_DEV_CRON` | Yes / No | Enables `POST /api/v1/internal/cron` (`ALLOW_DEV_CRON=true` in local dev) |
| `WEBHOOK_URL` / `WEBHOOK_AUTH_TOKEN` | Yes | Generic webhook destination & optional auth |
| `WEBHOOK_FORMAT` / `WEBHOOK_EXTRA_HEADER` | No / Yes | `json` (default), `discord`, `slack`, `ntfy`; optional extra header |
| `TIMEZONE` / `DAY_CUTOFF_HOUR` | No | Default `UTC` / `0` (`00:00–24:00` all-day; optionally `12` for noon-to-noon, e.g. `Asia/Tokyo`) |
| `ENABLE_PULSES_API` | No | `true` in local dev, `false` in production |
| `LLM_ENABLED` / `LLM_API_*` | Yes | Optional OpenAI-compatible summary (default `false`) |

> **Void v1.13 env rule**: Void v1.13+ forbids `.env.*` and `.dev.vars*` files inside the app root (`app/`). Keep `app/env.ts` as the checked-in schema, copy `app/env.sample` to `app/.env` for local development, never prefix secrets with `VITE_` (Vite exposes `VITE_*` to client bundles), and always `.gitignore` `.env`, `.dev.vars`, and `.dev.vars.*`.

### Avoiding Cloudflare 403 on IoT POSTs

Cloudflare's Free-plan **Bot Fight Mode** blocks non-browser TLS clients (like ESP32) and **cannot be bypassed with WAF Skip rules**.
- **Recommended default**: Point devices directly at `https://<app>.<subdomain>.workers.dev/api/v1/bins` (no zone-level Bot Fight Mode).
- **Custom domains**: Either keep device ingestion on `*.workers.dev`, or disable Bot Fight Mode on the API zone and skip Browser Integrity Check for `/api/v1/*`.
- Always send an explicit `User-Agent`, e.g., `hamwheel-device/0.1.0 (esp32-m5atom)`.

---

## 6. Local Dev & Optional Self-Host (`hub/`)

| Target | Default URL | Notes |
|---|---|---|
| **Cloudflare Void (v1 primary)** | `http://127.0.0.1:5173` | `cd app && pnpm run dev` — API + UI + local D1 |
| **Plain Wrangler (fallback)** | `http://127.0.0.1:8787` | If Void escape hatch is triggered |
| **Self-hosted Python Hub (optional)** | `http://127.0.0.1:8000` | FastAPI + SQLite using the exact same protocol & DDL |

**v1 scope recommendation**: Focus v1 (`v0.1.0`) on the Cloudflare Void reference implementation (`app/`) + shared SQLite schema + golden fixtures so we avoid maintaining two identical backends from day one. Since `tools/serial_bridge.py` also POSTs straight to `app/`, a Python self-host hub (`hub/`) is cleanly positioned as an optional **v1.1** add-on (or community contribution).

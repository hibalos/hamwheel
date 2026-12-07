# Hamwheel — Architecture Overview

> **Status**: Implemented (v0.1.0 simulator-first; unverified on real hardware)  
> **License**: Code = **MIT** / 3D Models & Docs = **CC BY 4.0**  
> **Language policy**: All code, comments, docs, and API payloads are in **English**. Top-level documentation is bilingual: `README.md` (English) and `README.ja.md` (Japanese).

**Hamwheel** is an open-source, hardware-agnostic hamster exercise wheel activity logger. A microcontroller reads wheel rotations via a Hall-effect or reed sensor, posts 1-minute telemetry bins directly over HTTPS to **Cloudflare (Void / Workers + D1)** — no always-on home server or `cloudflared` tunnel needed — computes daily summaries & anomaly alerts on a schedule, and sends concise reports to any webhook (Discord, Slack, ntfy, Grok Bot, or custom HTTP). Everything works out-of-the-box with zero hardware via the bundled Python simulator.

---

## 1. System Architecture

```mermaid
flowchart TB
    subgraph Edge["Edge / Telemetry Sources (Outside Cage Only)"]
        ATOM["Primary: M5Stack ATOM Lite\n+ M5 Hall Unit (C++ pulsecore)"]
        PICO["Alternative: Pico 2 WH\n(MicroPython)"]
        MB["Bench test: micro:bit V2\n(USB Serial -> serial_bridge.py)"]
        SIM["Simulator: tools/sim\n(Deterministic Python CLI)"]
    end

    subgraph Cloud["Backend: Cloudflare Void App (app/)"]
        API["API Routes\nPOST /api/v1/bins, /pulses\nGET /api/v1/summary, /health"]
        UI["Tiny Dashboard\nGET / (inline SVG, ?lang= & ?tz=)"]
        CRON["Daily Cron + /api/v1/internal/cron\nRollup, Alerts, Webhook, 90d Purge"]
        CORE["Pure TS Core (app/core/)\nZero framework imports"]
        D1[("Cloudflare D1 / SQLite\ndevices, minute_bins,\ndaily_summaries, webhook_queue")]
    end

    subgraph Notify["Generic Notifications"]
        WH["Generic Webhook\n(JSON / Discord / Slack / ntfy / Grok Bot)"]
        LLM["Optional OpenAI-Compatible LLM\n(Default OFF)"]
    end

    ATOM & PICO & MB & SIM -->|"HTTP/HTTPS JSON"| API
    API & UI & CRON --> CORE --> D1
    CRON --> WH
    CRON -.optional.-> LLM
```

---

## 2. Role Division (Design & Implementation Ownership)

| Role | Owned Paths | Specification |
|---|---|---|
| **Backend & Core (`app/`)** | `app/`, `tests/golden/` | [spec-protocol-and-domain.md](./spec-protocol-and-domain.md), [spec-backend-void.md](./spec-backend-void.md) |
| **Firmware & Hardware (`firmware/`)** | `firmware/pulsecore/`, `firmware/esp32-m5atom/`, `firmware/pico-w/`, `firmware/microbit/` | [spec-firmware-hardware.md](./spec-firmware-hardware.md) |
| **Simulator & Tooling (`tools/`)** | `tools/sim/`, `tools/serial_bridge.py`, `tests/mocks/` | [spec-cad-sim-qa.md](./spec-cad-sim-qa.md) |
| **CAD, Safety & Docs (`cad/`, `docs/`, `README*`)** | `cad/`, `docs/safety.md`, `README.md`, `README.ja.md`, `.github/workflows/ci.yml` | [spec-cad-sim-qa.md](./spec-cad-sim-qa.md) |

---

## 3. Shared Cross-Component Contracts

- **Protocol**: `POST /api/v1/bins` (max `120` bins / `32 KB`, returns `{"ack_seq": N}`), `POST /api/v1/pulses` (dev only via `ENABLE_PULSES_API`), `GET /api/v1/summary?day=YYYY-MM-DD&tz=...`, `GET /api/v1/health`.
- **Dashboard**: `GET /` (`app/routes/index.ts` + `app/lib/dashboard.ts`) serves a lightweight inline-SVG UI with an EN/JA language switcher (`?lang=en|ja`) and IANA timezone selector (`?tz=...`).
- **Idempotency**: `PRIMARY KEY (device_id, bin_end_ts)` with `INSERT ... ON CONFLICT DO NOTHING`; atomic batch writes.
- **Local dev default**: `http://127.0.0.1:5173` (Void dev server; copy `app/env.sample` to `app/.env` per Void v1.13 rules; override with `--target` / `HAMWHEEL_TARGET` for Wrangler `:8787` or self-host `:8000`).
- **Generic defaults**: `TIMEZONE` (`UTC`, configurable e.g. `Asia/Tokyo`), `DAY_CUTOFF_HOUR` (`0` for `00:00–24:00` all-day default, cron `'5 0 * * *'`; optionally `12` for noon-to-noon nocturnal grouping), `track_diameter_mm` (`195.0` inner running diameter; CAD outer `wheel_d = 210.0`), `DEBOUNCE_MS = 15`.
- **Alert codes**: `low_activity`, `high_spike`, `offline`.
- **Safety invariant**: All electronics and cables stay outside the cage (>= 15 mm cable standoff); single magnet fully enclosed on the wheel's outer face; unverified on live animals and not a veterinary diagnosis.
- **No secrets in git**: `.env`, `.dev.vars`, `config.json`, `secrets.json` gitignored; firmware uses runtime AP provisioning / NVS and never calls `setInsecure()`.

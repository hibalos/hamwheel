**English** | [日本語](README.ja.md)

# Hamwheel

An open-source, hardware-agnostic hamster exercise wheel activity logger — powered by **Cloudflare Void** (Workers + D1), portable microcontroller firmware, parametric 3D-printed mounts, and a zero-hardware Python simulator.

> [!WARNING]
> **Hardware & live-animal status: Simulator-first `v0.1.0` (unverified on real hardware / live pets)**
> - Read **[`docs/safety.md`](docs/safety.md)** before printing or placing any hardware near a cage. All electronics and cables stay **outside** the cage (`>= 15 mm` cable standoff), and **only one** magnet may be mounted, fully enclosed on the wheel's **outer** face.
> - **Not veterinary advice**: Metrics and anomaly alerts (`low_activity`, `high_spike`, `offline`) are for observation only and are **not** a veterinary diagnosis. Always consult a qualified veterinarian if anything seems off.

---

## What is Hamwheel?

Hamsters often run several kilometers on their exercise wheel while you are asleep or away, which makes it hard to tell how active they really were—or when their routine quietly changes. **Hamwheel** is a lightweight web app and open-source sensor toolkit that automatically tracks your hamster's wheel activity from **outside the cage** and turns it into clear daily insights.

**What you can do with it:**

- **Track daily running automatically with no home server**: Measures total distance (m / km), revolutions, active minutes, running sessions, and top speed across the full day (`00:00–24:00` by default, or optional noon-to-noon nocturnal grouping). Telemetry uploads directly over HTTPS to **Cloudflare Void** (Workers + D1), so no always-on PC, Raspberry Pi, or `cloudflared` tunnel is needed.
- **Check trends in a clean, bilingual web dashboard**: View today's summary cards, a 7-day distance trend compared against your hamster's rolling 7-day median, a 24-hour activity heatmap, and sensor online status from desktop or phone—with instant **EN / 日本語** language switching (`?lang=`), **IANA timezone** selection (`?tz=`), and **light / dark theme** support built with reusable **`@ui-sdk/react` + `cn` + Tailwind CSS v4** components (`app/ui/primitives/`).
- **Spot unusual days early & get notified anywhere**: Explainable rules flag sudden drops in running (`low_activity`), sensor glitches/spikes (`high_spike`), or disconnected hardware (`offline`), and send concise daily reports to **Discord, Slack, ntfy, Grok Bot, or any custom webhook** (plus an optional OpenAI-compatible LLM one-liner, off by default).
- **Keep hardware safe & outside the cage**: Includes support-free parametric 3D-printed mounts (`cad/`) and a safety checklist (`docs/safety.md`) so all electronics and cables stay outside the cage (`>= 15 mm` standoff) with only a single enclosed magnet on the wheel's outer face.
- **Try the full app in 2 minutes with zero hardware**: Use the bundled deterministic Python simulator to populate realistic 7-day activity and fault scenarios before buying or printing any parts.

---

## Screenshots

| Normal Day (`sim-01`, `UTC`) | Low-Activity Alert (`sim-02`, `UTC`) |
|---|---|
| ![Hamwheel English dashboard showing normal daily activity, 7-day trend, 24-hour heatmap, and device health](docs/images/dashboard-en.png) | ![Hamwheel English dashboard showing a low_activity alert banner and highlighted bar](docs/images/dashboard-en-alert.png) |
| Daily KPIs (distance, active minutes, max speed, baseline vs. 7-day median), 7-day trend chart, 24-hour activity heatmap (`00:00–24:00`), and device health strip. | When daily distance drops sharply below the previous 7-day median, Hamwheel displays an explainable alert banner and highlights the day in orange. |

> Need Japanese UI screenshots (e.g., `Asia/Tokyo`)? See [README.ja.md](README.ja.md) (`docs/images/dashboard-ja.png` and `docs/images/dashboard-ja-alert.png`).

---

## Architecture

Hamwheel counts wheel revolutions using an external Hall-effect or reed sensor, aggregates them into compact 1-minute telemetry bins, and posts them directly over HTTPS to a **Cloudflare Void** app (Workers + D1). A daily scheduled job computes rollups and explainable anomaly alerts, serves the server-rendered React 19 dashboard (`@ui-sdk/react` + `cn` + Tailwind CSS v4 + inline SVG charts), and dispatches reports to any configured webhook.

```mermaid
flowchart TB
    subgraph Edge["Edge / Telemetry Sources (Outside Cage Only)"]
        ATOM["Primary: M5Stack ATOM Lite\n+ M5 Hall Unit (C++ pulsecore)"]
        PICO["Alternative: Pico 2 WH\n(MicroPython)"]
        MB["Bench test: micro:bit V2\n(USB Serial -> serial_bridge.py)"]
        SIM["Simulator: tools/sim\n(Zero-hardware Python CLI)"]
    end

    subgraph Cloud["Backend: Cloudflare Void App (app/)"]
        API["API Routes\nPOST /api/v1/bins, /pulses, /mcp\nGET /api/v1/summary, /trend, /health, /openapi.json"]
        UI["Reusable SSR Dashboard\nGET / (@ui-sdk/react, cn, Tailwind v4)"]
        CRON["Daily Cron + /api/v1/internal/cron\nRollup, Alerts, Webhook, 90d Purge"]
        CORE["Pure TS Core (app/core/)\nFramework-free domain logic"]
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

## 3-Step Zero-Hardware Quickstart

Run the full backend, database, dashboard, and 7-day telemetry simulation locally in under two minutes (requires Node.js 24.22+ or 26.12+, pnpm 10+, and Python 3.11+):

1. **Start the local Cloudflare Void app** (API + dashboard + local D1 on `http://127.0.0.1:5173`):
   ```bash
   cd app
   pnpm install
   cp env.sample .env
   pnpm exec void db migrate
   pnpm run dev
   ```
2. **Stream 7 days of simulated wheel activity** from a second terminal (at the repo root):
   ```bash
   python3 -m tools.sim --fast --token replace-with-sim-token
   ```
   Try fault scenarios too: `--scenario low_activity`, `--scenario spike`, `--scenario offline`, or `--scenario noisy`.
3. **Inspect the dashboard & summary API**:
   - Trigger daily rollup locally — a single `POST /api/v1/internal/cron` aggregates the latest completed day (`curl -X POST http://127.0.0.1:5173/api/v1/internal/cron`), or backfill all 7 simulated days in one line to populate the full 7-day baseline & alerts:
     ```bash
     python3 -c 'import datetime, json, urllib.request; t = datetime.datetime.now(datetime.timezone.utc).date(); [urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:5173/api/v1/internal/cron", data=json.dumps({"day": (t - datetime.timedelta(days=d)).isoformat()}).encode(), headers={"Content-Type": "application/json"})) for d in range(7, 0, -1)]'
     ```
   - Open `http://127.0.0.1:5173` in your browser to view the 7-day chart, 24-hour activity heatmap (`00:00–24:00`), and device health strip. Use the top bar's **EN / 日本語 language switcher** (`?lang=en|ja`), **IANA timezone selector** (`?tz=Asia/Tokyo`, etc.), and **light / dark toggle** to customize the view on the fly.
   - Or query `GET http://127.0.0.1:5173/api/v1/summary?device_id=sim-01&tz=UTC` directly.

---

## Supported Boards

| Board | Role | Sensor / Connection | Firmware Path | Notes |
|---|---|---|---|---|
| **M5Stack ATOM Lite** | **Primary** | M5 Hall Unit (A3144E) via Grove PORT.A (`G32`), USB-C power, Wi-Fi HTTPS | `firmware/esp32-m5atom/` | Plug-and-play (no soldering), C++17 `pulsecore`, AP setup provisioning, dim nocturnal LED, LAN OTA |
| **Raspberry Pi Pico 2 WH** | Alternative | Reed switch or 3.3V Hall sensor on `GP15` + `GND`, Wi-Fi HTTPS | `firmware/pico-w/` | MicroPython with static 22.5 KiB ring buffer; uses **Micro-USB** (not USB-C) |
| **micro:bit V2** | Bench test | Built-in LSM303AGR magnetometer or reed switch on `P0`/`GND` via USB Serial | `firmware/microbit/` + `tools/serial_bridge.py` | No Wi-Fi; forwards `B,...` lines over USB serial (115200 8N1) to `app/` |
| **Python Simulator** | Zero-hardware | Deterministic RNG (`random.Random(seed)`) | `tools/sim/` | Generates realistic all-day (default) or nocturnal activity profiles (`--profile all_day \| nocturnal`) and fault presets locally or against deployed apps |

> **Hardware safety check (`HW-01`)**: Before wiring an M5 Hall Unit to an ESP32/ATOM Lite, power the sensor with 5V and verify with a multimeter that the white signal pin (`G32`) outputs **3.0–3.4V HIGH** (add a level shifter/divider if 5V). See [`docs/spec-firmware-hardware.md`](docs/spec-firmware-hardware.md).

---

## 3D-Printed Parts (`cad/`)

All mechanical parts are parametric OpenSCAD models, oriented flat on `Z = 0`, **support-free**, and sized for a **Bambu Lab A1 mini** (`<= 180 mm` build volume, PLA Basic, 0.4 mm nozzle). See [`cad/README.md`](cad/README.md) for full print settings and [`docs/safety.md`](docs/safety.md) for installation rules.

| File | Description |
|---|---|
| `cad/params.scad` | Shared tolerances, M2/M3 fastener dimensions, safety minimums (`wall >= 1.6 mm`, `standoff_mm >= 15.0 mm`), and support-free helpers |
| `cad/mount.scad` | External sensor bracket (`cage_bar` or `wheel_stand`) with a `20 mm` slotted slide and `1 mm` calibration tick marks (`hall_unit`, `reed`, `microbit`) |
| `cad/magnet_cap.scad` | Low-profile rounded cap fully enclosing **one** outer-face magnet (`bottom_pocket` + 3M VHB or `embedded_pause`), plus optional 180° counterweight dummy cap |
| `cad/case_atom.scad` | External enclosure for M5Stack ATOM Lite (`atom_only` or `combined` with M5 Hall Unit), USB-C & Grove U-slots, LED/button window, M2 mount, vents, zip-tie ears, snap/M2 lid |
| `cad/case_microbit.scad` | External bench-test enclosure for micro:bit V2 with optional alligator-clip edge cutout and rear magnetometer alignment crosshair |
| `cad/cable_guide.scad` | Clip-on outer cage-bar cable standoff keeping cables **>= 15 mm** (`18 mm` default) out of pet reach |

---

## Generic Webhook, Agent API & Optional LLM Setup

Hamwheel never hardcodes a single chat service. Configure notifications via environment secrets (e.g., `pnpm exec void secret put` in production or `app/.env` locally from `app/env.sample` — never committed to git):

- `WEBHOOK_URL`: Destination endpoint (omit to disable notifications).
- `WEBHOOK_FORMAT`: `json` (default), `discord`, `slack`, or `ntfy`.
- `WEBHOOK_LANG`: `en` (default) or `ja` for Japanese webhook summaries, alerts, and disclaimers (`ntfy` `Title` header remains ASCII-safe).
- `WEBHOOK_AUTH_TOKEN`: Optional `Authorization: Bearer <token>`.
- `WEBHOOK_EXTRA_HEADER`: Optional custom header (for example `X-Automation-Key:<token>` for Grok Bot routines).
- `WEBHOOK_SIGNING_SECRET`: Optional HMAC-SHA256 secret; attaches `X-Hamwheel-Timestamp` and `X-Hamwheel-Signature` (`sha256=<hex>`) over `${timestamp}.${body}` (test locally with `python3 tests/mocks/webhook_mock.py --verify-secret <secret>`).
- `TIMEZONE` / `DAY_CUTOFF_HOUR`: Defaults to `UTC` / `0` (all-day `00:00 → 24:00` window; optionally set `DAY_CUTOFF_HOUR=12` if you prefer noon-to-noon nocturnal grouping, and set e.g. `TIMEZONE=Asia/Tokyo`).
- **Read-only Agent / Bot API**:
  - `POST /api/v1/mcp`: Read-only MCP endpoint exposing `get_device_health`, `get_daily_summary`, and `get_activity_trend` (requires `Authorization: Bearer <VIEWER_TOKEN>` when `VIEWER_TOKEN` is set — viewer cookies are not accepted; open in local dev when unset).
  - `GET /api/v1/trend`: Multi-day activity trend endpoint (accepts Bearer token or viewer cookie when `VIEWER_TOKEN` is set; open in local dev when unset).
  - `GET /api/v1/openapi.json`: Always public (no authentication required); documents the 4 read-only agent endpoints (`/api/v1/health`, `/api/v1/summary`, `/api/v1/trend`, `/api/v1/mcp`).
- **Optional LLM one-liner (`LLM_ENABLED=false` by default)**: Point `LLM_API_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL` at any OpenAI-compatible API; failures gracefully fall back to `summary_text = null`.

See [`examples/webhooks.md`](examples/webhooks.md) for webhook recipes (Discord, Slack, ntfy, HMAC verification) and [`examples/agents.md`](examples/agents.md) for MCP client, OpenAPI, and Grok Bot integration guides.

---

## Project Layout

```text
hamwheel/
├─ app/                  # Cloudflare Void backend (pure TS app/core/, D1 schema, API, cron, reusable @ui-sdk/react + Tailwind UI in app/ui/)
├─ cad/                  # Parametric OpenSCAD parts (Bambu A1 mini <= 180 mm, support-free)
├─ docs/                 # Animal safety guide (safety.md), dashboard screenshots (images/) & specs
├─ examples/             # Generic webhook, MCP client, Grok Bot & agent setup recipes
├─ firmware/
│  ├─ pulsecore/         # Hardware-free C++17 debounce, 60s binning & ring-buffer library + tests
│  ├─ esp32-m5atom/      # Primary PlatformIO firmware for M5Stack ATOM Lite + M5 Hall Unit
│  ├─ pico-w/            # MicroPython firmware for Raspberry Pi Pico 2 WH (Micro-USB)
│  └─ microbit/          # MicroPython bench-test firmware for micro:bit V2 (USB Serial)
├─ tests/                # Golden fixtures & Python simulator/bridge unit tests
└─ tools/                # Zero-hardware Python simulator (tools/sim/), serial bridge & policy checks
```

---

## License

- **Software & Firmware**: [MIT License](LICENSE)
- **3D CAD Models (`cad/`) & Documentation (`docs/`, `README*.md`)**: [CC BY 4.0](LICENSE-hardware)

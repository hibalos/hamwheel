# Firmware & Hardware Specification

> **Status**: Implemented (v0.1.0 simulator-first; unverified on real hardware)  
> **Scope**: Portable C++ core (`pulsecore`), M5Stack ATOM Lite (primary), Raspberry Pi Pico 2 WH (alternative), micro:bit V2 (low-cost USB verification), and Wokwi/hardware test checklists.

---

## 1. Portable Core Library (`firmware/pulsecore/`)

A tiny, hardware-free C++17 library (`-fno-exceptions -fno-rtti`, zero heap allocation) that runs identically on ESP32 and on host PCs via `pio test -e native`.

### Responsibilities & Parameters

| Feature | Design |
|---|---|
| **Time input** | Injected `uint64_t now_ms` (64-bit monotonic ms — avoids 49.7-day 32-bit `millis()` wrap) |
| **Debounce** | Active-low falling edge, default `DEBOUNCE_MS = 15 ms` (safely rejects mechanical reed bounce while allowing up to `5 rev/s` = `200 ms` interval) |
| **Binning** | 60-second half-open windows `[k*60000, (k+1)*60000)` emitting `{end_ms, seq, rev, min_dt_ms}` |
| **`min_dt_ms` rule** | `0` (serialized as `null`) if `rev == 0`, first pulse after boot, or isolated pulse after `> 60,000 ms` idle; otherwise shortest valid `dt` (`15..60000 ms`), including pulses crossing a minute boundary |
| **Ring buffer** | `1,440` bins (24 hours) × `16 bytes` (`end_ms:u64, seq:u32, rev:u16, min_dt_ms:u16`) = **22.5 KiB** RAM. Drop-oldest when full |
| **Batch & ACK** | Up to `120` bins per POST (~7 KB JSON). Top-level `seq` = last bin's `seq`. Pop bins `<= ack_seq` only when `ack_seq <= in_flight_end_seq` |
| **Retry backoff** | Exponential `5s -> 10s -> 20s -> 40s -> 80s -> 160s -> 300s` (5 min cap) with small jitter. Re-sample `now_ms` before every retry |

*Note*: Keep v1 simple with RAM-only buffering (normal online power loss loses at most <1 minute; avoids RTC-less clock ambiguity across power outages).

---

## 2. Primary Target: M5Stack ATOM Lite + M5 Hall Sensor Unit (A3144E)

- **Location**: `firmware/esp32-m5atom/` (PlatformIO, `board = m5stack-atom`, Arduino-ESP32 + `M5Unified`).
- **Why primary**: Plug-and-play Grove cable (no soldering), magnet included, enclosed casing, Wi-Fi + OTA, ~¥2,937 (~$20).
- **Wiring (Grove PORT.A)**: Black = `GND`, Red = `5V`, White = **`G32`** (active-low Hall output), Yellow = unused. Powered by a standard 5V/2A USB-C adapter (headroom for Wi-Fi TX peaks).

### Runtime Architecture

- **ISR (`IRAM_ATTR`)**: On `G32` `FALLING`, push `esp_timer_get_time() / 1000` into a FreeRTOS queue (depth `64`). Zero logging or allocation in ISR.
- **`PulseTask` (high priority)**: Drains queue into `PulseCore` under a short (<1 ms) mutex, updates LED, watches button `G39`.
- **`NetTask` (medium priority)**: Manages Wi-Fi, SNTP (for TLS cert expiration checks only — bins still use monotonic timer), HTTPS POST with Keep-Alive, and LAN `ArduinoOTA`.
- **TLS security**: TLS 1.2+ with ESP x509 Certificate Bundle. **`setInsecure()` is forbidden** (checked in CI).
- **Provisioning (no hardcoded secrets)**: First boot (or 5s hold on `G39`) starts a temporary AP (`HamWheel-Setup-XXXX` at `192.168.4.1`) to save Wi-Fi SSID/password, Endpoint URL, `device_id`, `device_token`, and optional `ota_pass` into NVS.
- **Nocturnal-friendly RGB LED (`G27`)**: Very low brightness by default (5–10%, pulse blink OFF so it doesn't disturb your hamster):
  - Green (dim solid) = OK | Yellow (slow blink) = buffering/retrying | Red (slow blink) = Wi-Fi disconnected | Red (double blink) = 401/403 auth/WAF error | Blue (blink) = AP setup | Cyan (fast blink) = OTA updating.
- **OTA**: Password-protected `ArduinoOTA` (LAN) in v1; HTTPS OTA left optional for v2.

---

## 3. Alternative & Verification Profiles

### 3.1 Raspberry Pi Pico 2 WH (`firmware/pico-w/`, MicroPython)
- **Hardware note**: Official Pico 2 WH uses **Micro-USB** (not USB-C). Connect reed switch or 3.3V Hall sensor to `GP15` (`PULL_UP`) and `GND`.
- **Implementation**: IRQ pushes `ticks_ms` into a fixed `array`; main loop packs 1,440 bins into a static `bytearray(1440 * 16)` (22.5 KiB) to avoid GC/OOM. HTTPS uses `ssl.CERT_REQUIRED` with a bundled root CA file (`config.json` gitignored). USB flashing in v1.

### 3.2 micro:bit V2 (`firmware/microbit/`, MicroPython + `tools/serial_bridge.py`)
- **Purpose**: Cheapest bench sensor test (~¥284 for a magnet if you already own a micro:bit V2). No Wi-Fi, so it sends `B,<seq>,<end_ms>,<rev>,<min_dt_ms>` over USB serial (115200 8N1) to `tools/serial_bridge.py`, which forwards to Void dev (`http://127.0.0.1:5173`), Cloudflare, or a local hub and replies `ACK,<seq>`.
- **Mode A (built-in LSM303AGR magnetometer)**: Calibrates baseline on boot, uses hysteresis (e.g., 80/40 µT — note MicroPython returns **nT**, not µT!). Because ODR caps at 100 Hz (10 ms), high speeds (>~3–4 rev/s depending on magnet width) can drop pulses — good for slow/medium bench tests.
- **Mode B (reed switch on `P0`/`GND` via alligator clips)**: 1–2 ms polling loop; avoids the 100 Hz limit.

---

## 4. Simulation & Real-Hardware Verification Checklist

### Wokwi (ESP32 Simulation)
- Emulate ATOM Lite using `wokwi-esp32-devkit-v1` with pushbutton/clock on `GPIO32`, NeoPixel on `GPIO27`, and pushbutton + external `10kΩ` pull-up on `GPIO39` (input-only pin has no internal pull-up).
- Validates ISR, debounce, binning, ring buffer, and button reset; real TLS and Cloudflare 403 behavior must be verified on real hardware.

### Items Requiring Real-Hardware Measurement (Before v0.2)

- [ ] **HW-01 (Priority #1)**: Before connecting to ATOM Lite, power the M5 Hall unit with 5V and measure the white signal wire with a multimeter — confirm HIGH is **3.0–3.4V** (if 5V, add a voltage divider / level shifter).
- [ ] **HW-02**: Measure reliable magnet trigger distance (`gap`) and polarity (N/S) for CAD bracket adjustment.
- [ ] **HW-03**: Measure free heap (`min_free_heap >= 60 KiB`) during TLS handshake + 120-bin POST and 24h stability / power draw.
- [ ] **HW-04**: Confirm 4MB Flash 2-slot OTA partition fit (`<= 85%`) and live HTTPS POST to `*.workers.dev` without Cloudflare 403.
- [ ] **HW-05**: (Optional micro:bit bench test) Record hand-spin miss rate at ~1, ~2, and ~4 rev/s.

# Hamwheel Firmware — M5Stack ATOM Lite (`esp32-m5atom`)

> **Hardware status**: Currently unverified on physical hardware. Verify electrical voltage levels before connecting sensors.

Primary Wi-Fi firmware target for **M5Stack ATOM Lite** + **M5 Hall Sensor Unit (A3144E)** built with PlatformIO (`Arduino-ESP32` + `M5Unified` + `pulsecore`).

---

## Important Pre-Connection Voltage Check (HW-01)

> **WARNING**: Before plugging the M5 Hall Sensor Unit into the ATOM Lite, power the Hall unit with **5V** and measure the **white signal wire** against **GND** with a multimeter (with no magnet present).
> - Confirm the HIGH idle voltage is **3.0V–3.4V** (safe for ESP32 3.3V GPIO).
> - If it reads **~5V**, **do not connect it directly to GPIO32** — add a simple resistor voltage divider (e.g. 10k / 20k) or 3.3V level shifter first.

---

## Wiring (Grove PORT.A)

| Grove Wire | Signal | ATOM Lite Pin | Notes |
|---|---|---|---|
| Black | `GND` | `GND` | Ground |
| Red | `5V` | `5V` | Power to Hall unit |
| White | Hall Output (active-low) | `GPIO32` | `INPUT_PULLUP`, `FALLING` ISR |
| Yellow | Unused | `GPIO26` | Not connected |

- Power the ATOM Lite using a standard **5V / 2A USB-C adapter** (gives headroom for Wi-Fi TX peaks).
- Keep all electronics, cables, and the sensor **outside the cage** (`>= 15 mm` standoff from bars/mesh).

---

## Build & Flash

Requires [PlatformIO](https://platformio.org/):

```bash
cd firmware/esp32-m5atom
pio run -t upload
pio device monitor
```

---

## First-Boot Provisioning & Factory Reset

No Wi-Fi credentials or API tokens are hardcoded in firmware.

1. On first boot (empty NVS), the device starts a temporary Wi-Fi Access Point named **`HamWheel-Setup-XXXX`** (no password) and blinks **dim blue**.
2. Connect to `HamWheel-Setup-XXXX` and open **`http://192.168.4.1`** in a browser.
3. Enter:
   - **Wi-Fi SSID** & **Wi-Fi Password**
   - **Endpoint URL** (e.g. `https://your-app.workers.dev/api/v1/bins`)
   - **Device ID** (e.g. `wheel-01`)
   - **Device Bearer Token**
   - **LAN OTA Password** *(optional; leave blank to keep `ArduinoOTA` disabled)*
4. Click **Save & Reboot**. Configuration is stored in NVS (`hwl_cfg`).
5. **Factory reset**: Hold the front button (`GPIO39`) continuously for **5 seconds** to erase NVS and reboot into AP setup mode.

---

## Nocturnal-Friendly Status LED (`GPIO27`)

The RGB LED runs at very low brightness (~6%) and does **not** blink on wheel pulses so it will not disturb nocturnal pets.

| Pattern | Meaning |
|---|---|
| Dim solid green | Connected & synced (buffer empty) |
| Dim yellow slow blink | Buffering / retrying upload (or waiting for SNTP) |
| Dim red slow blink | Wi-Fi disconnected |
| Dim red double blink | HTTP `401` / `403` authentication or WAF error |
| Dim blue blink | AP provisioning portal active (`192.168.4.1`) |
| Dim cyan fast blink | LAN OTA update in progress |

---

## TLS Security

Production HTTPS requests use `esp_http_client` with `esp_crt_bundle_attach` (ESP x509 Certificate Bundle, TLS 1.2+) and SNTP clock sync for certificate expiration validation. Strict certificate validation is always enforced.

---

## Wokwi Simulation

`wokwi.toml` and `diagram.json` emulate the ATOM Lite using `wokwi-esp32-devkit-v1`:
- Green pushbutton (`btn_hall`) -> `GPIO32` (active-low pulse input)
- NeoPixel (`led_status`) -> `GPIO27`
- Red pushbutton (`btn_reset`) + `10kΩ` external pull-up -> `GPIO39` (`VN`)

Build the offline bench firmware first (`pio run -e m5stack-atom-wokwi`), then start the simulation with the Wokwi VS Code extension or `wokwi-cli`. The `m5stack-atom-wokwi` environment defines `-DHAMWHEEL_WOKWI_BENCH` so `PulseTask` and the GPIO32 ISR start without requiring NVS Wi-Fi credentials or hardcoded secrets. Note that Wokwi validates ISR, debounce, binning, ring buffer, and button reset; real TLS and Cloudflare responses must be verified on real hardware.

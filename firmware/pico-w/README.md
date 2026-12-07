# Hamwheel Firmware — Raspberry Pi Pico 2 WH (`pico-w`)

> **Hardware status**: Currently unverified on physical hardware.

Alternative MicroPython firmware for the **Raspberry Pi Pico 2 WH** using a reed switch or 3.3V Hall-effect sensor.

---

## Hardware & Wiring Notes

- **USB connector**: The official Raspberry Pi Pico 2 WH uses **Micro-USB** (not USB-C). Use a reliable Micro-USB data cable for flashing and a stable 5V adapter for operation.
- **Sensor wiring**:
  - Signal -> **`GP15`** (configured as `Pin.IN, Pin.PULL_UP`, active-low falling edge)
  - Ground -> **`GND`**
  - *(If using an active Hall sensor, power it from **`3V3(OUT)`** — never feed 5V signals into Pico GPIO!)*
- Keep all wiring and electronics outside the cage (`>= 15 mm` cable standoff).

---

## Provisioning Root CA Certificate (TLS Verification)

Production HTTPS uploads strictly enforce certificate verification (`ssl.CERT_REQUIRED`). Because MicroPython on Pico does not include an OS root store, you must copy the root CA certificate for your endpoint onto the Pico filesystem:

1. Identify the root CA signing your endpoint (for Cloudflare `*.workers.dev`, this is typically **Google Trust Services Root R4** or **DigiCert Global Root G2** — inspect with `openssl s_client -showcerts -connect your-app.workers.dev:443`).
2. Save the root CA certificate as **DER** (preferred for compact size on mbedTLS) or **PEM**:
   ```bash
   # Example converting a PEM root CA to DER:
   openssl x509 -in root-ca.pem -outform DER -out ca.der
   ```
3. Copy it to `/certs/ca.der` on the Pico (matching `ca_path` in `config.json`).

---

## Setup & Upload (`mpremote`)

1. Flash the latest official **MicroPython UF2** for **Raspberry Pi Pico 2 W**.
2. Create a local `config.json` from `config.example.json` (never commit `config.json` to git; it is gitignored):
   ```bash
   cp config.example.json config.json
   # Edit config.json with your Wi-Fi, endpoint URL, device_id, and device_token
   ```
3. Upload files to the Pico using [`mpremote`](https://docs.micropython.org/en/latest/reference/mpremote.html):
   ```bash
   mpremote fs mkdir :certs
   mpremote fs cp ca.der :certs/ca.der
   mpremote fs cp config.json :config.json
   mpremote fs cp main.py :main.py
   mpremote reset
   ```
4. For local development against `http://127.0.0.1:5173` (or your LAN IP `http://192.168.x.x:5173/api/v1/bins`), plain HTTP is allowed when `endpoint_url` starts with `http://`.

---

## Memory Hygiene

Buffered 1-minute bins are stored in a pre-allocated static `bytearray(1440 * 16)` (22.5 KiB, 24 hours, drop-oldest on overflow), and IRQ timestamps are pushed into a fixed `array.array` to avoid heap fragmentation and out-of-memory crashes.

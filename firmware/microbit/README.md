# Hamwheel Firmware — BBC micro:bit V2 (`microbit`)

> **Hardware status**: Bench-test profile (USB-tethered; currently unverified on physical hardware).

Low-cost bench verification firmware for **BBC micro:bit V2** (MicroPython). Because the micro:bit has no Wi-Fi, it emits 1-minute telemetry bins over USB serial (`115200 8N1`) to `tools/serial_bridge.py`, which forwards them to `/api/v1/bins` and replies with `ACK,<seq>`.

---

## Sensor Modes

Set `SENSOR_MODE` near the top of `main.py`:

### 1. `"compass"` (Default — Built-in LSM303AGR Magnetometer)
- Requires **zero wiring** — just place the micro:bit outside the wheel near the passing magnet.
- On startup, averages 50 ambient samples to establish a baseline `(bx, by, bz)` and triggers pulses using hysteresis thresholds in **nanotesla (nT)** (`80,000 nT` = 80 µT trigger, `40,000 nT` = 40 µT release; MicroPython's `compass.get_x/y/z()` returns **nT**, not µT).
- **100 Hz speed limit**: The LSM303AGR magnetometer's output data rate caps at **100 Hz (10 ms per sample)**. At high wheel speeds (roughly **`> 3–4 rev/s`**, depending on magnet size and air gap), the magnet can sweep past between samples and drop pulses. Use `"compass"` for slow/medium bench validation, and switch to `"reed"` for high-speed tests.

### 2. `"reed"` (External Reed Switch or 3.3V Hall Sensor on `P0`)
- Connect a reed switch between **`P0`** and **`GND`** using alligator clips (`pin0.PULL_UP`, active-low).
- Polls `P0` every **1–2 ms**, avoiding the 100 Hz magnetometer ceiling.

---

## Flash & Run

1. Open [python.microbit.org](https://python.microbit.org/) (or use `uflash` / `microfs`) and flash `firmware/microbit/main.py` to your micro:bit V2.
2. Keep the micro:bit connected to your computer via USB.
3. Run the serial bridge from the repository root:
   ```bash
   python3 tools/serial_bridge.py --port /dev/ttyACM0 --target http://127.0.0.1:5173
   ```

---

## USB Serial Line Format (`115200 8N1`)

- Startup handshake: `H,<now_ms>,<fw>`
- Bin upload: `B,<seq>,<end_ms>,<rev>,<min_dt_ms>` (`-` indicates JSON `null`)
- Bridge acknowledgement: `ACK,<seq>` (pops buffered bins `<= seq` safely)

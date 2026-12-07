# CAD, Animal Safety, Simulator & QA Specification

> **Status**: Implemented (v0.1.0 simulator-first; unverified on real hardware)  
> **Scope**: Parametric OpenSCAD parts (Bambu Lab A1 mini friendly), non-negotiable hamster & small-pet safety rules (`docs/safety.md`), lightweight deterministic Python simulator (`tools/sim/`), and lean CI/test plan.  
> **License**: Code = **MIT** / 3D models & docs = **CC BY 4.0**.

---

## 1. Parametric 3D Parts (`cad/`, OpenSCAD)

All parts are parametric, support-free (`<= 45°` overhangs), oriented ready-to-print (`Z = 0` on bed), and designed to fit comfortably inside a **Bambu Lab A1 mini** (`180 × 180 × 180 mm` build volume, target `<= 170 mm`).

### Parts Overview

| File | Purpose | Key Parameters (`cad/params.scad` shared) |
|---|---|---|
| `mount.scad` | External sensor bracket clamping onto cage bars or wheel stand, with a `20 mm` slotted slide to dial in magnet gap | `sensor_type` (`hall_unit` \| `reed` \| `microbit`), `mount_mode` (`cage_bar` \| `wheel_stand`), `wheel_d` (`210`), `gap` (`5.0`, reference only — **verify on hardware**), `bar_d` (`2.5`), `bar_pitch` (`10.0`) |
| `magnet_cap.scad` | Low-profile rounded cap that **fully encloses a single magnet** on the wheel's **outer** face (+ optional 180° counterweight dummy cap) | `encapsulation_mode` (`bottom_pocket` \| `embedded_pause`), `magnet_shape` (`cube` \| `cylinder`), `magnet_size` (`3.175`), `magnet_h` (`3.175`), `wall` (`>= 1.6`), `top_wall` (`2.0`), `flange_d` (`16.0`), `is_counterweight` (`false`) |
| `case_atom.scad` | External enclosure for ATOM Lite (`24×24×10 mm`) — standalone (`atom_only`) or combined with M5 Hall unit (`32×24×8 mm`); USB-C, Grove, LED window, M2 screw hole | `layout` (`atom_only` \| `combined`), `wall` (`2.0`), `clearance` (`0.35`), `lid_type` (`snap` \| `m2_screw`) |
| `case_microbit.scad` | Optional verification enclosure for micro:bit V2 (verify board dimensions on real hardware) | `edge_access` (`true` for alligator clips), `wall` (`2.0`), `clearance` (`0.40`) |
| `cable_guide.scad` | Clips to outer cage bars and routes USB/Grove cables **>= 15 mm away** from the bars | `standoff_mm` (`18.0`, min `15.0`), `bar_d` (`2.5`), `cable_d` (`4.0`), `slot_count` (`2`) |

### Print Guidelines (PLA Basic, 0.4 mm Nozzle)
- Standard parts: `0.20 mm` layer height, 3–4 walls, 20–30% Gyroid infill, no supports.
- `magnet_cap.scad`: `0.12–0.16 mm` layer height, 4 walls, 100% infill, optional 3 mm outer brim.
- Estimated filament for one full ATOM Lite set: ~35–60 g (~1.5–2.5 h on A1 mini).

---

## 2. Animal Safety Guidelines (`docs/safety.md` Blueprint)

Safety rules are **non-negotiable** and must be summarized near the top of both `README.md` and `README.ja.md`.

1. **All electronics, power, and cables stay outside the cage**: Never put boards, sensors, batteries, or wires inside the cage. Route cables >= 15 mm outside cage bars with `cable_guide.scad` so paws and teeth cannot reach them.
2. **One magnet only, fully enclosed on the outer face**: Neodymium magnets are fatal if swallowed (especially multiple magnets pinching intestinal tissue). Use **only 1 magnet**, mount it on the **outer** (non-running) face of the wheel, and fully seal it inside `magnet_cap.scad` with non-solvent adhesive tape (e.g., 3M VHB) or pause-print solid FDM PLA encapsulation.
3. **Keep 3D-printed PLA out of chewing reach**: PLA and filament pigments are not verified safe for hamsters or other small pets to ingest. Remove any part immediately if chew marks, cracks, or loosening appear.
4. **Dry-run mechanical check before introducing the pet**: Spin the wheel by hand to confirm zero contact across 360°, unchanged friction/noise, balanced weight (add the counterweight cap if needed), and no new pinch points.
5. **Unverified on live animals & not medical advice**: v1 has not been tested with live pets. Activity alerts are observation aids only — always consult a veterinarian if anything seems off, and remove the hardware if the pet shows stress or avoids the wheel.

---

## 3. Python Simulator (`tools/sim/`)

A zero-heavy-dependency Python 3.11+ CLI (`random.Random(seed)` only, fully deterministic across OSes) so anyone can `git clone` and run the entire pipeline with zero hardware.

### CLI Options

| Flag | Default | Description |
|---|---|---|
| `--target` | `$HAMWHEEL_TARGET` or `http://127.0.0.1:5173` | Target base URL (Void dev `:5173`, Wrangler `:8787`, Hub `:8000`, or `none`) |
| `--mode` | `bins` | `bins` (`POST /api/v1/bins`), `pulses` (`POST /api/v1/pulses`), or `serial` (micro:bit text format) |
| `--days` | `7` | Logical days to generate (`1..90`) |
| `--seed` | `42` | Deterministic RNG seed |
| `--fast` | `false` | Fast-forward multi-day upload (uses relative `now_ms - end_ms` offsets or `end_ts`) |
| `--scenario` | `normal` | `normal` \| `low_activity` \| `spike` \| `offline` \| `noisy` |
| `--profile` | `all_day` | `all_day` (default 24-hour spread) \| `nocturnal` (overnight cluster) |
| `--day-cutoff-hour` | `0` | Logical day cutoff hour `0..23` (`0` = `00:00–24:00` all-day default; `12` = noon-to-noon) |
| `--track-diameter-mm` | `195.0` | Running track inner diameter (mm) |
| `--device-id` / `--token` | `sim-01` / `$HAMWHEEL_DEVICE_TOKEN` | Device ID and Bearer token |

### Behavior & Fault Model (Keep It Simple & Realistic)
- **Activity profiles (`--profile`)**:
  - `all_day` (default): distributes realistic hamster wheel bouts across the full `00:00–24:00` day (`DAY_CUTOFF_HOUR=0`) for immediate verification at any local time.
  - `nocturnal`: clusters sessions across evening, midnight, and pre-dawn hours (1–15 min per session, 0.3–2.5 rev/s, plus minor daytime bursts), yielding ~2.5–4.5 km/day on a 195 mm track.
- **Fault presets**:
  - `low_activity`: drops final day to ~18% of 7-day median (`low_activity` alert).
  - `spike`: injects chatter burst to ~380% of 7-day median (`high_spike` alert).
  - `offline`: pauses uploads for 3h, then replays in `120 + 60` bin batches with a duplicate `seq` retry (`offline` + idempotency check).
  - `noisy`: injects 1–12 ms bounce pulses (filtered by 15 ms debounce) and brief hesitation pulses.
- **Golden fixtures (`tests/golden/`)**: 4–5 fixed-seed datasets verifying exact rev/active-minute/session/alert parity across unit tests, Void local D1, and any future self-host backend.

---

## 4. Lean Test & CI Plan (`.github/workflows/ci.yml`)

Keep CI fast (<5 min) and approachable for contributors:

| Job | What It Checks |
|---|---|
| `hygiene` | `python3 tools/check_secrets_policy.py` — forbids `setInsecure()` in firmware and committed secrets |
| `backend` | `pnpm exec void prepare`, `app/core/` framework-free import check, TypeScript typecheck, Vitest unit & golden tests, and production Worker build |
| `simulator` | `python3 -m unittest discover -s tests -v` on `tools/sim/` determinism, profiles, scenarios, and `serial_bridge.py` |
| `pulsecore` | Native C++17 `g++ -std=c++17 -Wall -Wextra -Werror -fno-exceptions -fno-rtti` build & execution of `firmware/pulsecore/tests/test_pulsecore.cpp` |
| `cad` | OpenSCAD `--hardwarnings` render of all `cad/presets.json` entries, `<= 180 mm` bed fit, `Z = 0` flatness, and negative safety-assert checks |
